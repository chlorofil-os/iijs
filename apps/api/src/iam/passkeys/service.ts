/**
 * IAM-06 passkeys (specs/16 "## IAM-06"): registering, signing in and confirming with a passkey. A challenge lives in
 * `iam.oauth_states` for five minutes, is bound to the browser by a cookie and is spent by the first answer, right or wrong
 * (doc 11 M-11). Signing in names no account beforehand, so nothing tells whether one exists. Refusals of a proof are values,
 * so that their audit rows are committed.
 */
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import { isStaff, type Principal } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import type { Purger } from "../../platform/housekeeping/index.js";
import { formatInstant, problem, ProblemError } from "../../platform/http/index.js";
import type { Notify } from "../../platform/notify/index.js";
import type { MethodPolicies } from "../method-policies/index.js";
import type { DeviceInfo, IssuedSession, SessionKind, Sessions } from "../sessions/index.js";
import type { Throttles } from "../throttles/index.js";
import { lockFactors, type User, type Users } from "../users/index.js";
import { ALGORITHMS, challengeOf, type Site, verifyAssertion, verifyRegistration, WebAuthnError } from "./webauthn.js";

export const CHALLENGE_SECONDS = 300;
const MAX_PASSKEYS = 10;
const TRANSPORTS: ReadonlySet<string> = new Set(["usb", "nfc", "ble", "internal", "hybrid", "smart-card"]);
const LIMITS = { options: { kind: "passkey_options", limit: 60, windowSeconds: 600 }, failure: { kind: "passkey_failure", limit: 20, windowSeconds: 600 } } as const;

export interface Assertion {
  id: string;
  response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string | null | undefined };
}
export interface Attestation {
  response: { clientDataJSON: string; attestationObject: string; transports?: string[] | undefined };
}
export interface PasskeyJson {
  id: string;
  device_name: string;
  created_at: string;
  last_used_at: string | null;
}
export type PasskeyProof = { ok: true; user: User } | { ok: false; error: ProblemError };

/** `requireFreshStepUp` refuses unless a second factor was proved lately (IAM-09). */
export interface PasskeysDeps {
  db: Database;
  crypto: Pick<Crypto, "randomToken" | "sha256">;
  users: Pick<Users, "getUser">;
  sessions: Pick<Sessions, "issueSession" | "raiseAuthLevel">;
  policies: Pick<MethodPolicies, "effectivePolicy">;
  throttles: Throttles;
  notify: Pick<Notify, "notify">;
  publicOrigin: string;
  siteName: () => Promise<string>;
  hasTotp: (trx: Db, userId: string) => Promise<boolean>;
  requireFreshStepUp: (principal: Principal) => Promise<void>;
}

export type Passkeys = ReturnType<typeof createPasskeys>;

const self = (principal: Principal): Actor => ({ kind: isStaff(principal) ? "staff" : "agent", userId: principal.userId });
const bytes = (text: string): Buffer => Buffer.from(text, "base64url");
const refusal = (): ProblemError => problem("invalid_credentials", { status: 401 });

/** How many usable passkeys a user has. */
export async function countPasskeys(trx: Db, userId: string): Promise<number> {
  const row = await trx.selectFrom("iam.passkeys").select(sql<number>`count(*)::int`.as("n")).where("user_id", "=", userId).where("revoked_at", "is", null).executeTakeFirst();
  return row?.n ?? 0;
}

export function passkeyChallengesPurger(db: Database): Purger {
  return { name: "iam.oauth_states", schedule: "52 * * * *", run: () => db.withTransaction({ kind: "system" }, async (trx) => {
    const gone = await trx.deleteFrom("iam.oauth_states").where("expires_at", "<", sql<string>`now()`).executeTakeFirst();
    return { purged: Number(gone.numDeletedRows) };
  }) };
}

export function createPasskeys(deps: PasskeysDeps) {
  const { db, crypto, users, sessions, policies, throttles, notify } = deps;
  const site: Site = { origin: deps.publicOrigin, rpId: new URL(deps.publicOrigin).hostname };

  async function newChallenge(purpose: "passkey-use" | "passkey-add", binding: string, userId: string | null, ip: string | undefined): Promise<string> {
    const challenge = crypto.randomToken(32);
    const refused = await db.withTransaction({ kind: "authentication" }, async (trx) => {
      const hit = await throttles.hit(trx, LIMITS.options.kind, ip ?? "unknown", LIMITS.options.limit, LIMITS.options.windowSeconds);
      if (!hit.allowed) return hit.retryAfter;
      await trx.insertInto("iam.oauth_states").values({ state_hash: crypto.sha256(challenge), provider: purpose, intent: userId === null ? "login" : "link", user_id: userId, nonce_hash: crypto.sha256(challenge),
        code_verifier_encrypted: Buffer.alloc(1), binding_hash: crypto.sha256(binding), expires_at: sql<string>`now() + make_interval(secs => ${CHALLENGE_SECONDS})` }).execute();
      return undefined;
    });
    if (refused !== undefined) throw problem("too_many_attempts", { retryAfterSeconds: Math.max(1, refused) });
    return challenge;
  }

  async function spendChallenge(trx: Db, purpose: "passkey-use" | "passkey-add", clientData: Buffer, binding: string | undefined, userId: string | null): Promise<string> {
    const challenge = challengeOf(clientData);
    const spent = await trx.deleteFrom("iam.oauth_states").where("state_hash", "=", crypto.sha256(challenge)).where("provider", "=", purpose)
      .returning(["binding_hash", "user_id", sql<boolean>`expires_at > now()`.as("live")]).executeTakeFirst();
    if (spent?.live !== true || spent.user_id !== userId || binding === undefined || spent.binding_hash !== crypto.sha256(binding)) throw new WebAuthnError("no such challenge");
    return challenge;
  }

  async function prove(trx: Db, assertion: Assertion, binding: string | undefined, ip: string | undefined): Promise<PasskeyProof> {
    const refuse = async (reason: string, userId?: string): Promise<PasskeyProof> => {
      const hit = await throttles.hit(trx, LIMITS.failure.kind, ip ?? "unknown", LIMITS.failure.limit, LIMITS.failure.windowSeconds);
      await audit(trx, { action: "login_failure", entityType: userId === undefined ? "passkey" : "user", entityId: userId ?? "unknown", metadata: { method: "passkey", reason } });
      return { ok: false, error: hit.allowed ? refusal() : problem("too_many_attempts", { retryAfterSeconds: Math.max(1, hit.retryAfter) }) };
    };
    if ((await throttles.peek(trx, LIMITS.failure.kind, ip ?? "unknown", LIMITS.failure.windowSeconds)) >= LIMITS.failure.limit) return { ok: false, error: problem("too_many_attempts", { retryAfterSeconds: LIMITS.failure.windowSeconds }) };
    const clientDataJSON = bytes(assertion.response.clientDataJSON);
    try {
      const challenge = await spendChallenge(trx, "passkey-use", clientDataJSON, binding, null);
      const row = await trx.selectFrom("iam.passkeys as p").innerJoin("iam.users as u", "u.user_id", "p.user_id").select(["p.passkey_id", "p.user_id", "p.public_key", "p.is_backup_eligible", "u.webauthn_handle"])
        .where("p.credential_id", "=", bytes(assertion.id)).where("p.revoked_at", "is", null).executeTakeFirst();
      if (row === undefined) return await refuse("unknown_passkey");
      const handle = assertion.response.userHandle;
      if (handle && row.webauthn_handle?.equals(bytes(handle)) !== true) return await refuse("another_user", row.user_id);
      const { counter, isBackedUp, isBackupEligible } = verifyAssertion({ clientDataJSON, authenticatorData: bytes(assertion.response.authenticatorData), signature: bytes(assertion.response.signature) }, challenge, row.public_key, site);
      if (isBackupEligible !== row.is_backup_eligible) return await refuse("backup_flag_changed", row.user_id);
      const used = await trx.updateTable("iam.passkeys").set({ signature_count: counter, is_backed_up: isBackedUp, last_used_at: sql<string>`now()` }).where("passkey_id", "=", row.passkey_id)
        .where(sql<boolean>`((signature_count = 0 and ${counter} = 0) or signature_count < ${counter})`).returning("passkey_id").executeTakeFirst();
      if (used === undefined) {
        await audit(trx, { action: "passkey_clone_suspected", entityType: "user", entityId: row.user_id, metadata: { passkey_id: row.passkey_id } });
        return await refuse("counter_went_back", row.user_id);
      }
      const user = await users.getUser(trx, row.user_id);
      return user?.status === "active" ? { ok: true, user } : await refuse("not_active", row.user_id);
    } catch (error) {
      if (error instanceof WebAuthnError) return refuse("not_verified");
      throw error;
    }
  }

  const toJson = (row: { passkey_id: string; device_name: string; created_at: string; last_used_at: string | null }): PasskeyJson => ({ id: row.passkey_id, device_name: row.device_name,
    created_at: formatInstant(new Date(row.created_at)), last_used_at: row.last_used_at === null ? null : formatInstant(new Date(row.last_used_at)) });
  const listOf = (trx: Db, userId: string) => trx.selectFrom("iam.passkeys").select(["passkey_id", "credential_id", "authenticator_transports", "device_name", "created_at", "last_used_at"])
    .where("user_id", "=", userId).where("revoked_at", "is", null).orderBy("created_at").execute();

  return {
    prove,

    /** The same answer for everyone: the authenticator offers the passkeys it holds for this site. */
    async useOptions(binding: string, ip: string | undefined) {
      return { challenge: await newChallenge("passkey-use", binding, null, ip), rpId: site.rpId, timeout: CHALLENGE_SECONDS * 1000, userVerification: "required" };
    },

    async signIn(assertion: Assertion, kind: SessionKind, device: DeviceInfo, binding: string | undefined): Promise<{ issued: IssuedSession; user: User }> {
      const outcome = await db.withTransaction({ kind: "authentication" }, async (trx): Promise<{ issued: IssuedSession; user: User } | ProblemError> => {
        const proof = await prove(trx, assertion, binding, device.ipAddress);
        if (!proof.ok) return proof.error;
        const policy = await policies.effectivePolicy(proof.user.roles, trx);
        if (!policy.primaryMethods.includes("passkey")) {
          await audit(trx, { action: "login_failure", entityType: "user", entityId: proof.user.userId, metadata: { method: "passkey", reason: "method_not_allowed" } });
          return refusal();
        }
        const issued = await sessions.issueSession(trx, proof.user.userId, kind, ["passkey"], device);
        await audit(trx, { action: "login_success", entityType: "user", entityId: proof.user.userId, metadata: { method: "passkey" } });
        return { issued, user: proof.user };
      });
      if (outcome instanceof ProblemError) throw outcome;
      return outcome;
    },

    /** A first factor may be added by a session that owes one; any further factor asks for a proof of the existing one. */
    async addOptions(principal: Principal, binding: string, ip: string | undefined) {
      const { userId } = principal;
      const { user, held, enrolled, handle } = await db.withTransaction(self(principal), async (trx) => {
        const passkeys = await listOf(trx, userId);
        await trx.updateTable("iam.users").set({ webauthn_handle: bytes(crypto.randomToken(32)) }).where("user_id", "=", userId).where("webauthn_handle", "is", null).execute();
        const row = await trx.selectFrom("iam.users").select("webauthn_handle").where("user_id", "=", userId).executeTakeFirst();
        return { user: await users.getUser(trx, userId), held: passkeys, enrolled: passkeys.length > 0 || (await deps.hasTotp(trx, userId)), handle: row?.webauthn_handle ?? null };
      });
      if (user === null || handle === null) throw problem("session_expired", { status: 401 });
      if (held.length >= MAX_PASSKEYS) throw problem("conflict", { detail: "Remove a passkey first: ten is the limit." });
      if (enrolled) {
        if (principal.authLevel === 1) throw problem("second_factor_required", { status: 403 });
        await deps.requireFreshStepUp(principal);
      }
      return {
        challenge: await newChallenge("passkey-add", binding, userId, ip), rp: { id: site.rpId, name: await deps.siteName() }, attestation: "none", timeout: CHALLENGE_SECONDS * 1000,
        user: { id: handle.toString("base64url"), name: user.emailAddress ?? user.mobileNumber ?? user.fullName, displayName: user.fullName }, pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: "public-key", alg })),
        excludeCredentials: held.map((row) => ({ type: "public-key", id: row.credential_id.toString("base64url"), transports: row.authenticator_transports })),
        authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
      };
    },

    async add(principal: Principal, attestation: Attestation, deviceName: string, binding: string | undefined): Promise<{ passkey: PasskeyJson; issued?: IssuedSession }> {
      const { userId } = principal;
      const clientDataJSON = bytes(attestation.response.clientDataJSON);
      const challenge = await db.withTransaction({ kind: "authentication" }, (trx) => spendChallenge(trx, "passkey-add", clientDataJSON, binding, userId).catch((error: unknown) => {
        if (error instanceof WebAuthnError) return undefined;
        throw error;
      }));
      const invalid = () => problem("validation_failed", { errors: { attestation: ["The passkey could not be verified. Try again."] } });
      if (challenge === undefined) throw invalid();
      let made;
      try {
        made = verifyRegistration({ clientDataJSON, attestationObject: bytes(attestation.response.attestationObject) }, challenge, site);
      } catch (error) {
        throw error instanceof WebAuthnError ? invalid() : error;
      }
      const credential = made;
      const passkey = await db.withTransaction(self(principal), async (trx) => {
        await lockFactors(trx, userId);
        const held = await countPasskeys(trx, userId);
        if (principal.authLevel === 1 && (held > 0 || (await deps.hasTotp(trx, userId)))) throw problem("second_factor_required", { status: 403 });
        if (held >= MAX_PASSKEYS) throw problem("conflict", { detail: "Remove a passkey first: ten is the limit." });
        try {
          const row = await trx.insertInto("iam.passkeys").values({ user_id: userId, credential_id: credential.id, public_key: credential.publicKey, signature_count: credential.counter, authenticator_model_id: credential.modelId,
            authenticator_transports: (attestation.response.transports ?? []).filter((name) => TRANSPORTS.has(name)), is_backup_eligible: credential.isBackupEligible, is_backed_up: credential.isBackedUp, device_name: deviceName })
            .returning(["passkey_id", "device_name", "created_at", "last_used_at"]).executeTakeFirstOrThrow();
          if (principal.authLevel === 1) await trx.deleteFrom("iam.totp_enrolments").where("user_id", "=", userId).execute();
          await audit(trx, { action: "passkey_registered", entityType: "user", entityId: userId, metadata: { passkey_id: row.passkey_id } });
          await notify.notify(trx, { userId, kind: "factor_added", vars: { factor: "Passkey" } });
          return toJson(row);
        } catch (error) {
          if (error instanceof DbConstraintError && error.constraintName === "uq_passkeys_credential_id") throw problem("conflict", { detail: "This passkey is already registered." });
          throw error;
        }
      });
      if (principal.authLevel === 2) return { passkey };
      return { passkey, issued: await db.withTransaction({ kind: "authentication", userId }, (trx) => sessions.raiseAuthLevel(trx, principal.sessionId, "passkey")) };
    },

    list: (principal: Principal) => db.withTransaction(self(principal), async (trx) => (await listOf(trx, principal.userId)).map(toJson)),

    rename: (principal: Principal, passkeyId: string, deviceName: string) => db.withTransaction(self(principal), async (trx) => {
      const row = await trx.updateTable("iam.passkeys").set({ device_name: deviceName }).where("passkey_id", "=", passkeyId).where("user_id", "=", principal.userId).where("revoked_at", "is", null)
        .returning(["passkey_id", "device_name", "created_at", "last_used_at"]).executeTakeFirst();
      if (row === undefined) throw problem("not_found");
      return toJson(row);
    }),

    async revoke(principal: Principal, passkeyId: string): Promise<void> {
      await deps.requireFreshStepUp(principal);
      const { userId } = principal;
      await db.withTransaction(self(principal), async (trx) => {
        await lockFactors(trx, userId);
        const gone = await trx.updateTable("iam.passkeys").set({ revoked_at: sql<string>`now()` }).where("passkey_id", "=", passkeyId).where("user_id", "=", userId).where("revoked_at", "is", null).returning("passkey_id").executeTakeFirst();
        if (gone === undefined) throw problem("not_found");
        if ((await countPasskeys(trx, userId)) === 0 && !(await deps.hasTotp(trx, userId))) {
          if (principal.multiFactorRequired === true) throw problem("last_factor", { status: 409 });
          await trx.deleteFrom("iam.recovery_codes").where("user_id", "=", userId).where("used_at", "is", null).execute();
        }
        await audit(trx, { action: "factor_removed", entityType: "user", entityId: userId, metadata: { method: "passkey", passkey_id: passkeyId } });
        await notify.notify(trx, { userId, kind: "factor_removed", vars: { factor: "Passkey" } });
      });
    },
  };
}
