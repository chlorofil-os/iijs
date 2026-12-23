// IAM-04 sessions, refresh-token rotation (specs/16 "## IAM-04", behaviour 4; doc 05 §2
// "Refresh tokens"; S3). `SELECT … FOR UPDATE` on the presented token; a spent or revoked token
// revokes the whole family and the session (`reuse_detected`), is audited as
// `refresh_reuse_detected` and answers 401. Otherwise the token is marked used and one child is
// inserted (`uq_refresh_tokens_parent_refresh_token_id`: no forks); the session gets a new
// access token and slides its idle expiry. No grace window: clients serialise refresh.
import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import type { Database } from "../../platform/db/index.js";
import type { MethodPolicies } from "../method-policies/index.js";
import { ACCESS_TOKEN_SECONDS, REFRESH_TOKEN_SECONDS, rolesOf } from "./sessions.js";

export interface RotatedTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** The presented token was spent or revoked: the family and the session are now revoked (401 `refresh_reuse_detected`). */
export class RefreshReuseError extends Error {
  constructor() {
    super("refresh token reuse detected");
    this.name = "RefreshReuseError";
  }
}

/** Unknown, expired, or its session is no longer valid (401 `session_expired`). */
export class RefreshInvalidError extends Error {
  constructor() {
    super("refresh token invalid");
    this.name = "RefreshInvalidError";
  }
}

export interface RefreshDeps {
  db: Database;
  crypto: Pick<Crypto, "randomToken" | "sha256" | "signToken">;
  policies: Pick<MethodPolicies, "effectivePolicy">;
}

type Outcome = { kind: "ok"; tokens: RotatedTokens } | { kind: "reuse" } | { kind: "invalid" };

export function createRefresh(deps: RefreshDeps): (refreshToken: string) => Promise<RotatedTokens> {
  const { db, crypto, policies } = deps;

  return async function rotateRefresh(refreshToken) {
    const tokenHash = crypto.sha256(refreshToken);
    // The reuse branch must commit its revocations, so the transaction resolves with an
    // outcome and the error is thrown after COMMIT.
    const outcome = await db.withTransaction({ kind: "authentication" }, async (trx): Promise<Outcome> => {
      const row = await trx
        .selectFrom("iam.refresh_tokens as t")
        .innerJoin("iam.sessions as s", "s.session_id", "t.session_id")
        .innerJoin("iam.users as u", "u.user_id", "s.user_id")
        .select([
          "t.refresh_token_id",
          "t.token_family_id",
          "t.session_id",
          "s.user_id",
          sql<boolean>`t.used_at is not null or t.revoked_at is not null`.as("spent"),
          sql<boolean>`t.expires_at <= now()`.as("expired"),
          sql<boolean>`s.revoked_at is null and s.idle_expires_at > now() and u.status = 'active'`.as("session_valid"),
          sql<boolean>`s.revoked_at is null`.as("session_live"),
        ])
        .where("t.token_hash", "=", tokenHash)
        .forUpdate("t")
        .executeTakeFirst();
      if (row === undefined) return { kind: "invalid" };

      if (row.spent) {
        await trx
          .updateTable("iam.refresh_tokens")
          .set({ revoked_at: sql<string>`now()`, revoked_reason: "reuse_detected" })
          .where("token_family_id", "=", row.token_family_id)
          .where("revoked_at", "is", null)
          .execute();
        if (row.session_live) {
          await trx
            .updateTable("iam.sessions")
            .set({ revoked_at: sql<string>`now()`, revoked_reason: "reuse_detected" })
            .where("session_id", "=", row.session_id)
            .where("revoked_at", "is", null)
            .execute();
        }
        await audit(trx, {
          action: "refresh_reuse_detected",
          entityType: "session",
          entityId: row.session_id,
          metadata: { token_family_id: row.token_family_id },
        });
        return { kind: "reuse" };
      }
      if (row.expired || !row.session_valid) return { kind: "invalid" };

      const policy = await policies.effectivePolicy(await rolesOf(trx, row.user_id), trx);
      await trx
        .updateTable("iam.refresh_tokens")
        .set({ used_at: sql<string>`now()` })
        .where("refresh_token_id", "=", row.refresh_token_id)
        .execute();

      const nextRefresh = crypto.randomToken();
      const absolute = sql<string>`(select s.absolute_expires_at from iam.sessions s where s.session_id = ${row.session_id})`;
      await trx
        .insertInto("iam.refresh_tokens")
        .values({
          refresh_token_id: randomUUID(),
          token_family_id: row.token_family_id,
          session_id: row.session_id,
          parent_refresh_token_id: row.refresh_token_id,
          token_hash: crypto.sha256(nextRefresh),
          expires_at: sql<string>`least(now() + make_interval(secs => ${REFRESH_TOKEN_SECONDS}), ${absolute})`,
        })
        .execute();

      const accessToken = crypto.signToken(crypto.randomToken(), new Date(Date.now() + ACCESS_TOKEN_SECONDS * 1000));
      const session = await trx
        .updateTable("iam.sessions")
        .set({
          token_hash: crypto.sha256(accessToken),
          last_seen_at: sql<string>`now()`,
          idle_expires_at: sql<string>`least(now() + make_interval(secs => ${policy.sessionIdleMaxAge}), absolute_expires_at)`,
        })
        .where("session_id", "=", row.session_id)
        .returning(sql<number>`greatest(0, floor(extract(epoch from (idle_expires_at - now()))))::integer`.as("idle_seconds"))
        .executeTakeFirstOrThrow();

      return {
        kind: "ok",
        tokens: { accessToken, refreshToken: nextRefresh, expiresIn: Math.min(ACCESS_TOKEN_SECONDS, session.idle_seconds) },
      };
    });

    if (outcome.kind === "reuse") throw new RefreshReuseError();
    if (outcome.kind === "invalid") throw new RefreshInvalidError();
    return outcome.tokens;
  };
}
