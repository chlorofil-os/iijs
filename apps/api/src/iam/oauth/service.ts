/**
 * IAM-07 sign-in with an account of another provider (specs/16 "## IAM-07"). It never creates a user: an account signs in when it
 * was linked, or when the provider vouches for an address that one user has verified or was invited with. The state of a sign-in
 * is one row that the first answer deletes, bound to the browser by a cookie; tokens of the provider are not kept.
 */
import { createHash } from "node:crypto";
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import { isStaff, STAFF_ROLES, type Principal } from "../../platform/authz/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { problem } from "../../platform/http/index.js";
import type { Notify } from "../../platform/notify/index.js";
import type { Logger } from "../../platform/observability/index.js";
import type { MethodPolicies } from "../method-policies/index.js";
import type { DeviceInfo, IssuedSession, Sessions } from "../sessions/index.js";
import type { Throttles } from "../throttles/index.js";
import { lockFactors, type User, type Users } from "../users/index.js";
import { type IdClaims, OAuthError, type OAuthRules, type ProviderAdapter, type ProviderClient } from "./providers.js";

export const STATE_SECONDS = 600;
const START_LIMIT = { kind: "oauth_start", limit: 30, windowSeconds: 600 } as const;
const ANSWER_LIMIT = { kind: "oauth_answer", limit: 60, windowSeconds: 600 } as const;
const LABELS: Readonly<Record<string, string>> = { google: "Google account", microsoft: "Microsoft account" };

export interface ConfiguredProvider {
  adapter: ProviderAdapter;
  client: ProviderClient;
}

/** `rules` gives the settings of a provider, or undefined while it is switched off. */
export interface OAuthDeps {
  db: Database;
  crypto: Pick<Crypto, "randomToken" | "sha256" | "encryptField" | "decryptField">;
  users: Pick<Users, "getUser" | "findByContact" | "markContactVerified">;
  sessions: Pick<Sessions, "issueSession">;
  policies: Pick<MethodPolicies, "effectivePolicy">;
  throttles: Throttles;
  notify: Pick<Notify, "notify">;
  log: Pick<Logger, "warn">;
  providers: ReadonlyMap<string, ConfiguredProvider>;
  rules: (provider: string) => Promise<OAuthRules | undefined>;
  countPasskeys: (trx: Db, userId: string) => Promise<number>;
  requireFreshStepUp: (principal: Principal) => Promise<void>;
}

/** Where the browser goes on: signed in, linked, or refused without a reason. */
export type CallbackOutcome = { intent: "login"; issued: IssuedSession } | { intent: "link" } | { intent: "login" | "link"; refused: true };
export type OAuth = ReturnType<typeof createOAuth>;

/** `unlink` is refused when nothing else would let the user in again. `userOf` finds the user of an account by its link, else by a vouched address. */
export function createOAuth(deps: OAuthDeps) {
  const { db, crypto, users, sessions, policies, throttles, notify } = deps;

  async function usable(name: string): Promise<ConfiguredProvider & { rules: OAuthRules }> {
    const provider = deps.providers.get(name);
    const rules = provider === undefined ? undefined : await deps.rules(name);
    if (provider === undefined || rules === undefined) throw problem("not_found");
    return { ...provider, rules };
  }

  async function limited({ kind, limit, windowSeconds }: typeof START_LIMIT | typeof ANSWER_LIMIT, ip: string | undefined): Promise<void> {
    const hit = await db.withTransaction({ kind: "authentication" }, (trx) => throttles.hit(trx, kind, ip ?? "unknown", limit, windowSeconds));
    if (!hit.allowed) throw problem("too_many_attempts", { retryAfterSeconds: Math.max(1, hit.retryAfter) });
  }

  async function begin(name: string, binding: string, userId: string | null, ip: string | undefined): Promise<string> {
    const { client } = await usable(name);
    await limited(START_LIMIT, ip);
    const [state, nonce, verifier] = [crypto.randomToken(32), crypto.randomToken(32), crypto.randomToken(32)];
    let url: string;
    try {
      url = await client.authorizationUrl({ state, nonce, challenge: createHash("sha256").update(verifier).digest("base64url") });
    } catch (error) {
      deps.log.warn("oauth provider not reached", { provider: name, error });
      throw problem("provider_unavailable", { status: 503, detail: "This sign-in is not available now. Use another one." });
    }
    const sealed = Buffer.from(await crypto.encryptField(verifier));
    await db.withTransaction({ kind: "authentication" }, (trx) => trx.insertInto("iam.oauth_states").values({ state_hash: crypto.sha256(state), provider: name, intent: userId === null ? "login" : "link", user_id: userId,
      nonce_hash: crypto.sha256(nonce), code_verifier_encrypted: sealed, binding_hash: crypto.sha256(binding), expires_at: sql<string>`now() + make_interval(secs => ${STATE_SECONDS})` }).execute());
    return url;
  }

  const emailOf = (claims: IdClaims): string => (typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "");

  async function link(trx: Db, name: string, userId: string, claims: IdClaims, vouched: boolean, method: "session" | "email_match"): Promise<void> {
    await trx.insertInto("iam.external_identities").values({ user_id: userId, provider: name, issuer: claims.iss, provider_subject: claims.sub, linked_email_address: emailOf(claims), is_email_verified: vouched, link_method: method,
      ...(method === "email_match" ? { last_login_at: sql<string>`now()` } : {}) }).execute();
    await audit(trx, { action: "oauth_linked", entityType: "user", entityId: userId, metadata: { provider: name, link_method: method } });
    await notify.notify(trx, { userId, kind: "factor_added", vars: { factor: LABELS[name] ?? name } });
  }

  async function userOf(trx: Db, name: string, claims: IdClaims, vouched: boolean): Promise<User | null> {
    const known = await trx.updateTable("iam.external_identities").set({ last_login_at: sql<string>`now()`, linked_email_address: emailOf(claims), is_email_verified: sql<boolean>`link_method = 'email_match' or ${vouched}` })
      .where("provider", "=", name).where("issuer", "=", claims.iss).where("provider_subject", "=", claims.sub).returning("user_id").executeTakeFirst();
    if (known !== undefined) return users.getUser(trx, known.user_id);
    const email = emailOf(claims);
    if (!vouched || email === "") return null;
    const user = await users.findByContact(trx, { email });
    return user !== null && (user.status === "invited" || (user.status === "active" && user.emailVerifiedAt !== undefined)) ? user : null;
  }

  return {
    async available(): Promise<string[]> {
      const names: string[] = [];
      for (const name of deps.providers.keys()) if ((await deps.rules(name)) !== undefined) names.push(name);
      return names;
    },

    start: (name: string, binding: string, ip: string | undefined) => begin(name, binding, null, ip),

    async startLink(principal: Principal, name: string, binding: string, ip: string | undefined): Promise<string> {
      if (principal.multiFactorRequired === true || principal.authLevel === 2) await deps.requireFreshStepUp(principal);
      return begin(name, binding, principal.userId, ip);
    },

    async callback(name: string, input: { code: string | undefined; state: string }, binding: string | undefined, session: Principal | null, device: DeviceInfo): Promise<CallbackOutcome> {
      const { adapter, client, rules } = await usable(name);
      await limited(ANSWER_LIMIT, device.ipAddress);
      const row = await db.withTransaction({ kind: "authentication" }, (trx) => trx.deleteFrom("iam.oauth_states").where("state_hash", "=", crypto.sha256(input.state)).where("provider", "=", name)
        .returning(["intent", "user_id", "nonce_hash", "code_verifier_encrypted", "binding_hash", sql<boolean>`expires_at > now()`.as("live")]).executeTakeFirst());
      const intent = row?.intent === "link" ? "link" : "login";
      const refuse = async (reason: string, userId?: string): Promise<CallbackOutcome> => {
        await db.withTransaction({ kind: "authentication" }, (trx) => audit(trx, { action: "login_failure", entityType: userId === undefined ? "oauth" : "user", entityId: userId ?? name, metadata: { method: "oauth", provider: name, reason } }));
        return { intent, refused: true };
      };
      if (row === undefined) return { intent, refused: true };
      if (!row.live || binding === undefined || row.binding_hash !== crypto.sha256(binding)) return refuse("no_such_sign_in");
      if (input.code === undefined) return refuse("not_granted");
      if (intent === "link" && session?.userId !== row.user_id) return refuse("another_session");
      let claims: IdClaims;
      try {
        const token = await client.exchange(input.code, await crypto.decryptField(row.code_verifier_encrypted));
        claims = await client.claimsOf(token, (nonce) => crypto.sha256(nonce) === row.nonce_hash);
      } catch (error) {
        deps.log.warn("oauth answer refused", { provider: name, error });
        return refuse(error instanceof OAuthError ? "not_verified" : "provider_failed");
      }
      const vouched = adapter.vouchesForEmail(claims, rules);

      if (intent === "link") {
        const userId = row.user_id ?? "";
        try {
          await db.withTransaction({ kind: "system" }, async (trx) => {
            const user = await users.getUser(trx, userId);
            if (user?.status !== "active" || (user.roles.some((role) => STAFF_ROLES.includes(role)) && !adapter.allowsStaff(claims, rules))) throw new OAuthError("not allowed");
            await link(trx, name, userId, claims, vouched, "session");
          });
        } catch (error) {
          if (error instanceof OAuthError || error instanceof DbConstraintError) return refuse("not_linked", userId);
          throw error;
        }
        return { intent: "link" };
      }

      try {
        const done = await db.withTransaction({ kind: "system" }, async (trx): Promise<{ issued: IssuedSession } | { reason: string; userId?: string }> => {
          const user = await userOf(trx, name, claims, vouched);
          if (user === null) return { reason: "no_account" };
          const { userId } = user;
          if (user.status !== "active" && user.status !== "invited") return { reason: "not_active", userId };
          const policy = await policies.effectivePolicy(user.roles, trx);
          if (!policy.primaryMethods.includes("oauth")) return { reason: "method_not_allowed", userId };
          if (user.roles.some((role) => STAFF_ROLES.includes(role)) && !adapter.allowsStaff(claims, rules)) return { reason: "domain_not_allowed", userId };
          const linked = await trx.selectFrom("iam.external_identities").select("issuer").where("user_id", "=", userId).where("provider", "=", name).where("provider_subject", "=", claims.sub).executeTakeFirst();
          if (linked === undefined) {
            await link(trx, name, userId, claims, vouched, "email_match");
            await users.markContactVerified(trx, userId, "email");
          }
          const issued = await sessions.issueSession(trx, userId, "cookie", ["oauth"], device);
          await audit(trx, { action: "login_success", entityType: "user", entityId: userId, metadata: { method: "oauth", provider: name } });
          return { issued };
        });
        return "issued" in done ? { intent: "login", issued: done.issued } : await refuse(done.reason, done.userId);
      } catch (error) {
        if (error instanceof DbConstraintError) return refuse("not_linked");
        throw error;
      }
    },

    linkedOf: (trx: Db, userId: string) => trx.selectFrom("iam.external_identities").select(["provider", "linked_email_address as email"]).where("user_id", "=", userId).orderBy("provider").execute(),

    async unlink(principal: Principal, name: string): Promise<void> {
      if (principal.multiFactorRequired === true || principal.authLevel === 2) await deps.requireFreshStepUp(principal);
      const { userId } = principal;
      await db.withTransaction({ kind: isStaff(principal) ? "staff" : "agent", userId }, async (trx) => {
        await lockFactors(trx, userId);
        const gone = await trx.deleteFrom("iam.external_identities").where("user_id", "=", userId).where("provider", "=", name).returning("external_identity_id").executeTakeFirst();
        if (gone === undefined) throw problem("not_found");
        const user = await users.getUser(trx, userId);
        const left = await trx.selectFrom("iam.external_identities").select("provider").where("user_id", "=", userId).executeTakeFirst();
        if (user?.mobileNumber === undefined && user?.emailVerifiedAt === undefined && left === undefined && (await deps.countPasskeys(trx, userId)) === 0) throw problem("last_factor", { status: 409 });
        await audit(trx, { action: "oauth_unlinked", entityType: "user", entityId: userId, metadata: { provider: name } });
        await notify.notify(trx, { userId, kind: "factor_removed", vars: { factor: LABELS[name] ?? name } });
      });
    },
  };
}
