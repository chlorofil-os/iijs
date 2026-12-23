/**
 * IAM-04 lookups that are not user activity (WS-03 streams), against the migrated dev database.
 * It runs in the dev box as calc_app, like the other IAM tests. `sessionOf` slides a stale cookie
 * session's idle expiry; `sessionWithoutActivity` and `principalOfSession` check the same session
 * but never move it, so an open stream cannot keep an idle session alive (doc 08 S3).
 */
import { randomInt } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../platform/config/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database } from "../../platform/db/index.js";
import { createMethodPolicies } from "../method-policies/index.js";
import { createUsers } from "../users/index.js";
import { SESSION_COOKIE, createAuthenticator, createSessions } from "./index.js";
import type { Authenticator, IssuedSession, Sessions } from "./index.js";

let db: Database;
let sessions: Sessions;
let authenticator: Authenticator;
const users = createUsers();
const AUTH = { kind: "authentication" } as const;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

async function signedIn(kind: "cookie" | "bearer" = "cookie"): Promise<IssuedSession> {
  const user = await db.withTransaction({ kind: "system" }, (trx) =>
    users.createUser(trx, { fullName: "Stream test", mobile: `9${String(randomInt(1e8, 1e9))}`, status: "active", roles: ["agent"] }),
  );
  return db.withTransaction(AUTH, (trx) => sessions.issueSession(trx, user.userId, kind, ["otp"], {}));
}

/** Backdates the session's activity so that the next accepted request would slide it. */
async function makeStale(sessionId: string): Promise<string> {
  return db.withTransaction(AUTH, async (trx) => {
    await trx
      .updateTable("iam.sessions")
      .set({ last_seen_at: sql<string>`now() - interval '10 minutes'`, idle_expires_at: sql<string>`now() + interval '5 minutes'` })
      .where("session_id", "=", sessionId)
      .execute();
    return idleOf(sessionId);
  });
}

async function idleOf(sessionId: string): Promise<string> {
  const row = await db.withTransaction(AUTH, (trx) =>
    trx
      .selectFrom("iam.sessions")
      .select(sql<string>`to_char(idle_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as("idle"))
      .where("session_id", "=", sessionId)
      .executeTakeFirstOrThrow(),
  );
  return row.idle;
}

const cookieRequest = (token: string | undefined): FastifyRequest =>
  ({ headers: { cookie: `${SESSION_COOKIE}=${token ?? ""}` } }) as unknown as FastifyRequest;

beforeAll(() => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const crypto = createCrypto(config);
  const policies = createMethodPolicies(db);
  sessions = createSessions({ crypto, policies });
  authenticator = createAuthenticator({ db, crypto, policies });
});
afterAll(async () => {
  await db.close();
});

describe("IAM-04 lookups that are not user activity", () => {
  it("sessionWithoutActivity accepts a live cookie session and does not slide its idle expiry", async () => {
    const issued = await signedIn();
    const before = await makeStale(issued.sessionId);
    const found = await authenticator.sessionWithoutActivity(cookieRequest(issued.cookieToken));
    expect(found).toMatchObject({ kind: "cookie", principal: { sessionId: issued.sessionId, userId: issued.userId } });
    expect(await idleOf(issued.sessionId)).toBe(before);
  });

  it("principalOfSession answers a live session by id and does not slide its idle expiry", async () => {
    const issued = await signedIn();
    const before = await makeStale(issued.sessionId);
    expect(await authenticator.principalOfSession(issued.sessionId)).toMatchObject({ sessionId: issued.sessionId, userId: issued.userId });
    expect(await idleOf(issued.sessionId)).toBe(before);
  });

  it("sessionOf, a request of the user, still slides it (the contrast)", async () => {
    const issued = await signedIn();
    const before = await makeStale(issued.sessionId);
    expect(await authenticator.sessionOf(cookieRequest(issued.cookieToken))).not.toBeNull();
    expect(await idleOf(issued.sessionId)).not.toBe(before);
  });

  it("an idle session expires while only stream lookups run", async () => {
    const issued = await signedIn();
    await db.withTransaction(AUTH, (trx) =>
      trx.updateTable("iam.sessions").set({ idle_expires_at: sql<string>`now() - interval '1 second'` }).where("session_id", "=", issued.sessionId).execute(),
    );
    expect(await authenticator.principalOfSession(issued.sessionId)).toBeNull();
    expect(await authenticator.sessionWithoutActivity(cookieRequest(issued.cookieToken))).toBeNull();
  });

  it("principalOfSession is null for a revoked session, a bearer session is checked as a session, and a malformed id is null", async () => {
    const bearer = await signedIn("bearer");
    expect(await authenticator.principalOfSession(bearer.sessionId)).toMatchObject({ sessionId: bearer.sessionId });
    await db.withTransaction(AUTH, (trx) =>
      trx.updateTable("iam.sessions").set({ revoked_at: sql<string>`now()`, revoked_reason: "logout" }).where("session_id", "=", bearer.sessionId).execute(),
    );
    expect(await authenticator.principalOfSession(bearer.sessionId)).toBeNull();
    expect(await authenticator.principalOfSession("not-a-session-id")).toBeNull();
  });
});
