/**
 * IAM-04 sessions against the migrated dev database (specs/16 "## IAM-04", Tests): idle slide
 * capped by absolute; reuse revokes family and session; concurrent refresh of one parent → one
 * child; disabled user's session rejected; RLS own rows only. It runs in the dev box as calc_app.
 * Every test has its own users.
 */
import { randomBytes, randomInt } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyRequest } from "fastify";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import { createMethodPolicies } from "../method-policies/index.js";
import type { MethodPolicies } from "../method-policies/index.js";
import { createUsers } from "../users/index.js";
import { RefreshInvalidError, RefreshReuseError, SESSION_COOKIE, createAuthenticator, createRefresh, createSessions } from "./index.js";
import type { Authenticator, IssueOptions, IssuedSession, RotatedTokens, SessionKind, Sessions } from "./index.js";

const keys = mkdtempSync(join(tmpdir(), "calc-iam-sessions-"));
let db: Database;
let policies: MethodPolicies;
let sessions: Sessions;
let auth: Authenticator;
let rotateRefresh: (refreshToken: string) => Promise<RotatedTokens>;
const users = createUsers();

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

const SYSTEM: Actor = { kind: "system" };
const AUTHENTICATION: Actor = { kind: "authentication" };
const system = <T>(fn: (trx: Db) => Promise<T>): Promise<T> => db.withTransaction(SYSTEM, fn);
const authentication = <T>(fn: (trx: Db) => Promise<T>): Promise<T> => db.withTransaction(AUTHENTICATION, fn);

async function newUser(role: RoleName = "agent"): Promise<string> {
  const user = await system((trx) =>
    users.createUser(trx, { fullName: "Session test", mobile: `9${String(randomInt(1e8, 1e9))}`, status: "active", roles: [role] }),
  );
  return user.userId;
}

function issue(userId: string, kind: SessionKind, options?: IssueOptions): Promise<IssuedSession> {
  return authentication((trx) => sessions.issueSession(trx, userId, kind, ["otp"], { userAgent: "vitest", ipAddress: "127.0.0.1" }, options));
}

/** A fresh request object each time: the authenticator memoises per request. */
function cookieRequest(token: string | undefined): FastifyRequest {
  return { headers: { cookie: `${SESSION_COOKIE}=${token ?? ""}` } } as unknown as FastifyRequest;
}
function bearerRequest(token: string | undefined): FastifyRequest {
  return { headers: { authorization: `Bearer ${token ?? ""}` } } as unknown as FastifyRequest;
}

interface SessionRow {
  revoked_at: string | null;
  revoked_reason: string | null;
  idle_is_absolute: boolean;
  idle_seconds: number;
  absolute_text: string;
  idle_text: string;
  seen_seconds_ago: number;
}

function sessionRow(sessionId: string): Promise<SessionRow> {
  return system(async (trx) => {
    const result = await sql<SessionRow>`
      select revoked_at::text as revoked_at, revoked_reason,
             idle_expires_at = absolute_expires_at as idle_is_absolute,
             extract(epoch from (idle_expires_at - now()))::float8 as idle_seconds,
             absolute_expires_at::text as absolute_text, idle_expires_at::text as idle_text,
             extract(epoch from (now() - last_seen_at))::float8 as seen_seconds_ago
        from iam.sessions where session_id = ${sessionId}`.execute(trx);
    const row = result.rows[0];
    if (row === undefined) throw new Error("no session row");
    return row;
  });
}

interface RefreshRow {
  refresh_token_id: string;
  parent_refresh_token_id: string | null;
  used: boolean;
  revoked_reason: string | null;
  revoked: boolean;
  capped: boolean;
}

function refreshRows(sessionId: string): Promise<RefreshRow[]> {
  return system(async (trx) => {
    const result = await sql<RefreshRow>`
      select t.refresh_token_id, t.parent_refresh_token_id, t.used_at is not null as used,
             t.revoked_at is not null as revoked, t.revoked_reason,
             t.expires_at <= s.absolute_expires_at as capped
        from iam.refresh_tokens t join iam.sessions s on s.session_id = t.session_id
       where t.session_id = ${sessionId}
       order by t.created_at, t.refresh_token_id`.execute(trx);
    return result.rows;
  });
}

/** Sets the activity columns the slide reads (both are updatable by the `authentication` actor). */
async function setActivity(sessionId: string, idleInSeconds: number, seenSecondsAgo: number): Promise<void> {
  await authentication((trx) =>
    trx
      .updateTable("iam.sessions")
      .set({
        idle_expires_at: sql<string>`least(now() + make_interval(secs => ${idleInSeconds}), absolute_expires_at)`,
        last_seen_at: sql<string>`now() - make_interval(secs => ${seenSecondsAgo})`,
      })
      .where("session_id", "=", sessionId)
      .execute(),
  );
}

async function idleAgeOf(role: RoleName): Promise<number> {
  return (await system((trx) => policies.effectivePolicy([role], trx))).sessionIdleMaxAge;
}

/** An absolute expiry two minutes ahead: shorter than any idle age the test relies on. */
function soon(): string {
  return new Date(Date.now() + 120_000).toISOString();
}

beforeAll(() => {
  writeFileSync(join(keys, "kek.json"), JSON.stringify({ 1: randomBytes(32).toString("base64") }));
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: join(keys, "kek.json"), KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const crypto = createCrypto(config);
  policies = createMethodPolicies(db);
  sessions = createSessions({ crypto, policies });
  auth = createAuthenticator({ db, crypto, policies });
  rotateRefresh = createRefresh({ db, crypto, policies });
});
afterAll(async () => {
  await db.close();
  rmSync(keys, { recursive: true });
});

describe("idle slide capped by absolute (behaviour 2)", () => {
  it("issues an idle expiry no later than the absolute one", async () => {
    const userId = await newUser();
    const issued = await issue(userId, "cookie", { absoluteExpiresAt: soon() });
    expect(Date.parse(issued.idleExpiresAt)).toBe(Date.parse(issued.absoluteExpiresAt));
    expect((await sessionRow(issued.sessionId)).idle_is_absolute).toBe(true);
  });

  it("slides a cookie session up to the absolute expiry and never past it", async () => {
    expect(await idleAgeOf("agent")).toBeGreaterThan(300);
    const userId = await newUser();
    const issued = await issue(userId, "cookie", { absoluteExpiresAt: soon() });
    const before = await sessionRow(issued.sessionId);
    await setActivity(issued.sessionId, 10, 120);
    expect((await sessionRow(issued.sessionId)).idle_is_absolute).toBe(false);

    const principal = await auth.authenticateRequest(cookieRequest(issued.cookieToken));
    expect(principal?.sessionId).toBe(issued.sessionId);
    const after = await sessionRow(issued.sessionId);
    expect(after.idle_is_absolute).toBe(true);
    expect(after.absolute_text).toBe(before.absolute_text);
    expect(after.seen_seconds_ago).toBeLessThan(5);
  });

  it("slides a cookie session to now + the idle age when the absolute expiry is far", async () => {
    const idleAge = await idleAgeOf("agent");
    const userId = await newUser();
    const issued = await issue(userId, "cookie");
    const before = await sessionRow(issued.sessionId);
    await setActivity(issued.sessionId, 10, 120);

    expect(await auth.authenticateRequest(cookieRequest(issued.cookieToken))).not.toBeNull();
    const after = await sessionRow(issued.sessionId);
    expect(after.absolute_text).toBe(before.absolute_text);
    if (before.idle_is_absolute) {
      expect(after.idle_is_absolute).toBe(true);
    } else {
      expect(after.idle_seconds).toBeGreaterThan(idleAge - 5);
      expect(after.idle_seconds).toBeLessThanOrEqual(idleAge);
    }
  });

  it("writes the slide at most once a minute", async () => {
    const userId = await newUser();
    const issued = await issue(userId, "cookie");
    await setActivity(issued.sessionId, 30, 0);
    const before = await sessionRow(issued.sessionId);

    expect(await auth.authenticateRequest(cookieRequest(issued.cookieToken))).not.toBeNull();
    expect((await sessionRow(issued.sessionId)).idle_text).toBe(before.idle_text);
  });

  it("slides a bearer session on refresh only, capped by the absolute, and the child token never outlives the session", async () => {
    const userId = await newUser();
    const issued = await issue(userId, "bearer", { absoluteExpiresAt: soon() });
    expect((await refreshRows(issued.sessionId)).every((row) => row.capped)).toBe(true);

    // A bearer request does not slide.
    await setActivity(issued.sessionId, 10, 120);
    const unslid = await sessionRow(issued.sessionId);
    expect(await auth.authenticateRequest(bearerRequest(issued.accessToken))).not.toBeNull();
    expect((await sessionRow(issued.sessionId)).idle_text).toBe(unslid.idle_text);

    // The refresh slides, up to the absolute expiry.
    const rotated = await rotateRefresh(issued.refreshToken ?? "");
    const after = await sessionRow(issued.sessionId);
    expect(after.idle_is_absolute).toBe(true);
    expect(after.absolute_text).toBe(unslid.absolute_text);
    expect(rotated.expiresIn).toBeLessThanOrEqual(120);
    const rows = await refreshRows(issued.sessionId);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.capped)).toBe(true);
  });
});

describe("refresh reuse revokes family and session (behaviour 4)", () => {
  it("rotates: the old access token stops working, the new one works", async () => {
    const userId = await newUser();
    const issued = await issue(userId, "bearer");
    const rotated = await rotateRefresh(issued.refreshToken ?? "");
    expect(rotated.refreshToken).not.toBe(issued.refreshToken);
    expect(rotated.accessToken).not.toBe(issued.accessToken);
    expect(rotated.expiresIn).toBeLessThanOrEqual(15 * 60);
    expect(await auth.authenticateRequest(bearerRequest(issued.accessToken))).toBeNull();
    expect((await auth.authenticateRequest(bearerRequest(rotated.accessToken)))?.sessionId).toBe(issued.sessionId);

    const rows = await refreshRows(issued.sessionId);
    expect(rows).toHaveLength(2);
    const [parent, child] = rows;
    expect(parent?.used).toBe(true);
    expect(child?.parent_refresh_token_id).toBe(parent?.refresh_token_id);
    expect(child?.used).toBe(false);
  });

  it("a spent token revokes the whole family and the session, is audited and answers reuse", async () => {
    const userId = await newUser();
    const issued = await issue(userId, "bearer");
    const rotated = await rotateRefresh(issued.refreshToken ?? "");

    await expect(rotateRefresh(issued.refreshToken ?? "")).rejects.toBeInstanceOf(RefreshReuseError);

    const rows = await refreshRows(issued.sessionId);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.revoked).toBe(true);
      expect(row.revoked_reason).toBe("reuse_detected");
    }
    const session = await sessionRow(issued.sessionId);
    expect(session.revoked_at).not.toBeNull();
    expect(session.revoked_reason).toBe("reuse_detected");

    const audited = await system((trx) =>
      trx.selectFrom("platform.audit_log").select("action_name").where("entity_type", "=", "session").where("entity_id", "=", issued.sessionId)
        .where("action_name", "=", "refresh_reuse_detected").execute(),
    );
    expect(audited).toHaveLength(1);

    // The child of the legitimate holder is dead too, and so is the session's access token.
    await expect(rotateRefresh(rotated.refreshToken)).rejects.toBeInstanceOf(RefreshReuseError);
    expect(await auth.authenticateRequest(bearerRequest(rotated.accessToken))).toBeNull();
  });

  it("a revoked token is refused as reuse", async () => {
    const userId = await newUser();
    const issued = await issue(userId, "bearer");
    expect(await authentication((trx) => sessions.revokeSession(trx, issued.sessionId, "logout"))).toBe(true);
    await expect(rotateRefresh(issued.refreshToken ?? "")).rejects.toBeInstanceOf(RefreshReuseError);
    expect((await refreshRows(issued.sessionId)).filter((row) => row.parent_refresh_token_id !== null)).toHaveLength(0);
  });

  it("an unknown token is refused without touching anything", async () => {
    await expect(rotateRefresh(randomBytes(32).toString("base64url"))).rejects.toBeInstanceOf(RefreshInvalidError);
  });
});

describe("concurrent refresh of one parent (behaviour 4)", () => {
  it("makes exactly one child", async () => {
    const userId = await newUser();
    const issued = await issue(userId, "bearer");
    const [root] = await refreshRows(issued.sessionId);
    if (root === undefined) throw new Error("no refresh token issued");

    const results = await Promise.allSettled([rotateRefresh(issued.refreshToken ?? ""), rotateRefresh(issued.refreshToken ?? "")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.reason).toBeInstanceOf(RefreshReuseError);

    const children = (await refreshRows(issued.sessionId)).filter((row) => row.parent_refresh_token_id === root.refresh_token_id);
    expect(children).toHaveLength(1);
  });
});

describe("disabled user's session rejected (behaviour 2)", () => {
  it("refuses the cookie and bearer sessions of a disabled user", async () => {
    const userId = await newUser();
    const cookie = await issue(userId, "cookie");
    const bearer = await issue(userId, "bearer");
    expect(await auth.authenticateRequest(cookieRequest(cookie.cookieToken))).not.toBeNull();
    expect(await auth.authenticateRequest(bearerRequest(bearer.accessToken))).not.toBeNull();

    await system((trx) => users.disableUser(trx, userId, "test"));

    expect(await auth.authenticateRequest(cookieRequest(cookie.cookieToken))).toBeNull();
    expect(await auth.authenticateRequest(bearerRequest(bearer.accessToken))).toBeNull();
    await expect(rotateRefresh(bearer.refreshToken ?? "")).rejects.toThrow();
    expect((await refreshRows(bearer.sessionId)).filter((row) => row.parent_refresh_token_id !== null)).toHaveLength(0);
  });

  it("refuses a session that is not revoked when its user is no longer active", async () => {
    const userId = await newUser();
    const cookie = await issue(userId, "cookie");
    const bearer = await issue(userId, "bearer");
    // `invited` does not fire the revoking trigger: only the users.status join refuses it.
    await system((trx) => trx.updateTable("iam.users").set({ status: "invited" }).where("user_id", "=", userId).execute());
    expect((await sessionRow(cookie.sessionId)).revoked_at).toBeNull();

    expect(await auth.authenticateRequest(cookieRequest(cookie.cookieToken))).toBeNull();
    expect(await auth.authenticateRequest(bearerRequest(bearer.accessToken))).toBeNull();
    await expect(rotateRefresh(bearer.refreshToken ?? "")).rejects.toBeInstanceOf(RefreshInvalidError);
  });

  it("refuses a session past its idle expiry", async () => {
    const userId = await newUser();
    const cookie = await issue(userId, "cookie");
    await setActivity(cookie.sessionId, -1, 120);
    expect(await auth.authenticateRequest(cookieRequest(cookie.cookieToken))).toBeNull();
  });
});

describe("RLS own rows only", () => {
  it("a user reads only their own sessions and refresh tokens", async () => {
    const me = await newUser();
    const other = await newUser();
    const mine = [await issue(me, "cookie"), await issue(me, "bearer")];
    const theirs = await issue(other, "bearer");
    const self: Actor = { kind: "agent", userId: me };

    const seen = await db.withTransaction(self, (trx) => trx.selectFrom("iam.sessions").select(["session_id", "user_id"]).execute());
    expect(seen.every((row) => row.user_id === me)).toBe(true);
    expect(seen.map((row) => row.session_id).sort()).toEqual(mine.map((session) => session.sessionId).sort());

    const tokens = await db.withTransaction(self, (trx) => trx.selectFrom("iam.refresh_tokens").select("session_id").execute());
    expect(tokens.length).toBeGreaterThan(0);
    expect(tokens.every((row) => row.session_id === mine[1]?.sessionId)).toBe(true);
    expect(tokens.some((row) => row.session_id === theirs.sessionId)).toBe(false);
  });

  it("a user cannot revoke another user's session but can revoke their own", async () => {
    const me = await newUser();
    const other = await newUser();
    const mine = await issue(me, "cookie");
    const theirs = await issue(other, "bearer");
    const self: Actor = { kind: "agent", userId: me };

    const direct = await db.withTransaction(self, (trx) =>
      trx.updateTable("iam.sessions").set({ revoked_at: sql<string>`now()`, revoked_reason: "logout" }).where("session_id", "=", theirs.sessionId).executeTakeFirst(),
    );
    expect(direct.numUpdatedRows).toBe(0n);
    expect(await db.withTransaction(self, (trx) => sessions.revokeSession(trx, theirs.sessionId, "logout"))).toBe(false);
    const untouched = await sessionRow(theirs.sessionId);
    expect(untouched.revoked_at).toBeNull();
    expect((await refreshRows(theirs.sessionId)).every((row) => !row.revoked)).toBe(true);

    expect(await db.withTransaction(self, (trx) => sessions.revokeSession(trx, mine.sessionId, "logout"))).toBe(true);
    expect((await sessionRow(mine.sessionId)).revoked_reason).toBe("logout");
  });

  it("a user can never insert a session", async () => {
    const me = await newUser();
    await expect(
      db.withTransaction({ kind: "agent", userId: me }, (trx) => sessions.issueSession(trx, me, "cookie", ["otp"], {})),
    ).rejects.toThrow();
  });
});
