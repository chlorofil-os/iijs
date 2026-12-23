// IAM-04 sessions, the service (specs/16 "## IAM-04"; doc 05 §2 "Session lifetime", "Refresh
// tokens"; FR-A4; S3, S7). One revocation point and device list for cookie and bearer sessions.
//
//  - Tokens are CSPRNG (AP-06); only the SHA-256 `token_hash` is stored (behaviour 1). A cookie
//    session keeps one token and a CSRF token; a bearer session's `token_hash` is its current
//    15-minute access token, replaced on each refresh, next to an opaque rotating refresh token.
//    The access token is an AP-06 signed token around a random value, so its 15 minutes are
//    checked without a column of their own. (confirm: the 15-minute access expiry carried in
//    the signed token; `iam.sessions` has no access-token expiry column)
//  - `absolute_expires_at = created_at + session_max_age`, never extended; `idle_expires_at =
//    least(now + idle, absolute)` (behaviour 2). The ages are the strictest over the user's
//    roles (IAM-02).
//  - Level 2 needs `passkey` or two methods (behaviour 3, `ck_sessions_level_two_methods`).
//
// Writes go through the caller's transaction. Inserting a session is allowed to the
// `authentication`, `staff` and `system` actors only (RLS 0010): the sign-in units call
// `issueSession` and `raiseAuthLevel` as `authentication`.
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import { isRoleName } from "../../platform/authz/index.js";
import type { RoleName } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Db } from "../../platform/db/index.js";
import type { MethodPolicies } from "../method-policies/index.js";

export type SessionKind = "cookie" | "bearer";
export type AuthMethod = "otp" | "magic_link" | "passkey" | "oauth" | "totp" | "recovery";
export const AUTH_METHODS: readonly AuthMethod[] = ["otp", "magic_link", "passkey", "oauth", "totp", "recovery"];

export type RevokeReason = "logout" | "user_disabled" | "admin" | "reuse_detected" | "credential_change" | "expired";

export interface DeviceInfo {
  /** The client-held random uuid; a new one is minted when absent. */
  deviceId?: string;
  deviceLabel?: string;
  userAgent?: string;
  ipAddress?: string;
}

export interface IssuedSession {
  sessionId: string;
  userId: string;
  kind: SessionKind;
  authLevel: 1 | 2;
  methods: AuthMethod[];
  deviceId: string;
  /** ISO instants. */
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  /** Whole seconds until the absolute expiry (cookie Max-Age). */
  absoluteSeconds: number;
  /** Cookie session: the cookie value and the CSRF token. Never stored in clear. */
  cookieToken?: string;
  csrfToken?: string;
  /** Bearer session. */
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
}

/** Bearer access token lifetime (doc 06 §1: 15 min). */
export const ACCESS_TOKEN_SECONDS = 15 * 60;
/** Refresh token lifetime cap (doc 05: 30 days, never beyond the session's absolute expiry). */
export const REFRESH_TOKEN_SECONDS = 30 * 24 * 3600;

export const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

export function isoOf(column: string) {
  return sql<string>`to_char(${sql.ref(column)} at time zone 'UTC', ${ISO_UTC})`;
}

/** Refresh rows accept fewer reasons than sessions (`ck_refresh_tokens_revoked_reason`). */
function refreshReason(reason: RevokeReason): "reuse_detected" | "logout" | "user_disabled" | "admin" {
  if (reason === "reuse_detected" || reason === "logout" || reason === "user_disabled") return reason;
  // (confirm: `credential_change` and `expired` recorded as `admin` on the refresh rows)
  return "admin";
}

export function levelOf(methods: readonly AuthMethod[]): 1 | 2 {
  return methods.includes("passkey") || new Set(methods).size >= 2 ? 2 : 1;
}

export async function rolesOf(trx: Pick<Db, "selectFrom">, userId: string): Promise<RoleName[]> {
  const rows = await trx.selectFrom("iam.user_roles").select("role_name").where("user_id", "=", userId).execute();
  return rows.map((row) => row.role_name).filter(isRoleName);
}

/** How a step-up was made; `recovery` only opens the change of the factors themselves. */
export type StepUpMethodUsed = "passkey" | "totp" | "recovery" | "otp_sms" | "otp_whatsapp";

/** `stepUp` records a factor that was proved just before the session is issued. */
export interface IssueOptions {
  /** Keep this absolute expiry (a re-issued session never outlives the one it replaces). */
  absoluteExpiresAt?: string;
  stepUp?: StepUpMethodUsed;
}

export interface Sessions {
  issueSession(trx: Db, userId: string, kind: SessionKind, methods: AuthMethod[], device: DeviceInfo, options?: IssueOptions): Promise<IssuedSession>;
  /** Revokes the session and its refresh family; false when it was not live. Audited `session_revoked`. */
  revokeSession(trx: Db, sessionId: string, reason: RevokeReason): Promise<boolean>;
  /** Revokes every live session of the user (optionally but one); resolves to the count. */
  revokeAllForUser(trx: Db, userId: string, reason: RevokeReason, options?: { exceptSessionId?: string }): Promise<number>;
  /**
   * A second factor was proved on `sessionId`: the authentication methods and level of a session
   * are not updatable (column grants of 0010), so a replacement session with `method` added is
   * issued (same kind, device and absolute expiry; step-up recorded) and the old one revoked as
   * `credential_change`, which also rotates the token after the privilege change.
   * Run as the `authentication` actor. (confirm: re-issue rather than update)
   */
  raiseAuthLevel(trx: Db, sessionId: string, method: Extract<AuthMethod, StepUpMethodUsed>): Promise<IssuedSession>;
  markStepUp(trx: Db, sessionId: string, method: StepUpMethodUsed): Promise<void>;
}

export interface SessionsDeps {
  crypto: Pick<Crypto, "randomToken" | "sha256" | "signToken">;
  policies: Pick<MethodPolicies, "effectivePolicy">;
}

export function createSessions(deps: SessionsDeps): Sessions {
  const { crypto, policies } = deps;

  async function issueSession(
    trx: Db,
    userId: string,
    kind: SessionKind,
    methods: AuthMethod[],
    device: DeviceInfo,
    options: IssueOptions = {},
  ): Promise<IssuedSession> {
    const unique = AUTH_METHODS.filter((method) => methods.includes(method));
    if (unique.length === 0) throw new TypeError("issueSession: at least one authentication method");
    const roles = await rolesOf(trx, userId);
    const policy = await policies.effectivePolicy(roles, trx);
    const authLevel = levelOf(unique);
    const deviceId = device.deviceId ?? randomUUID();
    const sessionId = randomUUID();

    let token: string;
    let csrfToken: string | undefined;
    let accessToken: string | undefined;
    if (kind === "cookie") {
      token = crypto.randomToken();
      csrfToken = crypto.randomToken();
    } else {
      accessToken = crypto.signToken(crypto.randomToken(), new Date(Date.now() + ACCESS_TOKEN_SECONDS * 1000));
      token = accessToken;
    }

    const absolute =
      options.absoluteExpiresAt === undefined
        ? sql<string>`now() + make_interval(secs => ${policy.sessionMaxAge})`
        : sql<string>`${options.absoluteExpiresAt}::timestamptz`;
    const row = await trx
      .insertInto("iam.sessions")
      .values({
        session_id: sessionId,
        user_id: userId,
        session_kind: kind,
        token_hash: crypto.sha256(token),
        csrf_token_hash: csrfToken === undefined ? null : crypto.sha256(csrfToken),
        device_id: deviceId,
        device_label: device.deviceLabel ?? null,
        user_agent: device.userAgent ?? null,
        ip_address: device.ipAddress ?? null,
        absolute_expires_at: absolute,
        idle_expires_at: sql<string>`least(now() + make_interval(secs => ${policy.sessionIdleMaxAge}), ${absolute})`,
        authentication_methods: unique,
        authentication_level: authLevel,
        step_up_at: options.stepUp === undefined ? null : sql<string>`now()`,
        step_up_method: options.stepUp ?? null,
      })
      .returning([
        isoOf("idle_expires_at").as("idle_expires_at"),
        isoOf("absolute_expires_at").as("absolute_expires_at"),
        sql<number>`greatest(0, floor(extract(epoch from (absolute_expires_at - now()))))::integer`.as("absolute_seconds"),
      ])
      .executeTakeFirstOrThrow();

    const issued: IssuedSession = {
      sessionId,
      userId,
      kind,
      authLevel,
      methods: unique,
      deviceId,
      idleExpiresAt: row.idle_expires_at,
      absoluteExpiresAt: row.absolute_expires_at,
      absoluteSeconds: row.absolute_seconds,
    };
    if (kind === "cookie") {
      issued.cookieToken = token;
      if (csrfToken !== undefined) issued.csrfToken = csrfToken;
    } else {
      const refreshToken = crypto.randomToken();
      const refreshId = randomUUID();
      await trx
        .insertInto("iam.refresh_tokens")
        .values({
          refresh_token_id: refreshId,
          token_family_id: refreshId,
          session_id: sessionId,
          parent_refresh_token_id: null,
          token_hash: crypto.sha256(refreshToken),
          expires_at: sql<string>`least(now() + make_interval(secs => ${REFRESH_TOKEN_SECONDS}), ${absolute})`,
        })
        .execute();
      issued.accessToken = accessToken;
      issued.refreshToken = refreshToken;
      issued.expiresIn = Math.min(ACCESS_TOKEN_SECONDS, row.absolute_seconds);
    }
    await audit(trx, {
      action: "session_created",
      entityType: "session",
      entityId: sessionId,
      metadata: { session_kind: kind, authentication_level: authLevel, methods: unique },
    });
    return issued;
  }

  async function revokeSession(trx: Db, sessionId: string, reason: RevokeReason): Promise<boolean> {
    await trx
      .updateTable("iam.refresh_tokens")
      .set({ revoked_at: sql<string>`now()`, revoked_reason: refreshReason(reason) })
      .where("session_id", "=", sessionId)
      .where("revoked_at", "is", null)
      .execute();
    const revoked = await trx
      .updateTable("iam.sessions")
      .set({ revoked_at: sql<string>`now()`, revoked_reason: reason })
      .where("session_id", "=", sessionId)
      .where("revoked_at", "is", null)
      .returning(["session_id"])
      .executeTakeFirst();
    if (revoked === undefined) return false;
    await audit(trx, { action: "session_revoked", entityType: "session", entityId: sessionId, metadata: { reason } });
    return true;
  }

  return {
    issueSession,
    revokeSession,

    async revokeAllForUser(trx, userId, reason, options = {}) {
      let query = trx
        .selectFrom("iam.sessions")
        .select("session_id")
        .where("user_id", "=", userId)
        .where("revoked_at", "is", null);
      if (options.exceptSessionId !== undefined) query = query.where("session_id", "<>", options.exceptSessionId);
      const live = await query.execute();
      let count = 0;
      for (const { session_id } of live) if (await revokeSession(trx, session_id, reason)) count += 1;
      return count;
    },

    async raiseAuthLevel(trx, sessionId, method) {
      const old = await trx
        .selectFrom("iam.sessions as s")
        .innerJoin("iam.users as u", "u.user_id", "s.user_id")
        .select([
          "s.user_id",
          "s.session_kind",
          "s.device_id",
          "s.device_label",
          "s.user_agent",
          sql<string | null>`host(s.ip_address)`.as("ip_address"),
          "s.authentication_methods",
          sql<string>`s.absolute_expires_at::text`.as("absolute_expires_at"),
        ])
        .where("s.session_id", "=", sessionId)
        .where("s.revoked_at", "is", null)
        .where("s.idle_expires_at", ">", sql<string>`now()`)
        .where("u.status", "=", "active")
        .forUpdate("s")
        .executeTakeFirst();
      if (old === undefined) throw new SessionExpiredError();
      const methods = AUTH_METHODS.filter((item) => item === method || old.authentication_methods.includes(item));
      const device: DeviceInfo = { deviceId: old.device_id };
      if (old.device_label !== null) device.deviceLabel = old.device_label;
      if (old.user_agent !== null) device.userAgent = old.user_agent;
      if (old.ip_address !== null) device.ipAddress = old.ip_address;
      const issued = await issueSession(trx, old.user_id, old.session_kind === "bearer" ? "bearer" : "cookie", methods, device, {
        absoluteExpiresAt: old.absolute_expires_at,
        stepUp: method,
      });
      await revokeSession(trx, sessionId, "credential_change");
      return issued;
    },

    async markStepUp(trx, sessionId, method) {
      const updated = await trx
        .updateTable("iam.sessions")
        .set({ step_up_at: sql<string>`now()`, step_up_method: method })
        .where("session_id", "=", sessionId)
        .where("revoked_at", "is", null)
        .returning(["session_id"])
        .executeTakeFirst();
      if (updated === undefined) throw new SessionExpiredError();
    },
  };
}

/** The session is revoked, expired or its user is not active (problem `session_expired`, 401). */
export class SessionExpiredError extends Error {
  constructor() {
    super("session expired");
    this.name = "SessionExpiredError";
  }
}
