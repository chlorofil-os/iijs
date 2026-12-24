/**
 * IAM-05 challenges against the migrated dev database (specs/16 "## IAM-05" tests). It runs in the
 * dev box as calc_app, like the AP-02 tests. Every test uses its own random contacts and address;
 * messages are captured instead of sent.
 */
import { randomInt } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../platform/config/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database } from "../../platform/db/index.js";
import { createMethodPolicies } from "../method-policies/index.js";
import { createSessions } from "../sessions/index.js";
import { createThrottles } from "../throttles/index.js";
import { createUsers } from "../users/index.js";
import type { RoleName } from "../../platform/authz/index.js";
import type { User } from "../users/index.js";
import { challengesPurger, createChallenges } from "./index.js";
import type { Challenges, RequestInfo } from "./index.js";

const sent: { to: string; code?: string; url?: string }[] = [];
let emailOtp = false;
/** The users IAM-05 reported as registered, with whether their row was visible in that transaction. */
const registered: { userId: string; inTransaction: boolean }[] = [];
let db: Database;
let admin: string;
let challenges: Challenges;
const users = createUsers();

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

const mobile = (): string => `+919${String(randomInt(1e8, 1e9))}`;
const email = (): string => `iam05-${String(randomInt(1e12))}@calc-v2.test`;
const from = (): RequestInfo => ({ device: { ipAddress: `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(256))}` } });
const lastTo = (to: string) => sent.filter((message) => message.to === to).at(-1);
const wrong = (code: string | undefined): string => (code === "000000" ? "111111" : "000000");
const tokenOf = (url: string | undefined): string => new URL(url ?? "").hash.slice(3);

async function addUser(status: "invited" | "active", contact: { mobile?: string; email?: string }, roles: RoleName[] = ["agent"]): Promise<User> {
  return db.withTransaction({ kind: "system" }, (trx) => users.createUser(trx, { fullName: "Test user", status, roles, ...contact }));
}

async function login(to: string, info = from()) {
  const { challengeId } = await challenges.requestOtp({ mobile: to, channel: "sms", purpose: "login" }, info);
  return { challengeId, code: lastTo(to)?.code };
}

const verify = (challengeId: string, code: string | undefined, extra: { mobile?: string; fullName?: string } = {}) =>
  challenges.verifyOtp({ challengeId, code: code ?? "", kind: "cookie", ...extra }, from());

beforeAll(async () => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const crypto = createCrypto(config);
  const policies = createMethodPolicies(db);
  challenges = createChallenges({
    db, crypto, users, policies,
    sessions: createSessions({ crypto, policies }),
    throttles: createThrottles(crypto),
    notify: {
      sendOtp: async (_channel, to, code) => void sent.push({ to, code }),
      sendEmail: async (to, _kind, vars) => {
        sent.push({ to, ...(vars.url === undefined ? {} : { url: vars.url }) });
        return { provider: "test" };
      },
    },
    emailOtpEnabled: async () => emailOtp,
    publicOrigin: "http://localhost:3000",
    log: { error: () => undefined },
    prepareRegistration: async () => {
      await db.withTransaction({ kind: "system" }, (trx) => trx.selectFrom("platform.settings").select("setting_key").limit(1).execute());
      return async (trx, userId) => {
        const row = await trx.selectFrom("iam.users").select("user_id").where("user_id", "=", userId).executeTakeFirst();
        registered.push({ userId, inTransaction: row !== undefined });
      };
    },
  });
  admin = (await addUser("active", { email: email() }, ["super_admin"])).userId;
});
afterAll(() => db.close());

describe("one-time passwords", () => {
  it("signs an active user in once, at level 1", async () => {
    const to = mobile();
    const user = await addUser("active", { mobile: to });
    const { challengeId, code } = await login(to);
    const result = await verify(challengeId, code);
    expect(result).toMatchObject({ isNew: false, user: { userId: user.userId }, issued: { authLevel: 1, methods: ["otp"] } });
    await expect(verify(challengeId, code)).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("asks for a second factor only where the role policy does", async () => {
    for (const [role, required] of [["agent", false], ["operations", true]] as const) {
      const to = mobile();
      await addUser("active", { mobile: to }, [role]);
      const { challengeId, code } = await login(to);
      expect((await verify(challengeId, code)).secondFactorRequired).toBe(required);
    }
  });

  it("answers an unknown, a disabled and an invited contact like a known one and sends nothing", async () => {
    const [unknown, invited, disabled, active] = [mobile(), mobile(), mobile(), mobile()];
    await addUser("invited", { mobile: invited });
    await addUser("active", { mobile: active });
    const user = await addUser("active", { mobile: disabled });
    await db.withTransaction({ kind: "system" }, (trx) => users.disableUser(trx, user.userId, "test"));
    for (const to of [unknown, invited, disabled, active]) {
      const answer = await challenges.requestOtp({ mobile: to, channel: "sms", purpose: "login" }, from());
      expect(Object.keys(answer).sort()).toEqual(["challengeId", "resendAfter"]);
      expect(lastTo(to) !== undefined).toBe(to === active);
      await expect(verify(answer.challengeId, "000000")).rejects.toMatchObject({ code: "invalid_credentials" });
    }
  });

  it("refuses the right code after five wrong ones", async () => {
    const to = mobile();
    await addUser("active", { mobile: to });
    const { challengeId, code } = await login(to);
    for (let i = 0; i < 5; i += 1) await expect(verify(challengeId, wrong(code))).rejects.toMatchObject({ code: "invalid_credentials" });
    await expect(verify(challengeId, code)).rejects.toMatchObject({ code: "too_many_attempts" });
  });

  it("keeps the failure count over a resend", async () => {
    const to = mobile();
    await addUser("active", { mobile: to });
    for (let round = 0; round < 2; round += 1) {
      const { challengeId, code } = await login(to);
      for (let i = 0; i < 5; i += 1) await expect(verify(challengeId, wrong(code))).rejects.toMatchObject({ code: "invalid_credentials" });
    }
    const { challengeId, code } = await login(to);
    await expect(verify(challengeId, code)).rejects.toMatchObject({ code: "too_many_attempts" });
  });

  it("allows one of two verifications sent together", async () => {
    const to = mobile();
    await addUser("active", { mobile: to });
    const { challengeId, code } = await login(to);
    const results = await Promise.allSettled([verify(challengeId, code), verify(challengeId, code)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  });

  it("limits requests per contact and per address, also when sent together", async () => {
    const to = mobile();
    const perTarget = await Promise.allSettled(Array.from({ length: 5 }, () => login(to)));
    expect(perTarget.filter((result) => result.status === "fulfilled")).toHaveLength(3);
    const info = from();
    const perIp = await Promise.allSettled(Array.from({ length: 12 }, () => login(mobile(), info)));
    expect(perIp.filter((result) => result.status === "fulfilled")).toHaveLength(10);
  });

  it("refuses a code sent to a number the user no longer has", async () => {
    const to = mobile();
    const user = await addUser("active", { mobile: to });
    const { challengeId, code } = await login(to);
    await db.withTransaction({ kind: "system" }, (trx) => users.updateUser(trx, user.userId, { mobile: mobile() }));
    await expect(verify(challengeId, code)).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("registers a customer only with the number that got the code", async () => {
    const to = mobile();
    const { challengeId } = await challenges.requestOtp({ mobile: to, channel: "sms", purpose: "register" }, from());
    const code = lastTo(to)?.code;
    await expect(verify(challengeId, code)).rejects.toMatchObject({ field: "mobile" });
    await expect(verify(challengeId, code, { mobile: mobile(), fullName: "New" })).rejects.toMatchObject({ code: "invalid_credentials" });
    const result = await verify(challengeId, code, { mobile: to, fullName: "New" });
    expect(result).toMatchObject({ isNew: true, user: { mobileNumber: to, status: "active", roles: ["customer"] } });
    expect(result.user.mobileVerifiedAt).toBeDefined();
    // IAM-10 behaviour 1: the consent hook ran once, in the sign-up transaction.
    expect(registered.filter((entry) => entry.userId === result.user.userId)).toEqual([{ userId: result.user.userId, inTransaction: true }]);

    // Registering again with the same number signs in to the account and is no new registration.
    const again = await challenges.requestOtp({ mobile: to, channel: "sms", purpose: "register" }, from());
    const signedIn = await verify(again.challengeId, lastTo(to)?.code, { mobile: to, fullName: "New" });
    expect(signedIn).toMatchObject({ isNew: false, user: { userId: result.user.userId } });
    expect(registered.filter((entry) => entry.userId === result.user.userId)).toHaveLength(1);
  });

  it("offers e-mail codes only when the setting allows, and only to sign in", async () => {
    const to = email();
    await addUser("active", { email: to });
    const request = (purpose: "login" | "register") => challenges.requestOtp({ email: to, channel: "email", purpose }, from());
    await expect(request("login")).rejects.toMatchObject({ field: "channel" });
    emailOtp = true;
    try {
      await expect(request("register")).rejects.toMatchObject({ field: "channel" });
      const { challengeId } = await request("login");
      expect((await verify(challengeId, lastTo(to)?.code)).user.emailVerifiedAt).toBeDefined();
    } finally {
      emailOtp = false;
    }
  });

  it("stores neither the contact nor the code", async () => {
    const to = mobile();
    await addUser("active", { mobile: to });
    const { challengeId, code } = await login(to);
    const row = await db.withTransaction({ kind: "system" }, (trx) => trx.selectFrom("iam.challenges").selectAll().where("challenge_id", "=", challengeId).executeTakeFirstOrThrow());
    const audits = await db.withTransaction({ kind: "system" }, (trx) => trx.selectFrom("platform.audit_log").select("metadata").where("entity_id", "=", challengeId).execute());
    const stored = JSON.stringify([row.target_hash, row.secret_hash, audits]);
    expect(audits).toHaveLength(1);
    expect(stored).not.toContain(to.slice(3));
    expect(stored).not.toContain(`"${String(code)}"`);
  });
});

describe("magic links", () => {
  it("signs in from the browser that asked, once", async () => {
    const to = email();
    await addUser("active", { email: to });
    const nonce = await challenges.requestMagicLink({ email: to, purpose: "login" }, undefined, from());
    const token = tokenOf(lastTo(to)?.url);
    const confirm = (cookie: string | undefined) => challenges.confirmMagicLink(token, cookie, "cookie", from());
    await expect(confirm(undefined)).rejects.toMatchObject({ code: "same_browser_required" });
    await expect(confirm("x".repeat(43))).rejects.toMatchObject({ code: "same_browser_required" });
    expect(await confirm(nonce)).toMatchObject({ purpose: "login", issued: { methods: ["magic_link"], authLevel: 1 } });
    await expect(confirm(nonce)).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("gives an unknown address a nonce and no message", async () => {
    const to = email();
    expect(await challenges.requestMagicLink({ email: to, purpose: "login" }, undefined, from())).toHaveLength(43);
    expect(lastTo(to)).toBeUndefined();
  });

  it("needs a session to link an address", async () => {
    await expect(challenges.requestMagicLink({ email: email(), purpose: "link_email" }, undefined, from())).rejects.toMatchObject({ code: "session_expired" });
  });
});

describe("invites", () => {
  it("opens no session by itself, then signs in with the code to the recorded mobile and closes the link", async () => {
    const contact = { mobile: mobile(), email: email() };
    const user = await addUser("invited", contact);
    await challenges.issueInvite(user.userId, admin);
    const token = tokenOf(lastTo(contact.email)?.url);
    expect(await challenges.confirmMagicLink(token, undefined, "cookie", from())).toEqual({ purpose: "invite" });

    await challenges.acceptInvite(token, from());
    const resent = await challenges.acceptInvite(token, from());
    expect(resent.mobileHint).toMatch(/^\*+\d\d$/);
    const result = await verify(resent.challengeId, lastTo(contact.mobile)?.code);
    expect(result).toMatchObject({ isNew: true, user: { status: "active" }, issued: { authLevel: 1 } });
    await expect(challenges.acceptInvite(token, from())).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("revokes the old link, and the code it sent, when a new one is issued", async () => {
    const contact = { mobile: mobile(), email: email() };
    const user = await addUser("invited", contact);
    await challenges.issueInvite(user.userId, admin);
    const old = tokenOf(lastTo(contact.email)?.url);
    const pending = await challenges.acceptInvite(old, from());
    const code = lastTo(contact.mobile)?.code;
    await challenges.issueInvite(user.userId, admin);
    await expect(challenges.acceptInvite(old, from())).rejects.toMatchObject({ code: "invalid_credentials" });
    await expect(verify(pending.challengeId, code)).rejects.toMatchObject({ code: "invalid_credentials" });
  });

  it("is refused for a user without a mobile or already active", async () => {
    const [noMobile, active] = [await addUser("invited", { email: email() }), await addUser("active", { mobile: mobile(), email: email() })];
    await expect(challenges.issueInvite(noMobile.userId, admin)).rejects.toMatchObject({ reason: "mobile" });
    await expect(challenges.issueInvite(active.userId, admin)).rejects.toMatchObject({ reason: "status" });
  });
});

describe("retention", () => {
  it("removes rows a day after expiry and records an unused link", async () => {
    const user = await addUser("active", { email: email() });
    const insert = (hours: number) =>
      db.withTransaction({ kind: "system" }, async (trx) => {
        const row = await sql<{ challenge_id: string }>`
          insert into iam.challenges (delivery_method, purpose, user_id, target_hash, secret_hash, binding_hash, device_id, created_at, expires_at)
          values ('magic_link', 'login', ${user.userId}, 'test', 'test', 'test', gen_random_uuid(),
                  now() - make_interval(hours => ${hours}), now() - make_interval(hours => ${hours}) + interval '10 minutes')
          returning challenge_id`.execute(trx);
        return row.rows[0]?.challenge_id ?? "";
      });
    const [old, recent] = [await insert(26), await insert(2)];
    await challengesPurger(db).run(new Date());
    await db.withTransaction({ kind: "system" }, async (trx) => {
      const left = await trx.selectFrom("iam.challenges").select("challenge_id").where("challenge_id", "in", [old, recent]).execute();
      expect(left.map((row) => row.challenge_id)).toEqual([recent]);
      const audits = await trx.selectFrom("platform.audit_log").select("action_name").where("entity_id", "=", old).execute();
      expect(audits.map((row) => row.action_name)).toEqual(["magic_link_expired"]);
    });
  });
});
