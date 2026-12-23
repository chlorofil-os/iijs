/**
 * IAM-08 totp-recovery, the service (specs/16 "## IAM-08"; doc 05 §2; FR-A2, S5): the second
 * factors that work without a passkey, and the lost-factor path. Proofs run as the
 * `authentication` actor; changes to a user's factors run as that user.
 */
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import { isStaff } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import { problem } from "../../platform/http/index.js";
import type { ProblemError } from "../../platform/http/index.js";
import type { Notify } from "../../platform/notify/index.js";
import type { IssuedSession, Sessions } from "../sessions/index.js";
import type { Throttles } from "../throttles/index.js";
import { lockFactors, type Users } from "../users/index.js";
import { newRecoveryCodes, normaliseRecoveryCode } from "./recovery.js";
import { matchTotp, newTotpSecret, otpauthUri } from "./totp.js";

/** Attempts at any second factor per user: five per 30 minutes, cleared by a success (confirm). */
const ATTEMPTS = { kind: "second_factor", limit: 5, windowSeconds: 30 * 60 } as const;

/** Lifetime of an enrolment that waits for its first code (confirm). */
export const ENROLMENT_MINUTES = 60;

export type Proof = { ok: true } | { ok: false; error: ProblemError };

/** The enrolled factors of a user, as `/me` shows them. */
export interface Factors {
  passkeys: number;
  totp: boolean;
  recoveryCodesLeft: number;
}

export interface FactorsDeps {
  db: Database;
  crypto: Pick<Crypto, "hmac" | "timingSafeEqual" | "encryptField" | "decryptField">;
  users: Pick<Users, "getUser">;
  sessions: Pick<Sessions, "raiseAuthLevel">;
  throttles: Throttles;
  notify: Pick<Notify, "notify">;
  /** The name an authenticator app shows for the account. */
  issuer(): Promise<string>;
  /** Refuses with `step_up_required` unless the session proved a second factor recently (IAM-09). */
  requireFreshStepUp(principal: Principal): Promise<void>;
  /** Usable passkeys of the user; none until IAM-06 provides it. */
  countPasskeys?(trx: Db, userId: string): Promise<number>;
}

export interface TotpVerified {
  confirmedEnrolment: boolean;
  /** The session that replaces the caller's when the proof raised its level. */
  issued?: IssuedSession;
}

export interface SecondFactors {
  factorsOf(userId: string): Promise<Factors>;
  hasTotp(trx: Db, userId: string): Promise<boolean>;
  enrolTotp(principal: Principal): Promise<{ otpauthUri: string }>;
  verifyTotp(principal: Principal, code: string): Promise<TotpVerified>;
  removeTotp(principal: Principal): Promise<void>;
  regenerateRecoveryCodes(principal: Principal): Promise<string[]>;
  verifyRecoveryCode(principal: Principal, code: string): Promise<IssuedSession | undefined>;
  /** Proves and spends a code of the enrolled authenticator. Commit the transaction on a refusal too. */
  proveTotp(trx: Db, userId: string, code: string): Promise<Proof>;
}

/** The actor of a user who changes their own factors. */
function self(principal: Principal): Actor {
  return { kind: isStaff(principal) ? "staff" : "agent", userId: principal.userId };
}

export function createSecondFactors(deps: FactorsDeps): SecondFactors {
  const { db, crypto, users, sessions, throttles, notify } = deps;
  const passkeysOf = async (trx: Db, userId: string): Promise<number> => (await deps.countPasskeys?.(trx, userId)) ?? 0;
  const recoveryHash = (userId: string, code: string): string => crypto.hmac(`recovery:${userId}:${normaliseRecoveryCode(code)}`);

  async function hasTotp(trx: Db, userId: string): Promise<boolean> {
    const row = await trx.selectFrom("iam.totp").select("user_id").where("user_id", "=", userId).where("confirmed_at", "is not", null).executeTakeFirst();
    return row !== undefined;
  }

  const hasFactor = async (trx: Db, userId: string): Promise<boolean> => (await hasTotp(trx, userId)) || (await passkeysOf(trx, userId)) > 0;

  /** Counts the attempt first, so attempts sent together cannot pass the limit. */
  async function attempt(trx: Db, userId: string): Promise<Proof> {
    const hit = await throttles.hit(trx, ATTEMPTS.kind, userId, ATTEMPTS.limit, ATTEMPTS.windowSeconds);
    return hit.allowed ? { ok: true } : { ok: false, error: problem("too_many_attempts", { retryAfterSeconds: hit.retryAfter }) };
  }

  async function refuse(trx: Db, userId: string, method: string): Promise<{ ok: false; error: ProblemError }> {
    await audit(trx, { action: "login_failure", entityType: "user", entityId: userId, metadata: { method, reason: "wrong_code" } });
    return { ok: false, error: problem("invalid_credentials", { status: 401 }) };
  }

  /** Spends the time step of a right code; false for a wrong or an already used one. */
  async function spendTotp(trx: Db, userId: string, code: string): Promise<boolean> {
    const row = await trx.selectFrom("iam.totp").select("secret_encrypted").where("user_id", "=", userId).where("confirmed_at", "is not", null).executeTakeFirst();
    if (row === undefined) return false;
    const counter = matchTotp(await crypto.decryptField(row.secret_encrypted), code, crypto.timingSafeEqual);
    if (counter === undefined) return false;
    const spent = await trx
      .updateTable("iam.totp")
      .set({ last_used_counter: counter })
      .where("user_id", "=", userId)
      .where("last_used_counter", "<", String(counter))
      .returning(["user_id"])
      .executeTakeFirst();
    return spent !== undefined;
  }

  async function proveTotp(trx: Db, userId: string, code: string): Promise<Proof> {
    const allowed = await attempt(trx, userId);
    if (!allowed.ok) return allowed;
    if (!(await spendTotp(trx, userId, code))) return refuse(trx, userId, "totp");
    await throttles.reset(trx, ATTEMPTS.kind, userId);
    return allowed;
  }

  /** The waiting enrolment whose first code is `code`. */
  async function matchEnrolment(trx: Db, userId: string, code: string): Promise<{ secret: Buffer; counter: number } | undefined> {
    const row = await trx
      .selectFrom("iam.totp_enrolments")
      .select("secret_encrypted")
      .where("user_id", "=", userId)
      .where("created_at", ">", sql<string>`now() - make_interval(mins => ${ENROLMENT_MINUTES})`)
      .executeTakeFirst();
    if (row === undefined) return undefined;
    const counter = matchTotp(await crypto.decryptField(row.secret_encrypted), code, crypto.timingSafeEqual);
    return counter === undefined ? undefined : { secret: row.secret_encrypted, counter };
  }

  async function confirmEnrolment(principal: Principal, enrolment: { secret: Buffer; counter: number }): Promise<void> {
    const { userId } = principal;
    await db.withTransaction(self(principal), async (trx) => {
      await lockFactors(trx, userId);
      const taken = await trx
        .deleteFrom("iam.totp_enrolments")
        .where("user_id", "=", userId)
        .where("secret_encrypted", "=", enrolment.secret)
        .returning(["user_id"])
        .executeTakeFirst();
      if (taken === undefined) throw problem("invalid_credentials", { status: 401 });
      if (principal.authLevel === 1 && (await hasFactor(trx, userId))) throw problem("second_factor_required", { status: 403 });
      await trx.deleteFrom("iam.totp").where("user_id", "=", userId).execute();
      await trx
        .insertInto("iam.totp")
        .values({ user_id: userId, secret_encrypted: enrolment.secret, confirmed_at: sql<string>`now()`, last_used_counter: enrolment.counter })
        .execute();
      await audit(trx, { action: "factor_added", entityType: "user", entityId: userId, metadata: { method: "totp" } });
      await notify.notify(trx, { userId, kind: "factor_added", vars: { factor: "Authenticator app" } });
    });
  }

  const raise = (principal: Principal, method: "totp" | "recovery"): Promise<IssuedSession> =>
    db.withTransaction({ kind: "authentication", userId: principal.userId }, (trx) => sessions.raiseAuthLevel(trx, principal.sessionId, method));

  return {
    proveTotp,
    hasTotp,

    factorsOf: (userId) =>
      db.withTransaction({ kind: "system" }, async (trx) => {
        const codes = await trx
          .selectFrom("iam.recovery_codes")
          .select(sql<number>`count(*)::integer`.as("count"))
          .where("user_id", "=", userId)
          .where("used_at", "is", null)
          .executeTakeFirst();
        return { passkeys: await passkeysOf(trx, userId), totp: await hasTotp(trx, userId), recoveryCodesLeft: codes?.count ?? 0 };
      }),

    async enrolTotp(principal) {
      const { userId } = principal;
      const { user, enrolled } = await db.withTransaction(self(principal), async (trx) => ({
        user: await users.getUser(trx, userId),
        enrolled: await hasFactor(trx, userId),
      }));
      if (user === null) throw problem("session_expired", { status: 401 });
      if (enrolled) {
        if (principal.authLevel === 1) throw problem("second_factor_required", { status: 403 });
        await deps.requireFreshStepUp(principal);
      }
      const secret = newTotpSecret();
      const sealed = Buffer.from(await crypto.encryptField(secret));
      const issuer = await deps.issuer();
      await db.withTransaction(self(principal), async (trx) => {
        await trx.deleteFrom("iam.totp_enrolments").where("user_id", "=", userId).execute();
        await trx.insertInto("iam.totp_enrolments").values({ user_id: userId, secret_encrypted: sealed }).execute();
        await audit(trx, { action: "factor_enrolment_started", entityType: "user", entityId: userId, metadata: { method: "totp" } });
      });
      return { otpauthUri: otpauthUri({ secret, issuer, account: user.emailAddress ?? user.fullName }) };
    },

    async verifyTotp(principal, code) {
      const { userId } = principal;
      const checked = await db.withTransaction(
        { kind: "authentication", userId },
        async (trx): Promise<{ proof: Proof; enrolment?: { secret: Buffer; counter: number } }> => {
          const allowed = await attempt(trx, userId);
          if (!allowed.ok) return { proof: allowed };
          if (await spendTotp(trx, userId, code)) {
            await throttles.reset(trx, ATTEMPTS.kind, userId);
            return { proof: allowed };
          }
          const open = principal.authLevel === 2 || !(await hasFactor(trx, userId));
          const enrolment = open ? await matchEnrolment(trx, userId, code) : undefined;
          if (enrolment === undefined) return { proof: await refuse(trx, userId, "totp") };
          await throttles.reset(trx, ATTEMPTS.kind, userId);
          return { proof: allowed, enrolment };
        },
      );
      if (!checked.proof.ok) throw checked.proof.error;
      if (checked.enrolment !== undefined) await confirmEnrolment(principal, checked.enrolment);
      const confirmedEnrolment = checked.enrolment !== undefined;
      return principal.authLevel === 2 ? { confirmedEnrolment } : { confirmedEnrolment, issued: await raise(principal, "totp") };
    },

    async removeTotp(principal) {
      const { userId } = principal;
      await db.withTransaction(self(principal), async (trx) => {
        await lockFactors(trx, userId);
        if (principal.multiFactorRequired === true && (await passkeysOf(trx, userId)) === 0) throw problem("last_factor", { status: 409 });
        const removed = await trx.deleteFrom("iam.totp").where("user_id", "=", userId).returning(["user_id"]).executeTakeFirst();
        if (removed === undefined) throw problem("not_found");
        await trx.deleteFrom("iam.totp_enrolments").where("user_id", "=", userId).execute();
        if ((await passkeysOf(trx, userId)) === 0) {
          await trx.deleteFrom("iam.recovery_codes").where("user_id", "=", userId).where("used_at", "is", null).execute();
        }
        await audit(trx, { action: "factor_removed", entityType: "user", entityId: userId, metadata: { method: "totp" } });
        await notify.notify(trx, { userId, kind: "factor_removed", vars: { factor: "Authenticator app" } });
      });
    },

    async regenerateRecoveryCodes(principal) {
      const { userId } = principal;
      const codes = newRecoveryCodes();
      await db.withTransaction(self(principal), async (trx) => {
        if (!(await hasTotp(trx, userId)) && (await passkeysOf(trx, userId)) === 0) {
          throw problem("conflict", { detail: "Add an authenticator app or a passkey first" });
        }
        await trx.deleteFrom("iam.recovery_codes").where("user_id", "=", userId).where("used_at", "is", null).execute();
        await trx
          .insertInto("iam.recovery_codes")
          .values(codes.map((code) => ({ user_id: userId, code_hash: recoveryHash(userId, code) })))
          .execute();
        await audit(trx, { action: "recovery_codes_regenerated", entityType: "user", entityId: userId });
        await notify.notify(trx, { userId, kind: "factor_added", vars: { factor: "New recovery codes" } });
      });
      return codes;
    },

    async verifyRecoveryCode(principal, code) {
      const { userId } = principal;
      const proof = await db.withTransaction({ kind: "authentication", userId }, async (trx): Promise<Proof> => {
        const allowed = await attempt(trx, userId);
        if (!allowed.ok) return allowed;
        const used = await trx
          .updateTable("iam.recovery_codes")
          .set({ used_at: sql<string>`now()` })
          .where("user_id", "=", userId)
          .where("code_hash", "=", recoveryHash(userId, code))
          .where("used_at", "is", null)
          .returning(["recovery_code_id"])
          .executeTakeFirst();
        if (used === undefined) return refuse(trx, userId, "recovery");
        await throttles.reset(trx, ATTEMPTS.kind, userId);
        await audit(trx, { action: "recovery_code_used", entityType: "user", entityId: userId });
        return allowed;
      });
      if (!proof.ok) throw proof.error;
      return principal.authLevel === 2 ? undefined : raise(principal, "recovery");
    },
  };
}
