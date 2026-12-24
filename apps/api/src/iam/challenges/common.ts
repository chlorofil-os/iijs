/**
 * IAM-05 challenges, the shared parts (specs/16 "## IAM-05"): the types, the request limits, the
 * audit of a sign-in and the errors. Every write runs as the `authentication` actor (RLS 0010).
 */
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Notify } from "../../platform/notify/index.js";
import type { Logger } from "../../platform/observability/index.js";
import type { MethodPolicies } from "../method-policies/index.js";
import type { AuthMethod, DeviceInfo, IssuedSession, SessionKind, Sessions } from "../sessions/index.js";
import { OTP_REQUEST_LIMITS } from "../throttles/index.js";
import type { Throttles } from "../throttles/index.js";
import { normaliseEmail, normaliseMobile } from "../users/index.js";
import type { User, Users } from "../users/index.js";

export type OtpChannel = "sms" | "whatsapp" | "email";
export type DeliveryMethod = "otp_sms" | "otp_whatsapp" | "otp_email" | "magic_link";
export type Purpose = "login" | "register" | "link_email" | "step_up" | "invite";

/** The signed-in session a `step_up` or `link_email` challenge belongs to (behaviour 7). */
export interface SessionRef {
  sessionId: string;
  userId: string;
}

/** What a request brings: the device, and the session when there is one. */
export interface RequestInfo {
  device: DeviceInfo;
  session?: SessionRef;
}

export interface SignedIn {
  user: User;
  issued: IssuedSession;
  isNew: boolean;
  /** The role policy asks for a second factor the session does not have yet. */
  secondFactorRequired: boolean;
}

/** Records what belongs to a new account, in the transaction that creates it. */
export type RegistrationRecorder = (trx: Db, userId: string) => Promise<void>;

export interface ChallengesDeps {
  db: Database;
  crypto: Pick<Crypto, "hmac" | "sha256" | "randomOtp" | "randomToken" | "timingSafeEqual">;
  users: Users;
  sessions: Pick<Sessions, "issueSession">;
  policies: Pick<MethodPolicies, "effectivePolicy">;
  throttles: Throttles;
  notify: Pick<Notify, "sendOtp" | "sendEmail">;
  /** Setting `notifications.email_otp_enabled` (OQ-38). */
  emailOtpEnabled(): Promise<boolean>;
  publicOrigin: string;
  log: Pick<Logger, "error">;
  /**
   * Called before the sign-up transaction opens, where it may read settings. The function it answers runs in that
   * transaction (actor `authentication`) once a user has registered with an OTP, so the consent of IAM-10
   * behaviour 1 commits with the account. IAM-05 may not import IAM-10: AP-00 hands it in.
   */
  prepareRegistration?: () => Promise<RegistrationRecorder>;
}

export type ChallengeErrorCode = "invalid_credentials" | "challenge_expired" | "too_many_attempts" | "same_browser_required" | "session_expired";

/** A refused challenge; the routes answer its code as the problem code. */
export class ChallengeError extends Error {
  readonly code: ChallengeErrorCode;
  readonly retryAfterSeconds: number;

  constructor(code: ChallengeErrorCode, retryAfterSeconds = 0) {
    super(code);
    this.name = "ChallengeError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** A malformed or unsupported input: a 422 that is the same for every target. */
export class ChallengeInputError extends Error {
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = "ChallengeInputError";
    this.field = field;
  }
}

/** The result of a transaction that must commit its counters even when the challenge is refused. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; error: ChallengeError };

export function refused(code: ChallengeErrorCode, retryAfterSeconds = 0): { ok: false; error: ChallengeError } {
  return { ok: false, error: new ChallengeError(code, retryAfterSeconds) };
}

export function unwrap<T>(outcome: Outcome<T>): T {
  if (outcome.ok) return outcome.value;
  throw outcome.error;
}

/** The normalised contact a challenge is sent to: E.164 mobile or lower-case e-mail. */
export function targetOf(contact: { mobile?: string; email?: string }): { value: string; contact: "mobile" | "email" } {
  if ((contact.mobile === undefined) === (contact.email === undefined)) {
    throw new ChallengeInputError("mobile", "Give either mobile or email");
  }
  if (contact.mobile !== undefined) {
    const mobile = normaliseMobile(contact.mobile);
    if (mobile === undefined) throw new ChallengeInputError("mobile", "Invalid mobile");
    return { value: mobile, contact: "mobile" };
  }
  const email = normaliseEmail(contact.email ?? "");
  if (email === undefined) throw new ChallengeInputError("email", "Invalid email");
  return { value: email, contact: "email" };
}

/** The recorded contact of a user still is the one the challenge was sent to. */
export function sentToRecordedContact(crypto: Pick<Crypto, "hmac" | "timingSafeEqual">, user: User, contact: "mobile" | "email", targetHash: string): boolean {
  const recorded = contact === "mobile" ? user.mobileNumber : user.emailAddress?.toLowerCase();
  return recorded !== undefined && crypto.timingSafeEqual(crypto.hmac(recorded), targetHash);
}

/**
 * Request limits of doc 06 §2, counted on `iam.challenges`: 3 per 10 minutes per target, 10 per
 * hour per address. The advisory locks make concurrent requests of one target or one address
 * count each other. `Retry-After` is the whole window, its upper bound.
 */
export async function checkRequestLimits(trx: Db, throttles: Throttles, targetHash: string, ip: string | undefined): Promise<void> {
  const { perTarget, perIp } = OTP_REQUEST_LIMITS;
  await sql`select pg_advisory_xact_lock(hashtextextended(${`iam.challenges:target:${targetHash}`}, 0))`.execute(trx);
  if ((await throttles.countChallenges(trx, { targetHash }, perTarget.windowSeconds)) >= perTarget.limit) {
    throw new ChallengeError("too_many_attempts", perTarget.windowSeconds);
  }
  if (ip === undefined) return;
  await sql`select pg_advisory_xact_lock(hashtextextended(${`iam.challenges:ip:${ip}`}, 0))`.execute(trx);
  if ((await throttles.countChallenges(trx, { ip }, perIp.windowSeconds)) >= perIp.limit) {
    throw new ChallengeError("too_many_attempts", perIp.windowSeconds);
  }
}

/** Issues the session of a proved challenge and records the sign-in. */
export async function signIn(
  trx: Db,
  deps: Pick<ChallengesDeps, "sessions" | "policies">,
  user: User,
  method: Extract<AuthMethod, "otp" | "magic_link">,
  delivery: DeliveryMethod,
  kind: SessionKind,
  device: DeviceInfo,
): Promise<Pick<SignedIn, "issued" | "secondFactorRequired">> {
  const issued = await deps.sessions.issueSession(trx, user.userId, kind, [method], device);
  await audit(trx, { action: "login_success", entityType: "user", entityId: user.userId, metadata: { method: delivery } });
  const policy = await deps.policies.effectivePolicy(user.roles, trx);
  return { issued, secondFactorRequired: policy.mfaRequired && issued.authLevel === 1 };
}

export async function auditFailure(trx: Db, challengeId: string, method: string, reason: string): Promise<void> {
  await audit(trx, { action: "login_failure", entityType: "challenge", entityId: challengeId, metadata: { method, reason } });
}
