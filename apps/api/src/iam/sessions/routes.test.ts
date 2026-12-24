// IAM-04 sessions, `POST /auth/logout` (specs/16 "## IAM-04"; doc 06 §2 "Sessions and step-up"): the session (or,
// with `?all=true`, every session of the user) is revoked, the cookies are cleared and `Clear-Site-Data: "storage"`
// tells the browser to drop what the shell stored for offline use. Driven with Fastify's `inject`, no network and
// no database: the transaction, the sessions unit and the access guard are fakes. Every value is a fixture.
import { describe, expect, it } from "vitest";
import { createAccessGuard } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Config } from "../../platform/config/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { createApp } from "../../platform/http/index.js";
import { sessionRoutes } from "./routes.js";
import type { Sessions } from "./sessions.js";

const HOST = "calc.example.in";
// Only `http` is read by createApp.
const config = { http: { host: "127.0.0.1", port: 3000, publicOrigin: `https://${HOST}` } } as unknown as Config;
const TRX = { fake: "trx" } as unknown as Db;
const db = { withTransaction: async (_actor: unknown, fn: (trx: Db) => Promise<unknown>) => fn(TRX) } as unknown as Database;

const principal: Principal = { userId: "5d1c2b3a-0f9e-4d8c-b7a6-123456789012", roles: ["agent"], sessionId: "6e1c2b3a-0f9e-4d8c-b7a6-123456789012", authLevel: 1 };

async function signOut(query = "") {
  const revoked: string[] = [];
  const sessions = {
    revokeSession: async (_trx: Db, sessionId: string) => {
      revoked.push(`session:${sessionId}`);
      return true;
    },
    revokeAllForUser: async (_trx: Db, userId: string) => {
      revoked.push(`user:${userId}`);
      return 2;
    },
  } as unknown as Sessions;
  const app = await createApp({
    config,
    csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async () => principal), stepUp: () => async () => undefined },
  });
  app.register("/api/v1", sessionRoutes({ db, sessions, rotateRefresh: async () => Promise.reject(new Error("not used")) }));
  await app.server.ready();
  const answer = await app.server.inject({ method: "POST", url: `/api/v1/auth/logout${query}`, headers: { host: HOST, "x-csrf-token": "t" } });
  await app.server.close();
  return { answer, revoked };
}

describe("POST /auth/logout", () => {
  it("revokes the session, clears the cookies and the site's storage", async () => {
    const { answer, revoked } = await signOut();
    expect(answer.statusCode).toBe(204);
    expect(revoked).toEqual([`session:${principal.sessionId}`]);
    expect(String(answer.headers["set-cookie"])).toContain("Max-Age=0");
    expect(answer.headers["clear-site-data"]).toBe(`"storage"`);
  });

  it("with all=true revokes every session of the user, and clears the same", async () => {
    const { answer, revoked } = await signOut("?all=true");
    expect(answer.statusCode).toBe(204);
    expect(revoked).toEqual([`user:${principal.userId}`]);
    expect(answer.headers["clear-site-data"]).toBe(`"storage"`);
  });
});
