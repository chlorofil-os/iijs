// IAM-04 sessions, the routes (specs/16 "## IAM-04"; doc 06 §2 "Sign-in", "Sessions and
// step-up"): `POST /auth/refresh`, `POST /auth/logout`, `GET /auth/sessions` (the device list),
// `DELETE /auth/sessions/{id}`. Signing out clears the session cookies and, by `Clear-Site-Data:
// "storage"`, what the browser stored for the site.
import { sql } from "kysely";
import { z } from "zod";
import { accessFor, actorOf, principalOf } from "../../platform/authz/index.js";
import type { Database } from "../../platform/db/index.js";
import { problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { inRequest } from "../users/index.js";
import { clearedSessionCookies } from "./cookies.js";
import { RefreshInvalidError, RefreshReuseError } from "./refresh.js";
import type { RotatedTokens } from "./refresh.js";
import { isoOf } from "./sessions.js";
import type { Sessions } from "./sessions.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const refreshBody = z.object({ refresh_token: z.string().regex(/^[A-Za-z0-9_-]{16,512}$/) });
const logoutQuery = z.object({ all: z.enum(["true", "false"]).optional() });

export interface SessionRoutesDeps {
  db: Database;
  sessions: Sessions;
  rotateRefresh(refreshToken: string): Promise<RotatedTokens>;
}

export function sessionRoutes(deps: SessionRoutesDeps): Route[] {
  const { db, sessions, rotateRefresh } = deps;

  return [
    route({
      method: "POST",
      path: "/auth/refresh",
      access: accessFor("POST", "/auth/refresh"),
      body: refreshBody,
      handler: async (ctx) => {
        try {
          const tokens = await inRequest(ctx, null, () => rotateRefresh(ctx.body.refresh_token));
          void ctx.reply.header("cache-control", "no-store");
          return { access_token: tokens.accessToken, refresh_token: tokens.refreshToken, expires_in: tokens.expiresIn };
        } catch (error) {
          if (error instanceof RefreshReuseError) throw problem("refresh_reuse_detected", { status: 401 });
          if (error instanceof RefreshInvalidError) throw problem("session_expired", { status: 401 });
          throw error;
        }
      },
    }),

    route({
      method: "POST",
      path: "/auth/logout",
      access: accessFor("POST", "/auth/logout"),
      query: logoutQuery,
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        await inRequest(ctx, principal, () =>
          db.withTransaction(actorOf(ctx.request), async (trx) => {
            if (ctx.query.all === "true") await sessions.revokeAllForUser(trx, principal.userId, "logout");
            else await sessions.revokeSession(trx, principal.sessionId, "logout");
          }),
        );
        void ctx.reply.header("set-cookie", clearedSessionCookies());
        // The browser drops what the shell stored for offline use (the workspace copy), as on `DELETE /me`.
        void ctx.reply.header("clear-site-data", '"storage"');
        return undefined;
      },
    }),

    route({
      method: "GET",
      path: "/auth/sessions",
      access: accessFor("GET", "/auth/sessions"),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        // Staff actors see every row under RLS: the user filter is explicit.
        const rows = await db.withTransaction(actorOf(ctx.request), (trx) =>
          trx
            .selectFrom("iam.sessions")
            .select([
              "session_id",
              "session_kind",
              "device_label",
              "user_agent",
              sql<string | null>`host(ip_address)`.as("ip_address"),
              isoOf("created_at").as("created_at"),
              isoOf("last_seen_at").as("last_seen_at"),
              isoOf("idle_expires_at").as("idle_expires_at"),
              isoOf("absolute_expires_at").as("absolute_expires_at"),
            ])
            .where("user_id", "=", principal.userId)
            .where("revoked_at", "is", null)
            .where("idle_expires_at", ">", sql<string>`now()`)
            .orderBy("last_seen_at", "desc")
            .execute(),
        );
        void ctx.reply.header("cache-control", "no-store");
        return { data: rows.map((row) => ({ ...row, current: row.session_id === principal.sessionId })) };
      },
    }),

    route({
      method: "DELETE",
      path: "/auth/sessions/:id",
      access: accessFor("DELETE", "/auth/sessions/:id"),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        const id = ctx.params.id ?? "";
        if (!UUID.test(id)) throw problem("not_found");
        const revoked = await inRequest(ctx, principal, () =>
          db.withTransaction(actorOf(ctx.request), async (trx) => {
            const own = await trx
              .selectFrom("iam.sessions")
              .select("session_id")
              .where("session_id", "=", id.toLowerCase())
              .where("user_id", "=", principal.userId)
              .executeTakeFirst();
            if (own === undefined) return false;
            return sessions.revokeSession(trx, own.session_id, "logout");
          }),
        );
        if (!revoked) throw problem("not_found");
        if (id.toLowerCase() === principal.sessionId) void ctx.reply.header("set-cookie", clearedSessionCookies());
        return undefined;
      },
    }),
  ];
}
