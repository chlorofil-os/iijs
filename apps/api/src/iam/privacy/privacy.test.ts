/**
 * IAM-10 privacy against the migrated dev database (specs/16 "## IAM-10" Tests; doc 08 §4). It
 * runs in the dev box as calc_app. Every test has its own users; events are captured instead of
 * enqueued.
 *
 * - after anonymisation no PII of the user remains outside retained snapshots;
 * - sessions dead;
 * - consents history intact;
 * - export contains only the caller's data.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccessGuard, toActor } from "../../platform/authz/index.js";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import type { Config } from "../../platform/config/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { DomainEvent, Events } from "../../platform/events/index.js";
import { createApp, problem } from "../../platform/http/index.js";
import { appConfig, createSettings } from "../../platform/settings/index.js";
import { createMethodPolicies } from "../method-policies/index.js";
import { createSessions } from "../sessions/index.js";
import type { Sessions } from "../sessions/index.js";
import { createUsers } from "../users/index.js";
import { AnonymisationRefusedError, REGISTRATION_CONSENT_PURPOSE, createPrivacy, privacyRoutes, recordConsent, withdrawConsent } from "./index.js";
import type { Anonymiser, Privacy } from "./index.js";

const keys = mkdtempSync(join(tmpdir(), "calc-privacy-"));
const published: DomainEvent[] = [];
const events: Events = {
  publish: async (_trx, event) => {
    published.push(event);
    return randomUUID();
  },
  subscribe: () => undefined,
};
const users = createUsers({ events });
let config: Config;
let db: Database;
let sessions: Sessions;
let privacy: Privacy;

/** What the fake module anonymiser saw, and whether it refuses. */
const anonymised: string[] = [];
const refusing = new Set<string>();
const kept: Anonymiser = {
  name: "test-finance",
  async anonymise(trx, userId) {
    // Runs in the caller's transaction: it sees the user still as it was.
    const row = await trx.selectFrom("iam.users").select("status").where("user_id", "=", userId).executeTakeFirst();
    expect(row?.status).toBe("active");
    if (refusing.has(userId)) throw new AnonymisationRefusedError([{ module: "test-finance", reason: "an open payout batch holds the record" }]);
    anonymised.push(userId);
    return { retained: ["finance rows", "invoice legal-name snapshot"] };
  },
};

const system = <T>(fn: (trx: Db) => Promise<T>): Promise<T> => db.withTransaction({ kind: "system" }, fn);
const asSelf = <T>(who: Principal, fn: (trx: Db) => Promise<T>): Promise<T> => db.withTransaction(toActor(who), fn);
const mobile = () => `9${String(randomInt(1e8, 1e9))}`;
const address = () => `${randomUUID()}@example.in`;

interface Person {
  principal: Principal;
  fullName: string;
  mobileNumber: string;
  emailAddress: string;
  sessionIds: string[];
}

/** An active user with a full profile, a cookie and a bearer session, a linked account and an open challenge. */
async function person(role: RoleName = "customer"): Promise<Person> {
  const fullName = `Privacy Test ${randomUUID().slice(0, 8)}`;
  const email = address();
  const user = await system((trx) => users.createUser(trx, { fullName, mobile: mobile(), email, status: "active", roles: [role] }));
  await system(async (trx) => {
    await trx
      .updateTable("iam.users")
      .set({ organisation_name: "Privacy Test Motors", state_code: "29", pin_code: "560001", mobile_verified_at: sql<string>`now()`, email_verified_at: sql<string>`now()` })
      .where("user_id", "=", user.userId)
      .execute();
    await trx
      .insertInto("iam.external_identities")
      .values({ user_id: user.userId, provider: "google", issuer: "https://accounts.google.com", provider_subject: randomUUID(), linked_email_address: email, is_email_verified: true, link_method: "session" })
      .execute();
    await trx
      .insertInto("iam.challenges")
      .values({
        delivery_method: "otp_sms", purpose: "login", user_id: user.userId, target_hash: "test-target-hash", secret_hash: "test-secret-hash",
        device_id: randomUUID(), expires_at: sql<string>`now() + interval '4 minutes'`,
      })
      .execute();
  });
  const [cookie, bearer] = await db.withTransaction({ kind: "authentication" }, async (trx) => [
    await sessions.issueSession(trx, user.userId, "cookie", ["otp"], {}),
    await sessions.issueSession(trx, user.userId, "bearer", ["otp"], {}),
  ]);
  return {
    principal: { userId: user.userId, roles: [role], sessionId: cookie.sessionId, authLevel: 1 },
    fullName,
    mobileNumber: user.mobileNumber ?? "",
    emailAddress: email,
    sessionIds: [cookie.sessionId, bearer.sessionId],
  };
}

async function consentRows(userId: string) {
  return system((trx) =>
    trx.selectFrom("iam.consents").select(["consent_id", "purpose", "notice_version", "granted_at", "withdrawn_at"]).where("user_id", "=", userId).orderBy("consent_id").execute(),
  );
}

beforeAll(() => {
  writeFileSync(join(keys, "kek.json"), JSON.stringify({ 1: randomBytes(32).toString("base64") }));
  const role = (name: string) => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== name) url.searchParams.set("options", `-crole=${name}`);
    return url.toString();
  };
  config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "https://calc.example.in",
    DATABASE_URL: role("calc_app"), DATABASE_READONLY_URL: role("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: join(keys, "kek.json"), KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const crypto = createCrypto(config);
  sessions = createSessions({ crypto, policies: createMethodPolicies(db) });
  privacy = createPrivacy({ db, users, events, noticeVersion: async () => "7" });
  privacy.registerAnonymiser(kept);
  privacy.registerDataExporter({ name: "test-quotes", export: async (userId) => ({ owner: userId, quotes: [] }) });
});
afterAll(async () => {
  await db.close();
  rmSync(keys, { recursive: true });
});

describe("consents", () => {
  it("records a consent per purpose and notice version, and withdrawal only sets withdrawn_at", async () => {
    const me = await person();
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "data_processing", "1"));
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "marketing", "1"));
    // The same consent again is no second row.
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "marketing", "1"));
    const before = await consentRows(me.principal.userId);
    expect(before.map((row) => [row.purpose, row.notice_version, row.withdrawn_at])).toEqual([
      ["data_processing", "1", null],
      ["marketing", "1", null],
    ]);

    await asSelf(me.principal, (trx) => withdrawConsent(trx, me.principal.userId, "marketing"));
    const after = await consentRows(me.principal.userId);
    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(before[0]);
    expect(after[1]).toMatchObject({ consent_id: before[1]?.consent_id, purpose: "marketing", notice_version: "1", granted_at: before[1]?.granted_at });
    expect(after[1]?.withdrawn_at).not.toBeNull();

    // A new notice version is a new row; the withdrawn one stays as it was.
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "marketing", "2"));
    const again = await consentRows(me.principal.userId);
    expect(again).toHaveLength(3);
    expect(again[1]).toEqual(after[1]);

    const audited = await system((trx) =>
      trx.selectFrom("platform.audit_log").select("action_name").where("entity_type", "=", "user").where("entity_id", "=", me.principal.userId)
        .where("action_name", "in", ["consent_granted", "consent_withdrawn"]).execute(),
    );
    expect(audited.map((row) => row.action_name).sort()).toEqual(["consent_granted", "consent_granted", "consent_granted", "consent_withdrawn"]);
  });

  it("records the consent of a registration as the authentication actor, under the notice version in force", async () => {
    const me = await person();
    // IAM-05 calls it in the sign-up transaction, whose actor is `authentication` (0046 lets it insert).
    for (let i = 0; i < 2; i += 1) {
      const record = await privacy.prepareRegistrationConsent();
      await db.withTransaction({ kind: "authentication" }, (trx) => record(trx, me.principal.userId));
    }
    expect((await consentRows(me.principal.userId)).map((row) => [row.purpose, row.notice_version, row.withdrawn_at])).toEqual([
      [REGISTRATION_CONSENT_PURPOSE, "7", null],
    ]);
  });

  it("records the consent of a registration when the notice version is not cached yet", async () => {
    const me = await person();
    const settings = createSettings(db);
    const real = createPrivacy({ db, users, noticeVersion: async () => (await settings.getSetting(appConfig)).notice_version });
    const record = await real.prepareRegistrationConsent();
    await db.withTransaction({ kind: "authentication" }, (trx) => record(trx, me.principal.userId));
    expect((await consentRows(me.principal.userId)).map((row) => row.notice_version)).toEqual([(await settings.getSetting(appConfig)).notice_version]);
  });

  it("keeps the last administrator", async () => {
    const [admin, colleague] = [await person("super_admin"), await person("super_admin")];
    const alone = createPrivacy({ db, users: { ...users, listUsers: async (trx) => [await users.getUser(trx, admin.principal.userId)].filter((user) => user !== null) } });
    await expect(asSelf(admin.principal, (trx) => alone.anonymiseUser(trx, admin.principal.userId))).rejects.toBeInstanceOf(AnonymisationRefusedError);
    const several = createPrivacy({ db, users });
    await expect(asSelf(colleague.principal, (trx) => several.anonymiseUser(trx, colleague.principal.userId))).resolves.toEqual({ retained: [] });
  });

  it("refuses a malformed purpose and an empty notice version", async () => {
    const me = await person();
    await expect(asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "Not A Purpose", "1"))).rejects.toThrow();
    await expect(asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "marketing", " "))).rejects.toThrow();
    expect(await consentRows(me.principal.userId)).toEqual([]);
  });
});

describe("anonymisation", () => {
  it("leaves no PII of the user outside the retained snapshots and reports what retention kept", async () => {
    const me = await person();
    published.length = 0;
    const result = await asSelf(me.principal, (trx) => privacy.anonymiseUser(trx, me.principal.userId));
    expect(result).toEqual({ retained: ["finance rows", "invoice legal-name snapshot"] });
    expect(anonymised).toContain(me.principal.userId);

    const row = await system((trx) => trx.selectFrom("iam.users").selectAll().where("user_id", "=", me.principal.userId).executeTakeFirstOrThrow());
    // The row is kept, the identifiers are replaced in place.
    expect(row.status).toBe("anonymised");
    expect(row.full_name).not.toContain(me.fullName);
    expect(row.mobile_number).toBe(`anonymised:${me.principal.userId}`);
    expect([row.email_address, row.organisation_name, row.state_code, row.pin_code, row.webauthn_handle, row.encryption_public_key]).toEqual([null, null, null, null, null, null]);
    expect([row.mobile_verified_at, row.email_verified_at]).toEqual([null, null]);

    // Authentication material holding an identifier is gone.
    const left = await system(async (trx) => ({
      external: await trx.selectFrom("iam.external_identities").select("external_identity_id").where("user_id", "=", me.principal.userId).execute(),
      open: await trx.selectFrom("iam.challenges").select("challenge_id").where("user_id", "=", me.principal.userId).where("consumed_at", "is", null).execute(),
    }));
    expect(left).toEqual({ external: [], open: [] });

    // The audit trail names the fields, never the values.
    const audit = await system((trx) =>
      trx.selectFrom("platform.audit_log").select(["action_name", sql<string>`field_changes::text`.as("changes"), sql<string>`metadata::text`.as("meta")])
        .where("entity_id", "=", me.principal.userId).execute(),
    );
    const anonymisedRow = audit.find((entry) => entry.action_name === "user_anonymised");
    expect(anonymisedRow).toBeDefined();
    expect(JSON.parse(anonymisedRow?.changes ?? "{}")).toMatchObject({ full_name: { changed: true }, mobile_number: { changed: true }, email_address: { changed: true } });
    const text = JSON.stringify(audit);
    for (const value of [me.fullName, me.mobileNumber, me.emailAddress]) expect(text).not.toContain(value);

    expect(published).toEqual([{ name: "UserAnonymised", userId: me.principal.userId }]);
  });

  // 0010 gives iam.challenges to the authentication and system actors only: the trigger's DELETE
  // must still reach the open challenges under the caller's own actor, whichever kind it is.
  it.each<RoleName>(["customer", "operations"])("deletes the open challenges and the TOTP of a %s under their own actor", async (role) => {
    const me = await person(role);
    await system(async (trx) => {
      await trx.insertInto("iam.totp").values({ user_id: me.principal.userId, secret_encrypted: Buffer.from("test-secret"), confirmed_at: sql<string>`now()` }).execute();
      await trx
        .insertInto("iam.challenges")
        .values({
          delivery_method: "otp_sms", purpose: "login", user_id: me.principal.userId, target_hash: "consumed-target-hash", secret_hash: "consumed-secret-hash",
          device_id: randomUUID(), expires_at: sql<string>`now() + interval '4 minutes'`, consumed_at: sql<string>`now()`,
        })
        .execute();
    });
    await asSelf(me.principal, (trx) => privacy.anonymiseUser(trx, me.principal.userId));
    const left = await system(async (trx) => ({
      open: await trx.selectFrom("iam.challenges").select("challenge_id").where("user_id", "=", me.principal.userId).where("consumed_at", "is", null).execute(),
      consumed: await trx.selectFrom("iam.challenges").select("target_hash").where("user_id", "=", me.principal.userId).where("consumed_at", "is not", null).execute(),
      totp: await trx.selectFrom("iam.totp").select("user_id").where("user_id", "=", me.principal.userId).execute(),
    }));
    expect(left).toEqual({ open: [], consumed: [{ target_hash: "consumed-target-hash" }], totp: [] });
  });

  it("kills every session and refresh token of the user", async () => {
    const me = await person();
    await asSelf(me.principal, (trx) => privacy.anonymiseUser(trx, me.principal.userId));
    const state = await system(async (trx) => ({
      live: await trx.selectFrom("iam.sessions").select("session_id").where("user_id", "=", me.principal.userId).where("revoked_at", "is", null).execute(),
      revoked: await trx.selectFrom("iam.sessions").select("session_id").where("session_id", "in", me.sessionIds).where("revoked_at", "is not", null).execute(),
      tokens: await trx.selectFrom("iam.refresh_tokens").select("refresh_token_id").where("session_id", "in", me.sessionIds).where("revoked_at", "is", null).execute(),
    }));
    expect(state.live).toEqual([]);
    expect(state.revoked).toHaveLength(2);
    expect(state.tokens).toEqual([]);
  });

  it("keeps the consents history intact", async () => {
    const me = await person();
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "data_processing", "1"));
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "marketing", "1"));
    await asSelf(me.principal, (trx) => withdrawConsent(trx, me.principal.userId, "marketing"));
    const before = await consentRows(me.principal.userId);
    await asSelf(me.principal, (trx) => privacy.anonymiseUser(trx, me.principal.userId));
    expect(await consentRows(me.principal.userId)).toEqual(before);
  });

  it("changes nothing when retention forbids it now, and names the module", async () => {
    const me = await person();
    refusing.add(me.principal.userId);
    published.length = 0;
    const refused = await asSelf(me.principal, (trx) => privacy.anonymiseUser(trx, me.principal.userId)).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(AnonymisationRefusedError);
    expect((refused as AnonymisationRefusedError).refusals).toEqual([{ module: "test-finance", reason: "an open payout batch holds the record" }]);
    const row = await system((trx) => trx.selectFrom("iam.users").select(["status", "full_name"]).where("user_id", "=", me.principal.userId).executeTakeFirstOrThrow());
    expect(row).toEqual({ status: "active", full_name: me.fullName });
    expect(published).toEqual([]);
    refusing.delete(me.principal.userId);
  });
});

describe("export", () => {
  it("contains only the caller's data", async () => {
    const [me, other] = [await person(), await person()];
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "data_processing", "1"));
    await asSelf(other.principal, (trx) => recordConsent(trx, other.principal.userId, "marketing", "1"));

    const exported = await privacy.exportUserData(me.principal.userId);
    expect(Object.keys(exported).sort()).toEqual(["consents", "profile", "test-quotes"]);
    expect(exported.profile).toMatchObject({ user_id: me.principal.userId, full_name: me.fullName, mobile_number: me.mobileNumber });
    expect(exported.consents).toEqual([expect.objectContaining({ purpose: "data_processing", notice_version: "1", withdrawn_at: null })]);
    expect(exported["test-quotes"]).toEqual({ owner: me.principal.userId, quotes: [] });
    const text = JSON.stringify(exported);
    for (const value of [other.principal.userId, other.fullName, other.mobileNumber, other.emailAddress, "marketing"]) expect(text).not.toContain(value);

    // The request and its completion are on record.
    const audited = await system((trx) =>
      trx.selectFrom("platform.audit_log").select("action_name").where("entity_type", "=", "user").where("entity_id", "=", me.principal.userId)
        .where("action_name", "in", ["privacy_request_received", "user_data_exported"]).orderBy("audit_log_id").execute(),
    );
    expect(audited.map((row) => row.action_name)).toEqual(["privacy_request_received", "user_data_exported"]);
  });
});

describe("DELETE /me", () => {
  async function appFor(caller: () => Principal, requireFreshStepUp: (principal: Principal) => Promise<void> = async () => undefined) {
    const app = await createApp({
      config,
      csrf: { verify: async () => "valid" },
      guards: { access: createAccessGuard(async () => caller()), stepUp: () => async () => undefined },
    });
    app.register("/api/v1", privacyRoutes({ db, privacy, requireFreshStepUp }));
    await app.server.ready();
    return app;
  }
  const remove = (app: Awaited<ReturnType<typeof appFor>>) =>
    app.server.inject({ method: "DELETE", url: "/api/v1/me", headers: { host: "calc.example.in", "x-csrf-token": "t" } });

  it("anonymises the caller in one go, tells what was retained and ends the session in the browser", async () => {
    const me = await person();
    const app = await appFor(() => me.principal);
    const answer = await remove(app);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({ retained: ["finance rows", "invoice legal-name snapshot"] });
    expect(String(answer.headers["set-cookie"])).toContain("Max-Age=0");
    expect(answer.headers["clear-site-data"]).toBe(`"storage"`);
    const row = await system((trx) => trx.selectFrom("iam.users").select("status").where("user_id", "=", me.principal.userId).executeTakeFirstOrThrow());
    expect(row.status).toBe("anonymised");
    const audited = await system((trx) =>
      trx.selectFrom("platform.audit_log").select(["action_name", "actor_user_id"]).where("entity_id", "=", me.principal.userId)
        .where("action_name", "in", ["privacy_request_received", "user_anonymised"]).orderBy("audit_log_id").execute(),
    );
    expect(audited).toEqual([
      { action_name: "privacy_request_received", actor_user_id: me.principal.userId },
      { action_name: "user_anonymised", actor_user_id: me.principal.userId },
    ]);
    await app.server.close();
  });

  it("answers 409 per module when retention forbids it, and keeps the request on record", async () => {
    const me = await person();
    refusing.add(me.principal.userId);
    const app = await appFor(() => me.principal);
    const answer = await remove(app);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ status: 409, errors: { "test-finance": ["an open payout batch holds the record"] } });
    const row = await system((trx) => trx.selectFrom("iam.users").select("status").where("user_id", "=", me.principal.userId).executeTakeFirstOrThrow());
    expect(row.status).toBe("active");
    const audited = await system((trx) =>
      trx.selectFrom("platform.audit_log").select("action_name").where("entity_id", "=", me.principal.userId).where("action_name", "=", "privacy_request_received").execute(),
    );
    expect(audited).toHaveLength(1);
    refusing.delete(me.principal.userId);
    await app.server.close();
  });

  it("asks a privileged role for a fresh step-up first", async () => {
    const staff = await person("operations");
    const app = await appFor(
      () => staff.principal,
      async () => {
        throw problem("step_up_required", { status: 403, extensions: { action: "user_admin" } });
      },
    );
    const answer = await remove(app);
    expect(answer.statusCode).toBe(403);
    expect(answer.json()).toMatchObject({ code: "step_up_required", action: "user_admin" });
    const row = await system((trx) => trx.selectFrom("iam.users").select("status").where("user_id", "=", staff.principal.userId).executeTakeFirstOrThrow());
    expect(row.status).toBe("active");
    await app.server.close();
  });
});

describe("GET /me/export and DELETE /me/consents/:purpose", () => {
  async function appFor(caller: () => Principal) {
    const app = await createApp({
      config,
      csrf: { verify: async () => "valid" },
      guards: { access: createAccessGuard(async () => caller()), stepUp: () => async () => undefined },
    });
    app.register("/api/v1", privacyRoutes({ db, privacy }));
    await app.server.ready();
    return app;
  }
  const ask = (app: Awaited<ReturnType<typeof appFor>>, method: "GET" | "DELETE", url: string) =>
    app.server.inject({ method, url: `/api/v1${url}`, headers: { host: "calc.example.in", "x-csrf-token": "t" } });

  it("answers the caller's own export, never cached, and records the request", async () => {
    const [me, other] = [await person(), await person()];
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "data_processing", "1"));
    const app = await appFor(() => me.principal);
    const answer = await ask(app, "GET", "/me/export");
    expect(answer.statusCode).toBe(200);
    expect(answer.headers["cache-control"]).toBe("private, no-store");
    const body = answer.json<Record<string, unknown>>();
    expect(body.profile).toMatchObject({ user_id: me.principal.userId });
    expect(body.consents).toEqual([expect.objectContaining({ purpose: "data_processing" })]);
    for (const value of [other.principal.userId, other.fullName, other.mobileNumber]) expect(answer.body).not.toContain(value);
    const audited = await system((trx) =>
      trx.selectFrom("platform.audit_log").select("action_name").where("entity_id", "=", me.principal.userId)
        .where("action_name", "in", ["privacy_request_received", "user_data_exported"]).execute(),
    );
    expect(audited).toHaveLength(2);
    await app.server.close();
  });

  it("withdraws the caller's consent to one purpose and leaves the rest as it was", async () => {
    const me = await person();
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "data_processing", "1"));
    await asSelf(me.principal, (trx) => recordConsent(trx, me.principal.userId, "marketing", "1"));
    const app = await appFor(() => me.principal);
    expect((await ask(app, "DELETE", "/me/consents/marketing")).statusCode).toBe(204);
    // A second withdrawal changes nothing and is no error.
    expect((await ask(app, "DELETE", "/me/consents/marketing")).statusCode).toBe(204);
    expect((await ask(app, "DELETE", "/me/consents/Not%20A%20Purpose")).statusCode).toBe(404);
    const rows = await consentRows(me.principal.userId);
    expect(rows.map((row) => [row.purpose, row.withdrawn_at === null])).toEqual([["data_processing", true], ["marketing", false]]);
    await app.server.close();
  });
});
