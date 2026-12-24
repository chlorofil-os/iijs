/**
 * IAM-05 challenges, one-time passwords (specs/16 "## IAM-05" behaviours 1 to 4, 6 and 7): six
 * CSPRNG digits, stored as a keyed hash bound to the challenge id, five minutes, five attempts.
 * The answer of a request is the same whether or not the contact belongs to an account.
 */
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { Db } from "../../platform/db/index.js";
import { OTP_MINUTES } from "../../platform/notify/index.js";
import { DuplicateContactError, normaliseMobile } from "../users/index.js";
import type { User } from "../users/index.js";
import type { SessionKind } from "../sessions/index.js";
import { ChallengeInputError, auditFailure, checkRequestLimits, refused, sentToRecordedContact, signIn, targetOf, unwrap } from "./common.js";
import type { ChallengesDeps, DeliveryMethod, OtpChannel, Outcome, Purpose, RegistrationRecorder, RequestInfo, SignedIn } from "./common.js";

/** Seconds until the client offers a resend (confirm: the specs name `resend_after` without a value). */
export const RESEND_AFTER_SECONDS = 60;

/** Wrong codes per target over all its challenges, so a resend never resets the count (confirm: 10 per 30 minutes). */
const FAILURE_LIMIT = { kind: "otp_failure", limit: 10, windowSeconds: 30 * 60 } as const;

export interface OtpRequest {
  mobile?: string;
  email?: string;
  channel: OtpChannel;
  purpose: Extract<Purpose, "login" | "register" | "step_up">;
}

export interface ChallengeRef {
  challengeId: string;
  resendAfter: number;
}

export interface OtpVerification {
  challengeId: string;
  code: string;
  kind: SessionKind;
  /** The registering contact and name: the challenge row holds only a hash of the contact. */
  mobile?: string;
  fullName?: string;
}

/** A consumed challenge, without its secret. */
export interface VerifiedChallenge {
  challengeId: string;
  method: DeliveryMethod;
  purpose: Purpose;
  userId: string | null;
  sessionId: string | null;
  targetHash: string;
}

export interface OtpService {
  requestOtp(input: OtpRequest, info: RequestInfo): Promise<ChallengeRef>;
  /** Stores a code for a contact and returns it for delivery; the caller sends it after the commit. */
  storeOtp(
    trx: Db,
    input: { method: DeliveryMethod; purpose: Purpose; targetHash: string; userId: string | null; sessionId?: string },
    info: RequestInfo,
  ): Promise<{ challengeId: string; code: string }>;
  /** Proves a code of one of `purposes`, of `sessionId` when given, and consumes the challenge. Commit the transaction on a refusal too. */
  consumeOtp(trx: Db, challengeId: string, code: string, purposes: readonly Purpose[], sessionId?: string): Promise<Outcome<VerifiedChallenge>>;
  verifyOtp(input: OtpVerification, info: RequestInfo): Promise<SignedIn>;
  /** Sends without holding the caller: a failure is metered and logged by AP-13. */
  dispatch(send: () => Promise<unknown>): void;
}

export function createOtp(deps: ChallengesDeps): OtpService {
  const { db, crypto, users, policies, throttles, notify } = deps;
  const codeHash = (challengeId: string, code: string): string => crypto.hmac(`${challengeId}:${code}`);

  function dispatch(send: () => Promise<unknown>): void {
    send().catch((error: unknown) => {
      deps.log.error("challenge delivery failed", { error_name: error instanceof Error ? error.name : "unknown" });
    });
  }

  const storeOtp: OtpService["storeOtp"] = async (trx, input, info) => {
    const challengeId = randomUUID();
    const code = crypto.randomOtp();
    await trx
      .insertInto("iam.challenges")
      .values({
        challenge_id: challengeId,
        delivery_method: input.method,
        purpose: input.purpose,
        user_id: input.userId,
        session_id: input.sessionId ?? null,
        target_hash: input.targetHash,
        secret_hash: codeHash(challengeId, code),
        device_id: info.device.deviceId ?? randomUUID(),
        ip_address: info.device.ipAddress ?? null,
        expires_at: sql<string>`now() + make_interval(mins => ${OTP_MINUTES})`,
      })
      .execute();
    await audit(trx, {
      action: "otp_requested",
      entityType: "challenge",
      entityId: challengeId,
      metadata: { method: input.method, purpose: input.purpose, target_hash: input.targetHash },
    });
    return { challengeId, code };
  };

  const consumeOtp: OtpService["consumeOtp"] = async (trx, challengeId, code, purposes, sessionId) => {
    const ofSession = sql<boolean>`(${sessionId ?? null}::uuid is null or session_id = ${sessionId ?? null}::uuid)`;
    const row = await trx
      .updateTable("iam.challenges")
      .set({ attempt_count: sql<number>`attempt_count + 1` })
      .where("challenge_id", "=", challengeId)
      .where("delivery_method", "in", ["otp_sms", "otp_whatsapp", "otp_email"])
      .where("purpose", "in", [...purposes])
      .where(ofSession)
      .where("consumed_at", "is", null)
      .where("expires_at", ">", sql<string>`now()`)
      .whereRef("attempt_count", "<", "max_attempt_count")
      .returning(["delivery_method", "purpose", "user_id", "session_id", "target_hash", "secret_hash"])
      .executeTakeFirst();
    if (row === undefined) {
      const spent = await trx
        .selectFrom("iam.challenges")
        .select([
          sql<boolean>`consumed_at is not null`.as("consumed"),
          sql<boolean>`expires_at <= now()`.as("expired"),
          sql<number>`greatest(1, ceil(extract(epoch from (expires_at - now()))))::integer`.as("seconds_left"),
        ])
        .where("challenge_id", "=", challengeId)
        .where("purpose", "in", [...purposes])
        .where(ofSession)
        .executeTakeFirst();
      if (spent === undefined || spent.consumed) return refused("invalid_credentials");
      return spent.expired ? refused("challenge_expired") : refused("too_many_attempts", spent.seconds_left);
    }

    const { kind, limit, windowSeconds } = FAILURE_LIMIT;
    if ((await throttles.peek(trx, kind, row.target_hash, windowSeconds)) >= limit) {
      const { retryAfter } = await throttles.hit(trx, kind, row.target_hash, limit, windowSeconds);
      return refused("too_many_attempts", retryAfter);
    }
    if (!crypto.timingSafeEqual(codeHash(challengeId, code), row.secret_hash)) {
      await throttles.hit(trx, kind, row.target_hash, limit, windowSeconds);
      await auditFailure(trx, challengeId, row.delivery_method, "wrong_code");
      return refused("invalid_credentials");
    }
    await trx.updateTable("iam.challenges").set({ consumed_at: sql<string>`now()` }).where("challenge_id", "=", challengeId).execute();
    await throttles.reset(trx, kind, row.target_hash);
    return {
      ok: true,
      value: {
        challengeId,
        method: row.delivery_method as DeliveryMethod,
        purpose: row.purpose as Purpose,
        userId: row.user_id,
        sessionId: row.session_id,
        targetHash: row.target_hash,
      },
    };
  };

  /** Consumes the invite links of the user; false when none is open (revoked, used or expired). */
  async function closeInvite(trx: Db, userId: string): Promise<boolean> {
    const closed = await trx
      .updateTable("iam.challenges")
      .set({ consumed_at: sql<string>`now()` })
      .where("user_id", "=", userId)
      .where("purpose", "=", "invite")
      .where("delivery_method", "=", "magic_link")
      .where("consumed_at", "is", null)
      .where("expires_at", ">", sql<string>`now()`)
      .returning(["challenge_id"])
      .execute();
    return closed.length > 0;
  }

  /** The account a proved code signs in to; null when there is none that may. */
  async function accountOf(trx: Db, proved: VerifiedChallenge, input: OtpVerification, onRegistered?: RegistrationRecorder): Promise<{ user: User; isNew: boolean } | null> {
    const contact = proved.method === "otp_email" ? "email" : "mobile";
    if (proved.userId === null) {
      if (proved.purpose !== "register" || input.mobile === undefined || input.fullName === undefined) return null;
      const existing = await users.findByContact(trx, { mobile: input.mobile });
      if (existing !== null) return existing.status === "active" ? { user: existing, isNew: false } : null;
      const user = await users.createUser(trx, { fullName: input.fullName, mobile: input.mobile, status: "active", roles: ["customer"] });
      await onRegistered?.(trx, user.userId);
      return { user, isNew: true };
    }
    const user = await users.getUser(trx, proved.userId);
    if (user === null || !sentToRecordedContact(crypto, user, contact, proved.targetHash)) return null;
    if (proved.purpose !== "invite") return user.status === "active" ? { user, isNew: false } : null;
    if (user.status !== "invited" || !(await closeInvite(trx, user.userId))) return null;
    return { user, isNew: true };
  }

  return {
    dispatch,
    storeOtp,
    consumeOtp,

    async requestOtp(input, info) {
      const { channel, purpose, session } = { ...input, session: info.session };
      if ((channel === "email") !== (input.email !== undefined)) throw new ChallengeInputError("channel", "The channel does not match the contact");
      const { value: target, contact } = targetOf(input);
      if (channel === "email" && (purpose !== "login" || !(await deps.emailOtpEnabled()))) {
        throw new ChallengeInputError("channel", "E-mail codes are not available");
      }
      if (purpose === "step_up" && session === undefined) throw new TypeError("requestOtp: step_up needs a session");
      const method: DeliveryMethod = `otp_${channel}`;
      const targetHash = crypto.hmac(target);

      const stored = await db.withTransaction({ kind: "authentication" }, async (trx) => {
        await checkRequestLimits(trx, throttles, targetHash, info.device.ipAddress);
        const user = await users.findByContact(trx, contact === "mobile" ? { mobile: target } : { email: target });
        const policy = await policies.effectivePolicy(user === null || user.roles.length === 0 ? ["customer"] : user.roles, trx);
        const permitted = method === "otp_email" || purpose === "step_up" || policy.primaryMethods.includes(method);
        const known = user !== null && user.status === "active" && permitted && (purpose !== "step_up" || user.userId === session?.userId);
        const challenge = await storeOtp(
          trx,
          {
            method,
            purpose,
            targetHash,
            userId: known ? user.userId : null,
            ...(purpose === "step_up" && session !== undefined ? { sessionId: session.sessionId } : {}),
          },
          info,
        );
        return { ...challenge, deliver: known || (purpose === "register" && user === null && permitted) };
      });
      if (stored.deliver) dispatch(() => notify.sendOtp(channel, target, stored.code));
      return { challengeId: stored.challengeId, resendAfter: RESEND_AFTER_SECONDS };
    },

    async verifyOtp(input, info) {
      const mobile = input.mobile === undefined ? undefined : normaliseMobile(input.mobile);
      if (input.mobile !== undefined && mobile === undefined) throw new ChallengeInputError("mobile", "Invalid mobile");
      const onRegistered = mobile === undefined || input.fullName === undefined ? undefined : await deps.prepareRegistration?.();
      try {
        const outcome = await db.withTransaction({ kind: "authentication" }, async (trx): Promise<Outcome<SignedIn>> => {
          const open = await trx.selectFrom("iam.challenges").select(["purpose", "target_hash"]).where("challenge_id", "=", input.challengeId).executeTakeFirst();
          if (open?.purpose === "register") {
            if (mobile === undefined) throw new ChallengeInputError("mobile", "Required to register");
            if (input.fullName === undefined) throw new ChallengeInputError("full_name", "Required to register");
          }
          const matches = open?.purpose !== "register" || (mobile !== undefined && crypto.timingSafeEqual(crypto.hmac(mobile), open.target_hash));
          const proved = await consumeOtp(trx, input.challengeId, matches ? input.code : "", ["login", "register", "invite"]);
          if (!proved.ok) return proved;
          const account = await accountOf(trx, proved.value, mobile === undefined ? input : { ...input, mobile }, onRegistered);
          if (account === null) {
            await auditFailure(trx, input.challengeId, proved.value.method, "no_account");
            return refused("invalid_credentials");
          }
          if (proved.value.purpose === "invite") await users.markContactVerified(trx, account.user.userId, "email");
          await users.markContactVerified(trx, account.user.userId, proved.value.method === "otp_email" ? "email" : "mobile");
          const session = await signIn(trx, deps, account.user, "otp", proved.value.method, input.kind, info.device);
          const user = (await users.getUser(trx, account.user.userId)) ?? account.user;
          return { ok: true, value: { user, ...session, isNew: account.isNew } };
        });
        return unwrap(outcome);
      } catch (error) {
        if (error instanceof DuplicateContactError) return unwrap(refused("invalid_credentials"));
        throw error;
      }
    },
  };
}
