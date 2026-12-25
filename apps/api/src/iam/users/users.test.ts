/**
 * IAM-01 users against the migrated dev database (specs/16 "## IAM-01" Tests). It runs in the dev
 * box as calc_app, like the AP-02 tests. Every test has its own random contacts; events are
 * captured instead of enqueued.
 *
 * - uniqueness without enumeration;
 * - disable revokes everything;
 * - the `authentication` actor cannot grant roles;
 * - RLS self-only.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAccessGuard } from "../../platform/authz/index.js";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import type { Config } from "../../platform/config/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Actor, Database, Db } from "../../platform/db/index.js";
import type { DomainEvent, Events } from "../../platform/events/index.js";
import { createApp } from "../../platform/http/index.js";
import { DuplicateContactError, InvalidContactError, UserNotFoundError, createUsers, userRoutes } from "./index.js";
import type { User } from "./index.js";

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
let admin: User;

const SYSTEM: Actor = { kind: "system" };
const AUTHENTICATION: Actor = { kind: "authentication" };
const as = <T>(actor: Actor, fn: (trx: Db) => Promise<T>): Promise<T> => db.withTransaction(actor, fn);
const system = <T>(fn: (trx: Db) => Promise<T>): Promise<T> => as(SYSTEM, fn);
const staff = (): Actor => ({ kind: "staff", userId: admin.userId });

/** A random Indian mobile number, bare 10 digits. */
const mobile = (): string => `9${String(randomInt(1e8, 1e9))}`;
const email = (): string => `iam01-${randomUUID()}@calc-v2.test`;

async function addUser(roles: RoleName[] = ["agent"], contact: { mobile?: string; email?: string } = { mobile: mobile(), email: email() }): Promise<User> {
  return system((trx) => users.createUser(trx, { fullName: `IAM-01 Test ${randomUUID().slice(0, 8)}`, status: "active", roles, ...contact }));
}

const principalOf = (user: User): Principal => ({ userId: user.userId, roles: user.roles, sessionId: randomUUID(), authLevel: 2 });

async function appFor(caller: () => Principal) {
  const app = await createApp({
    config,
    csrf: { verify: async () => "valid" },
    guards: { access: createAccessGuard(async () => caller()), stepUp: () => async () => undefined },
  });
  app.register("/api/v1", userRoutes({ db, users }));
  await app.server.ready();
  return app;
}
type App = Awaited<ReturnType<typeof appFor>>;

const ask = (app: App, method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) =>
  app.server.inject({
    method,
    url: `/api/v1${url}`,
    headers: { host: "calc.example.in", "x-csrf-token": "t", ...(payload === undefined ? {} : { "content-type": "application/json" }) },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });

async function rolesOf(userId: string): Promise<string[]> {
  const rows = await system((trx) => trx.selectFrom("iam.user_roles").select("role_name").where("user_id", "=", userId).orderBy("role_name").execute());
  return rows.map((row) => row.role_name);
}

async function usersWith(contact: { mobileNumber?: string; emailAddress?: string }): Promise<number> {
  const rows = await system((trx) => {
    let query = trx.selectFrom("iam.users").select("user_id");
    if (contact.mobileNumber !== undefined) query = query.where("mobile_number", "=", contact.mobileNumber);
    if (contact.emailAddress !== undefined) query = query.where(sql<string>`lower(email_address)`, "=", contact.emailAddress.toLowerCase());
    return query.execute();
  });
  return rows.length;
}

beforeAll(async () => {
  const role = (name: string) => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== name) url.searchParams.set("options", `-crole=${name}`);
    return url.toString();
  };
  config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "https://calc.example.in",
    DATABASE_URL: role("calc_app"), DATABASE_READONLY_URL: role("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  admin = await addUser(["super_admin"]);
});
afterAll(() => db.close());

describe("create and contacts (behaviours 1 and 2)", () => {
  it("stores the mobile in E.164 and the e-mail lower-cased, under an app-minted UUID v7", async () => {
    const digits = mobile();
    const address = email();
    const user = await system((trx) =>
      users.createUser(trx, { fullName: "  Asha Rao  ", mobile: `${digits.slice(0, 5)} ${digits.slice(5)}`, email: address.toUpperCase(), status: "invited", roles: ["agent"] }),
    );
    expect(user).toMatchObject({ fullName: "Asha Rao", mobileNumber: `+91${digits}`, emailAddress: address, status: "invited", roles: ["agent"] });
    expect(user.mobileVerifiedAt).toBeUndefined();
    expect(user.emailVerifiedAt).toBeUndefined();
    expect(user.userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(await system((trx) => users.findByContact(trx, { mobile: `+91 ${digits}` }))).toMatchObject({ userId: user.userId });
    expect(await system((trx) => users.findByContact(trx, { email: ` ${address.toUpperCase()} ` }))).toMatchObject({ userId: user.userId });
  });

  it("needs at least one contact, and a well-formed one", async () => {
    await expect(system((trx) => users.createUser(trx, { fullName: "No Contact", status: "active", roles: ["agent"] }))).rejects.toBeInstanceOf(InvalidContactError);
    await expect(system((trx) => users.createUser(trx, { fullName: "Bad Mobile", mobile: "5876543210", status: "active", roles: ["agent"] }))).rejects.toMatchObject({
      name: "InvalidContactError",
      field: "mobile",
    });
    await expect(system((trx) => users.createUser(trx, { fullName: "Bad Mail", email: "not-an-address", status: "active", roles: ["agent"] }))).rejects.toMatchObject({
      name: "InvalidContactError",
      field: "email",
    });
  });

  it("marks a contact verified once and activates an invited user", async () => {
    const user = await system((trx) => users.createUser(trx, { fullName: "Invited", mobile: mobile(), status: "invited", roles: ["agent"] }));
    await system((trx) => users.markContactVerified(trx, user.userId, "mobile"));
    const first = await system((trx) => users.getUser(trx, user.userId));
    expect(first).toMatchObject({ status: "active" });
    expect(first?.mobileVerifiedAt).toBeDefined();
    // No e-mail on record: nothing to verify.
    await system((trx) => users.markContactVerified(trx, user.userId, "email"));
    await system((trx) => users.markContactVerified(trx, user.userId, "mobile"));
    const second = await system((trx) => users.getUser(trx, user.userId));
    expect(second?.emailVerifiedAt).toBeUndefined();
    expect(second?.mobileVerifiedAt).toBe(first?.mobileVerifiedAt);
  });
});

describe("uniqueness without enumeration", () => {
  it("refuses a second user with the same mobile in another spelling, or the same e-mail in another case", async () => {
    const existing = await addUser();
    const digits = (existing.mobileNumber ?? "").slice(3);
    const sameMobile = system((trx) => users.createUser(trx, { fullName: "Dup Mobile", mobile: `0${digits}`, status: "active", roles: ["agent"] }));
    const sameEmail = system((trx) => users.createUser(trx, { fullName: "Dup Mail", email: (existing.emailAddress ?? "").toUpperCase(), status: "active", roles: ["agent"] }));
    const errors = await Promise.all([sameMobile.catch((error: unknown) => error), sameEmail.catch((error: unknown) => error)]);
    for (const error of errors) {
      expect(error).toBeInstanceOf(DuplicateContactError);
      // The error names neither the contact, nor which contact clashed, nor the user who holds it.
      expect(Object.keys(error as object).filter((key) => key !== "name")).toEqual([]);
      const message = (error as Error).message;
      for (const leaked of [existing.userId, existing.fullName, digits, existing.emailAddress ?? ""]) expect(message).not.toContain(leaked);
    }
    expect((errors[0] as Error).message).toBe((errors[1] as Error).message);
    expect(await usersWith({ mobileNumber: existing.mobileNumber ?? "" })).toBe(1);
    expect(await usersWith({ emailAddress: existing.emailAddress ?? "" })).toBe(1);
  });

  it("answers a self-registration on a taken contact the same way", async () => {
    const existing = await addUser();
    await expect(
      as(AUTHENTICATION, (trx) => users.createUser(trx, { fullName: "Dup Self", mobile: existing.mobileNumber ?? "", status: "active", roles: ["customer"] })),
    ).rejects.toBeInstanceOf(DuplicateContactError);
  });

  it("refuses an edit to a contact another user holds", async () => {
    const [holder, other] = [await addUser(), await addUser()];
    await expect(system((trx) => users.updateUser(trx, other.userId, { email: holder.emailAddress ?? "" }))).rejects.toBeInstanceOf(DuplicateContactError);
    expect(await system((trx) => users.getUser(trx, other.userId))).toMatchObject({ emailAddress: other.emailAddress });
  });

  it("answers the same problem on POST /users for a taken mobile and a taken e-mail, naming no user", async () => {
    const existing = await addUser();
    const app = await appFor(() => principalOf(admin));
    const byMobile = await ask(app, "POST", "/users", { full_name: "Dup Mobile", mobile: existing.mobileNumber, roles: ["agent"] });
    const byEmail = await ask(app, "POST", "/users", { full_name: "Dup Mail", email: existing.emailAddress, roles: ["agent"] });
    const strip = (body: Record<string, unknown>) => {
      const { request_id: _requestId, ...rest } = body;
      return rest;
    };
    expect(byMobile.statusCode).toBe(byEmail.statusCode);
    expect(byMobile.statusCode).toBeGreaterThanOrEqual(400);
    expect(strip(byMobile.json())).toEqual(strip(byEmail.json()));
    for (const answer of [byMobile, byEmail]) {
      for (const leaked of [existing.userId, existing.fullName, existing.mobileNumber ?? "", existing.emailAddress ?? ""]) expect(answer.body).not.toContain(leaked);
    }
    await app.server.close();
  });
});

/** A live cookie session with one live refresh token, and a live passkey, for the user. */
async function liveCredentials(userId: string) {
  return system(async (trx) => {
    const session = await sql<{ session_id: string }>`
      insert into iam.sessions (user_id, session_kind, token_hash, csrf_token_hash, device_id, idle_expires_at, absolute_expires_at,
                                authentication_methods, authentication_level)
      values (${userId}, 'cookie', ${randomBytes(16).toString("hex")}, ${randomBytes(16).toString("hex")}, ${randomUUID()},
              now() + interval '1 hour', now() + interval '1 day', array['otp']::text[], 1)
      returning session_id`.execute(trx);
    const sessionId = session.rows[0]?.session_id ?? "";
    const tokenId = randomUUID();
    await sql`
      insert into iam.refresh_tokens (refresh_token_id, token_family_id, session_id, token_hash, expires_at)
      values (${tokenId}, ${tokenId}, ${sessionId}, ${randomBytes(16).toString("hex")}, now() + interval '12 hours')`.execute(trx);
    const passkey = await sql<{ passkey_id: string }>`
      insert into iam.passkeys (user_id, credential_id, public_key, is_backup_eligible, is_backed_up, device_name)
      values (${userId}, ${randomBytes(32)}, ${randomBytes(65)}, false, false, 'Test key')
      returning passkey_id`.execute(trx);
    return { sessionId, tokenId, passkeyId: passkey.rows[0]?.passkey_id ?? "" };
  });
}

async function credentialState(ids: { sessionId: string; tokenId: string; passkeyId: string }) {
  return system(async (trx) => ({
    session: await trx.selectFrom("iam.sessions").select(["revoked_at", "revoked_reason"]).where("session_id", "=", ids.sessionId).executeTakeFirstOrThrow(),
    token: await trx.selectFrom("iam.refresh_tokens").select(["revoked_at", "revoked_reason"]).where("refresh_token_id", "=", ids.tokenId).executeTakeFirstOrThrow(),
    passkey: await trx.selectFrom("iam.passkeys").select(["revoked_at"]).where("passkey_id", "=", ids.passkeyId).executeTakeFirstOrThrow(),
  }));
}

describe("disable revokes everything (behaviour 5)", () => {
  it("disables the user, revokes sessions, refresh tokens and passkeys, publishes UserDisabled and audits the reason", async () => {
    const [user, bystander] = [await addUser(), await addUser()];
    const [mine, theirs] = [await liveCredentials(user.userId), await liveCredentials(bystander.userId)];
    published.length = 0;

    await as(staff(), (trx) => users.disableUser(trx, user.userId, "left the company"));

    expect(await system((trx) => users.getUser(trx, user.userId))).toMatchObject({ status: "disabled" });
    const state = await credentialState(mine);
    expect(state.session.revoked_at).not.toBeNull();
    expect(state.session.revoked_reason).toBe("user_disabled");
    expect(state.token.revoked_at).not.toBeNull();
    expect(state.token.revoked_reason).toBe("user_disabled");
    expect(state.passkey.revoked_at).not.toBeNull();
    expect(published).toEqual([{ name: "UserDisabled", userId: user.userId }]);
    const audited = await system((trx) =>
      trx.selectFrom("platform.audit_log").select(["action_name", sql<string>`metadata::text`.as("meta")])
        .where("entity_type", "=", "user").where("entity_id", "=", user.userId).where("action_name", "=", "user_disabled").execute(),
    );
    expect(audited).toHaveLength(1);
    expect(audited[0]?.meta).toContain("left the company");

    // Another user's credentials are untouched.
    const other = await credentialState(theirs);
    expect([other.session.revoked_at, other.token.revoked_at, other.passkey.revoked_at]).toEqual([null, null, null]);
  });

  it("is idempotent for a disabled user and refuses an unknown or anonymised one", async () => {
    const user = await addUser();
    await as(staff(), (trx) => users.disableUser(trx, user.userId, "first"));
    published.length = 0;
    await as(staff(), (trx) => users.disableUser(trx, user.userId, "again"));
    expect(published).toEqual([]);
    await expect(as(staff(), (trx) => users.disableUser(trx, randomUUID(), "nobody"))).rejects.toBeInstanceOf(UserNotFoundError);
    const gone = await addUser();
    await system((trx) => trx.updateTable("iam.users").set({ status: "anonymised" }).where("user_id", "=", gone.userId).execute());
    await expect(as(staff(), (trx) => users.disableUser(trx, gone.userId, "late"))).rejects.toBeInstanceOf(UserNotFoundError);
    expect(published).toEqual([]);
  });

  it("disables through POST /users/{id}/disable", async () => {
    const user = await addUser();
    const app = await appFor(() => principalOf(admin));
    const answer = await ask(app, "POST", `/users/${user.userId}/disable`, { reason: "fraud review" });
    expect(answer.statusCode).toBeLessThan(300);
    expect(await system((trx) => users.getUser(trx, user.userId))).toMatchObject({ status: "disabled" });
    await app.server.close();
  });
});

describe("the authentication actor cannot grant roles (behaviour 4)", () => {
  it("may register a customer, invited or active", async () => {
    for (const status of ["invited", "active"] as const) {
      const user = await as(AUTHENTICATION, (trx) => users.createUser(trx, { fullName: "Self Registered", mobile: mobile(), status, roles: ["customer"] }));
      expect(user).toMatchObject({ status, roles: ["customer"] });
    }
  });

  it.each([["agent"], ["partner"], ["operations"], ["super_admin"]] as const)("may not register a user with role %s, and leaves no row behind", async (role) => {
    const digits = mobile();
    await expect(
      as(AUTHENTICATION, (trx) => users.createUser(trx, { fullName: "Self Promoted", mobile: digits, status: "active", roles: ["customer", role] })),
    ).rejects.toThrow();
    expect(await usersWith({ mobileNumber: `+91${digits}` })).toBe(0);
  });

  it("may not add or remove a role of an existing user", async () => {
    const customer = await addUser(["customer"]);
    await expect(as(AUTHENTICATION, (trx) => users.setRoles(trx, customer.userId, ["customer", "super_admin"]))).rejects.toThrow();
    expect(await rolesOf(customer.userId)).toEqual(["customer"]);

    const agent = await addUser(["agent"]);
    await expect(as(AUTHENTICATION, (trx) => users.setRoles(trx, agent.userId, ["customer"]))).rejects.toThrow();
    expect(await rolesOf(agent.userId)).toEqual(["agent"]);
  });

  it("leaves role changes to super_admin, audited with before and after", async () => {
    const user = await addUser(["agent"]);
    published.length = 0;
    const changed = await as(staff(), (trx) => users.setRoles(trx, user.userId, ["partner", "agent"]));
    expect(changed.roles).toEqual(["agent", "partner"]);
    const audited = await system((trx) =>
      trx.selectFrom("platform.audit_log").select(sql<string>`field_changes::text`.as("changes"))
        .where("entity_type", "=", "user").where("entity_id", "=", user.userId).where("action_name", "=", "user_roles_changed").execute(),
    );
    expect(audited).toHaveLength(1);
    expect(JSON.parse(audited[0]?.changes ?? "{}")).toMatchObject({ roles: { old: ["agent"], new: ["agent", "partner"] } });
    // WS-04 ends the grants of someone who lost their last staff role (OQ-88); setting the same roles again tells no one.
    expect(published).toEqual([{ name: "UserRolesChanged", userId: user.userId }]);
    await as(staff(), (trx) => users.setRoles(trx, user.userId, ["agent", "partner"]));
    expect(published).toHaveLength(1);
  });

  it.each([
    ["POST", "/roles", { roles: ["super_admin"] }],
    ["PATCH", "/roles", { roles: ["super_admin"] }],
    ["POST", "/disable", { reason: "no" }],
  ] as const)("refuses %s /users/{id}%s to a non-admin caller", async (method, suffix, payload) => {
    const [caller, target] = [await addUser(["agent"]), await addUser(["agent"])];
    const app = await appFor(() => principalOf(caller));
    const answer = await ask(app, method, `/users/${target.userId}${suffix}`, payload);
    expect(answer.statusCode).toBe(403);
    expect(await rolesOf(target.userId)).toEqual(["agent"]);
    expect(await system((trx) => users.getUser(trx, target.userId))).toMatchObject({ status: "active" });
    await app.server.close();
  });
});

describe("RLS self-only", () => {
  it("lets a partner or agent actor see and edit only their own row and roles", async () => {
    const [me, other] = [await addUser(["agent"]), await addUser(["agent"])];
    const self: Actor = { kind: "agent", userId: me.userId };

    expect(await as(self, (trx) => users.getUser(trx, me.userId))).toMatchObject({ userId: me.userId, roles: ["agent"] });
    expect(await as(self, (trx) => users.getUser(trx, other.userId))).toBeNull();
    expect(await as(self, (trx) => users.findByContact(trx, { mobile: other.mobileNumber ?? "" }))).toBeNull();
    expect(await as(self, (trx) => users.findByContact(trx, { email: other.emailAddress ?? "" }))).toBeNull();
    const listed = await as(self, (trx) => users.listUsers(trx, { limit: 100 }));
    expect(listed.map((user) => user.userId)).toEqual([me.userId]);
    const otherRoles = await as(self, (trx) => trx.selectFrom("iam.user_roles").select("role_name").where("user_id", "=", other.userId).execute());
    expect(otherRoles).toEqual([]);

    await expect(as(self, (trx) => users.updateUser(trx, other.userId, { fullName: "Hijacked" }))).rejects.toBeInstanceOf(UserNotFoundError);
    expect(await system((trx) => users.getUser(trx, other.userId))).toMatchObject({ fullName: other.fullName });
    expect(await as(self, (trx) => users.updateUser(trx, me.userId, { fullName: "Renamed Me" }))).toMatchObject({ fullName: "Renamed Me" });
  });

  it("answers GET /me with the caller's own profile and roles only", async () => {
    const [me, other] = [await addUser(["customer"]), await addUser(["customer"])];
    const app = await appFor(() => principalOf(me));
    const answer = await ask(app, "GET", "/me");
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ user_id: me.userId, full_name: me.fullName, roles: ["customer"], status: "active" });
    for (const leaked of [other.userId, other.fullName, other.mobileNumber ?? ""]) expect(answer.body).not.toContain(leaked);
    await app.server.close();
  });
});
