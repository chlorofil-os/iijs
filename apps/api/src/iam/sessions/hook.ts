// IAM-04 sessions, request authentication (specs/16 "## IAM-04", behaviours 2 and 5) and the
// CSRF check of AP-05 behaviour 7. AP-00 hands `authenticateRequest` to AP-18 as its
// `PrincipalResolver` and `csrfVerifier` to AP-05 as its `CsrfVerifier`.
//
//  - A request with `Authorization: Bearer …` is a bearer request and never falls back to the
//    cookie (the AP-05 CSRF skip for bearer requests relies on that).
//  - Valid iff `revoked_at IS NULL AND now() < idle_expires_at AND users.status = 'active'`
//    (behaviour 2). A cookie session slides its idle expiry on an accepted request, written at
//    most once a minute; a bearer session slides on refresh only.
//  - The lookup runs as the `authentication` actor: before the principal is known no other
//    kind may read `iam.sessions` by hash (RLS 0010).
import type { FastifyRequest } from "fastify";
import { sql } from "kysely";
import { isRoleName } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Database } from "../../platform/db/index.js";
import type { CsrfVerifier } from "../../platform/http/index.js";
import type { MethodPolicies } from "../method-policies/index.js";
import { sessionTokenOf } from "./cookies.js";
import { ISO_UTC } from "./sessions.js";
import type { SessionKind } from "./sessions.js";

/**
 * Declared here, implemented by PRT-01 (doc 14 §6): the partner a user signs in for and whether
 * its login is blocked. `usersOfPartner` lets the `PartnerStatusChanged` handler find the
 * sessions to revoke without reading `partners.partners`. (confirm: `usersOfPartner` is not in
 * the LLD; without it the handler only relies on the per-request block)
 */
export interface PrincipalEnricher {
  enrich(userId: string): Promise<{ partnerId?: string; loginBlocked?: boolean }>;
  usersOfPartner?(partnerId: string): Promise<string[]>;
}

/** Throttle of the `last_seen_at` / `idle_expires_at` write (behaviour 2). */
const SLIDE_INTERVAL_SECONDS = 60;

const BEARER = /^Bearer ([A-Za-z0-9_.-]{16,1024})$/;

type Credential = { kind: SessionKind; token: string };

function credentialOf(request: FastifyRequest): Credential | null {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string" && /^Bearer /i.test(authorization)) {
    const match = BEARER.exec(authorization.replace(/^bearer /i, "Bearer "));
    return match?.[1] === undefined ? null : { kind: "bearer", token: match[1] };
  }
  const token = sessionTokenOf(request.headers.cookie);
  return token === undefined ? null : { kind: "cookie", token };
}

export interface SessionContext {
  principal: Principal;
  kind: SessionKind;
}

export interface Authenticator {
  /** The principal of the request, or null without a valid session. Resolved once per request. */
  authenticateRequest(request: FastifyRequest): Promise<Principal | null>;
  /** The principal and the session kind (cookie or bearer) of the request. */
  sessionOf(request: FastifyRequest): Promise<SessionContext | null>;
  csrfVerifier: CsrfVerifier;
}

export interface AuthenticatorDeps {
  db: Database;
  crypto: Pick<Crypto, "sha256" | "timingSafeEqual" | "verifyToken">;
  policies: Pick<MethodPolicies, "effectivePolicy">;
  /** Absent until PRT-01 is wired: no partner id, never blocked. */
  enricher?: PrincipalEnricher;
}

export function createAuthenticator(deps: AuthenticatorDeps): Authenticator {
  const { db, crypto, policies, enricher } = deps;
  const memo = new WeakMap<FastifyRequest, Promise<SessionContext | null>>();
  const AUTH = { kind: "authentication" } as const;

  async function lookup(credential: Credential): Promise<SessionContext | null> {
    if (credential.kind === "bearer" && !crypto.verifyToken(credential.token).ok) return null;
    const tokenHash = crypto.sha256(credential.token);
    const found = await db.withTransaction(AUTH, async (trx) => {
      const row = await trx
        .selectFrom("iam.sessions as s")
        .innerJoin("iam.users as u", "u.user_id", "s.user_id")
        .select([
          "s.session_id",
          "s.user_id",
          "s.authentication_level",
          sql<string | null>`to_char(s.step_up_at at time zone 'UTC', ${ISO_UTC})`.as("step_up_at"),
          "s.step_up_method",
          sql<boolean>`s.last_seen_at < now() - make_interval(secs => ${SLIDE_INTERVAL_SECONDS})`.as("stale"),
          sql<string[] | null>`array(select r.role_name from iam.user_roles r where r.user_id = s.user_id)`.as("roles"),
        ])
        .where("s.token_hash", "=", tokenHash)
        .where("s.session_kind", "=", credential.kind)
        .where("s.revoked_at", "is", null)
        .where("s.idle_expires_at", ">", sql<string>`now()`)
        .where("u.status", "=", "active")
        .executeTakeFirst();
      if (row === undefined) return null;
      const roles = (row.roles ?? []).filter(isRoleName);
      const policy = await policies.effectivePolicy(roles, trx);
      if (credential.kind === "cookie" && row.stale) {
        await trx
          .updateTable("iam.sessions")
          .set({
            last_seen_at: sql<string>`now()`,
            idle_expires_at: sql<string>`least(now() + make_interval(secs => ${policy.sessionIdleMaxAge}), absolute_expires_at)`,
          })
          .where("session_id", "=", row.session_id)
          .where("revoked_at", "is", null)
          .execute();
      }
      return { row, roles, mfaRequired: policy.mfaRequired };
    });
    if (found === null) return null;

    const { row, roles, mfaRequired } = found;
    const principal: Principal = {
      userId: row.user_id,
      roles,
      sessionId: row.session_id,
      authLevel: row.authentication_level === 2 ? 2 : 1,
      multiFactorRequired: mfaRequired,
    };
    if (row.step_up_at !== null) principal.stepUpAt = row.step_up_at;
    if (row.step_up_method !== null) principal.stepUpMethod = row.step_up_method;
    if (enricher !== undefined) {
      const extra = await enricher.enrich(row.user_id);
      if (extra.partnerId !== undefined) principal.partnerId = extra.partnerId;
      if (extra.loginBlocked !== undefined) principal.loginBlocked = extra.loginBlocked;
    }
    return { principal, kind: credential.kind };
  }

  function sessionOf(request: FastifyRequest): Promise<SessionContext | null> {
    let pending = memo.get(request);
    if (pending === undefined) {
      const credential = credentialOf(request);
      pending = credential === null ? Promise.resolve(null) : lookup(credential);
      memo.set(request, pending);
    }
    return pending;
  }

  const csrfVerifier: CsrfVerifier = {
    async verify({ cookieHeader, token }) {
      const sessionToken = sessionTokenOf(cookieHeader);
      if (sessionToken === undefined) return "no_session";
      const row = await db.withTransaction(AUTH, (trx) =>
        trx
          .selectFrom("iam.sessions")
          .select("csrf_token_hash")
          .where("token_hash", "=", crypto.sha256(sessionToken))
          .where("session_kind", "=", "cookie")
          .where("revoked_at", "is", null)
          .where("idle_expires_at", ">", sql<string>`now()`)
          .executeTakeFirst(),
      );
      // A cookie that names no live session carries no ambient credential: the access rule of
      // the route answers (401 on a session route).
      if (row === undefined || row.csrf_token_hash === null) return "no_session";
      if (token === undefined) return "invalid";
      return crypto.timingSafeEqual(crypto.sha256(token), row.csrf_token_hash) ? "valid" : "invalid";
    },
  };

  return {
    authenticateRequest: async (request) => (await sessionOf(request))?.principal ?? null,
    sessionOf,
    csrfVerifier,
  };
}

