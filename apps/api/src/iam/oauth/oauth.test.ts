/**
 * IAM-07 against the migrated dev database (specs/16 "## IAM-07" tests), with a provider in memory that signs what the test
 * tells it to. Every user and account is new.
 */
import { createHash, generateKeyPairSync, randomBytes, randomInt, randomUUID, sign } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import { createAccessGuard } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import type { Config } from "../../platform/config/index.js";
import { createApp } from "../../platform/http/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database } from "../../platform/db/index.js";
import { createMethodPolicies } from "../method-policies/index.js";
import { createSessions } from "../sessions/index.js";
import { createThrottles } from "../throttles/index.js";
import { createUsers } from "../users/index.js";
import type { CreateUserInput } from "../users/index.js";
import { createOAuth, createProviderClient, google, microsoft, oauthRoutes } from "./index.js";
import type { FetchLike, IdClaims, OAuth, OAuthRules } from "./index.js";

const TENANT = "11111111-2222-4333-8444-555555555555";
const users = createUsers();
const [mine, other] = [generateKeyPairSync("rsa", { modulusLength: 2048 }), generateKeyPairSync("rsa", { modulusLength: 2048 })];
let db: Database;
let config: Config;
let oauth: OAuth;
let claims: Partial<IdClaims>;
let signer = mine.privateKey;
let head: object;
let rules: OAuthRules | undefined;
let challenge = "";
let down = false;

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const fetcher: FetchLike = (url, init) => {
  const answer = (value: unknown, status = 200) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(value) });
  if (down) return Promise.reject(new Error("no route"));
  if (url.endsWith("/openid-configuration")) return answer({ authorization_endpoint: "https://provider.test/authorize", token_endpoint: "https://provider.test/token", jwks_uri: "https://provider.test/keys" });
  if (url.endsWith("/keys")) return answer({ keys: [{ ...mine.publicKey.export({ format: "jwk" }), kid: "k1" }] });
  const verifier = new URLSearchParams(init?.body).get("code_verifier") ?? "";
  if (createHash("sha256").update(verifier).digest("base64url") !== challenge) return answer({ error: "invalid_grant" }, 400);
  const text = `${encode(head)}.${encode(claims)}`;
  return answer({ id_token: `${text}.${sign("sha256", Buffer.from(text), signer).toString("base64url")}` });
};

const system = <T>(fn: Parameters<Database["withTransaction"]>[1]) => db.withTransaction({ kind: "system" }, fn) as Promise<T>;
const address = () => `${randomUUID()}@gmail.com`;
const ip = () => `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(256))}`;
const mobile = () => `9${String(randomInt(1e8, 1e9))}`;
const codeOf = (work: Promise<unknown>) => work.then(() => "ok", (error: { code?: string }) => error.code ?? String(error));
const issuerOf = (provider: string) => (provider === "google" ? "https://accounts.google.com" : `https://login.microsoftonline.com/${TENANT}/v2.0`);

async function person(input: Partial<CreateUserInput> & { email: string }, verified = true): Promise<string> {
  return system<string>(async (trx) => {
    const { userId } = await users.createUser(trx, { fullName: "Test person", status: "active", roles: ["agent"], mobile: mobile(), ...input });
    if (verified) await trx.updateTable("iam.users").set({ email_verified_at: sql<string>`now()` }).where("user_id", "=", userId).execute();
    return userId;
  });
}
const principal = (userId: string, roles: RoleName[] = ["agent"]): Principal => ({ userId, roles, sessionId: randomUUID(), authLevel: 1 });

/** Answers a started sign-in or link as the provider would, after `change` has had its way with the claims. */
async function answer(url: string, change: Partial<IdClaims> = {}, { provider = "google", binding = "browser", session = null, state, code = "code" }: { provider?: string; binding?: string | undefined; session?: Principal | null; state?: string; code?: string | undefined } = {}) {
  const asked = new URL(url).searchParams;
  challenge = asked.get("code_challenge") ?? "";
  const now = Math.floor(Date.now() / 1000);
  claims = { iss: issuerOf(provider), aud: "client", sub: randomUUID(), iat: now, exp: now + 300, nonce: asked.get("nonce") ?? "", email_verified: true, ...change };
  return oauth.callback(provider, { code, state: state ?? asked.get("state") ?? "" }, binding, session, { ipAddress: ip() });
}
const signIn = async (change: Partial<IdClaims>, options: Parameters<typeof answer>[2] = {}) => answer(await oauth.start(options.provider ?? "google", "browser", ip()), change, options);
const succeeded = (outcome: object) => "issued" in outcome;

beforeAll(() => {
  const keyFile = join(mkdtempSync(join(tmpdir(), "calc-oauth-")), "keys.json");
  writeFileSync(keyFile, JSON.stringify({ 1: randomBytes(32).toString("base64") }));
  const role = (name: string) => {
    const url = new URL(process.env.DATABASE_URL ?? "");
    if (decodeURIComponent(url.username) !== name) url.searchParams.set("options", `-crole=${name}`);
    return url.toString();
  };
  config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "https://calc.example.in", DATABASE_URL: role("calc_app"), DATABASE_READONLY_URL: role("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: keyFile, KEY_ACTIVE_VERSION: "1", STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  const crypto = createCrypto(config);
  const policies = createMethodPolicies(db);
  const client = { clientId: "client", clientSecret: "secret" };
  oauth = createOAuth({
    db, crypto, users, policies, sessions: createSessions({ crypto, policies }), throttles: createThrottles(crypto), notify: { notify: async () => undefined }, log: { warn: () => undefined },
    providers: new Map([["google", { adapter: google, client: createProviderClient(google, client, "https://calc.example.in/cb", fetcher) }], ["microsoft", { adapter: microsoft, client: createProviderClient(microsoft, client, "https://calc.example.in/cb", fetcher) }]]),
    rules: async () => rules, countPasskeys: async () => 0, requireFreshStepUp: async () => undefined,
  });
});
beforeEach(() => {
  signer = mine.privateKey;
  head = { alg: "RS256", kid: "k1" };
  rules = { staffDomains: ["broker.in"], tenant: TENANT };
  down = false;
});
afterAll(() => db.close());

describe("signing in", () => {
  it("links a vouched address to the one user who verified it, and knows the account afterwards whatever its address", async () => {
    const [email, sub] = [address(), randomUUID()];
    const userId = await person({ email });
    const first = await signIn({ email: email.toUpperCase(), sub });
    expect(first).toMatchObject({ intent: "login", issued: { userId, authLevel: 1 } });
    expect(await signIn({ email: address(), email_verified: false, sub })).toMatchObject({ issued: { userId } });
    expect(succeeded(await signIn({ email, sub: randomUUID() }))).toBe(false);
  });

  it("activates an invited user, and creates nobody", async () => {
    const [email, unknown] = [address(), address()];
    const userId = await person({ email, status: "invited" }, false);
    expect(await signIn({ email })).toMatchObject({ issued: { userId } });
    expect((await system<{ status: string } | null>((trx) => users.getUser(trx, userId)))?.status).toBe("active");
    expect(await signIn({ email: unknown })).toEqual({ intent: "login", refused: true });
    expect(await system((trx) => users.findByContact(trx, { email: unknown }))).toBeNull();
  });

  it("does not match an address the provider or the user has not verified, nor a disabled user", async () => {
    const old = `${randomUUID()}@agency.in`;
    await person({ email: old });
    expect(succeeded(await signIn({ email: old }))).toBe(false);
    expect(succeeded(await signIn({ email: old, hd: "agency.in" }))).toBe(true);
    const [email, unproven, disabled] = [address(), address(), address()];
    await person({ email });
    await person({ email: unproven }, false);
    const gone = await person({ email: disabled });
    await system((trx) => users.disableUser(trx, gone, "test"));
    expect(succeeded(await signIn({ email, email_verified: false }))).toBe(false);
    expect(succeeded(await signIn({ email: unproven }))).toBe(false);
    expect(succeeded(await signIn({ email: disabled }))).toBe(false);
  });

  it("lets staff in from the company's domains only, by the claim and not the address", async () => {
    const email = `${randomUUID()}@broker.in`;
    await person({ email, roles: ["operations"] });
    expect(succeeded(await signIn({ email }))).toBe(false);
    expect(succeeded(await signIn({ email, hd: "elsewhere.in" }))).toBe(false);
    expect(await signIn({ email, hd: "Broker.in" })).toMatchObject({ issued: { authLevel: 1 } });
  });

  it("trusts an Entra address only from the named tenant with a verified domain", async () => {
    const email = address();
    await person({ email });
    const entra = (change: Partial<IdClaims>) => signIn({ email, tid: TENANT, ...change }, { provider: "microsoft" });
    expect(succeeded(await entra({}))).toBe(false);
    const elsewhere = "99999999-2222-4333-8444-555555555555";
    expect(succeeded(await entra({ tid: elsewhere, iss: `https://login.microsoftonline.com/${elsewhere}/v2.0`, xms_edov: true }))).toBe(false);
    rules = { staffDomains: [] };
    expect(succeeded(await entra({ xms_edov: true }))).toBe(false);
    rules = { staffDomains: [], tenant: TENANT };
    expect(succeeded(await entra({ xms_edov: true }))).toBe(true);
  });

  it("refuses a token that is not the provider's, not for this site, not of this sign-in or not of now", async () => {
    const email = address();
    await person({ email });
    const past = Math.floor(Date.now() / 1000) - 3600;
    const wrong: Partial<IdClaims>[] = [{ iss: "https://evil.test" }, { aud: "another" }, { aud: ["client", "another"] }, { azp: "another" }, { nonce: "another" }, { exp: past }, { iat: past + 7200 }, { sub: "" }];
    for (const change of wrong) expect([change, succeeded(await signIn({ email, ...change }))]).toEqual([change, false]);
    signer = other.privateKey;
    expect(succeeded(await signIn({ email }))).toBe(false);
    signer = mine.privateKey;
    for (const bad of [{ alg: "none", kid: "k1" }, { alg: "HS256", kid: "k1" }, { alg: "RS256", kid: "k2" }, { alg: "RS256" }]) {
      head = bad;
      expect([bad, succeeded(await signIn({ email }))]).toEqual([bad, false]);
    }
    head = { alg: "RS256", kid: "k1" };
    expect(succeeded(await signIn({ email }))).toBe(true);
  });

  it("takes an answer once, from the browser that asked, with the proof of the asker", async () => {
    const email = address();
    await person({ email });
    const url = await oauth.start("google", "browser", ip());
    expect(succeeded(await answer(url, { email }, { binding: "elsewhere" }))).toBe(false);
    expect(succeeded(await answer(url, { email }))).toBe(false);
    const again = await oauth.start("google", "browser", ip());
    expect(succeeded(await answer(again, { email }))).toBe(true);
    expect(succeeded(await answer(again, { email }))).toBe(false);
    expect(succeeded(await signIn({ email }, { binding: undefined }))).toBe(false);
    expect(succeeded(await signIn({ email }, { state: "made-up" }))).toBe(false);
    expect(succeeded(await signIn({ email }, { code: undefined }))).toBe(false);
    const swapped = await oauth.start("google", "browser", ip());
    expect(succeeded(await answer(swapped, { email }, { provider: "microsoft" }))).toBe(false);
    const replaced = new URL(await oauth.start("google", "browser", ip()));
    replaced.searchParams.set("code_challenge", createHash("sha256").update("x").digest("base64url"));
    expect(succeeded(await answer(replaced.href, { email }))).toBe(false);
  });

  it("is not there while switched off, says so when the provider is away, and is limited per address", async () => {
    rules = undefined;
    expect(await oauth.available()).toEqual([]);
    expect([await codeOf(oauth.start("google", "b", ip())), await codeOf(oauth.start("other", "b", ip()))]).toEqual(["not_found", "not_found"]);
    rules = { staffDomains: [] };
    expect(await oauth.available()).toEqual(["google", "microsoft"]);
    const from = ip();
    for (let count = 0; count < 30; count += 1) await oauth.start("google", "b", from);
    expect(await codeOf(oauth.start("google", "b", from))).toBe("too_many_attempts");
    const outcomes = await Promise.all(Array.from({ length: 61 }, () => codeOf(oauth.callback("google", { code: "c", state: "x" }, "browser", null, { ipAddress: from }))));
    expect(outcomes.filter((code) => code !== "ok")).toEqual(["too_many_attempts"]);
    const url = await oauth.start("google", "browser", ip());
    down = true;
    expect(succeeded(await answer(url, {}))).toBe(false);
  });
});

describe("the routes", () => {
  it("send the browser out and back, whatever else the provider adds to the answer", async () => {
    const app = await createApp({ config, csrf: { verify: async () => "valid" }, guards: { access: createAccessGuard(async () => null), stepUp: () => async () => undefined } });
    app.register("/api/v1", oauthRoutes(oauth, createCrypto(config)));
    await app.server.ready();
    const get = (url: string, cookie = "") => app.server.inject({ method: "GET", url: `/api/v1/auth/oauth/${url}`, headers: { host: "calc.example.in", cookie }, remoteAddress: ip() });
    const email = address();
    await person({ email });
    const out = await get("google/start?intent=login");
    expect(out.statusCode).toBe(302);
    const cookie = String(out.headers["set-cookie"]).split(";")[0] ?? "";
    const asked = new URL(String(out.headers.location)).searchParams;
    expect([asked.get("scope"), asked.get("code_challenge_method")]).toEqual(["openid email", "S256"]);
    challenge = asked.get("code_challenge") ?? "";
    const now = Math.floor(Date.now() / 1000);
    claims = { iss: issuerOf("google"), aud: "client", sub: randomUUID(), iat: now, exp: now + 300, nonce: asked.get("nonce") ?? "", email, email_verified: true };
    const back = `google/callback?state=${asked.get("state") ?? ""}&code=c&scope=openid+email&authuser=0&prompt=consent`;
    const done = await get(back, cookie);
    expect([done.statusCode, done.headers.location]).toEqual([302, "/sign-in?oauth=done"]);
    expect(String(done.headers["set-cookie"])).toContain("__Host-");
    const twice = await get(back, cookie);
    expect([twice.headers.location, twice.headers["set-cookie"]]).toEqual(["/sign-in?oauth=failed", undefined]);
    expect((await get("google/callback?state=x&error=access_denied")).headers.location).toBe("/sign-in?oauth=failed");
    expect((await get("unknown/start")).statusCode).toBe(404);
    await app.server.close();
  });
});

describe("linking", () => {
  const link = async (who: Principal, change: Partial<IdClaims>, session: Principal | null = who) => answer(await oauth.startLink(who, "google", "browser", ip()), change, { session });

  it("adds an account whatever its address to the session that asked, then signs in with it", async () => {
    const [who, sub] = [principal(await person({ email: address() })), randomUUID()];
    expect(await link(who, { sub, email: address(), email_verified: false })).toEqual({ intent: "link" });
    expect(await signIn({ sub, email: address(), email_verified: false })).toMatchObject({ issued: { userId: who.userId } });
    expect(await system((trx) => oauth.linkedOf(trx, who.userId))).toHaveLength(1);
    expect(await link(who, { sub: randomUUID(), email: address() })).toEqual({ intent: "link", refused: true });
  });

  it("refuses an account of somebody else, another or no session, and a staff account from outside", async () => {
    const [one, two, staff] = [principal(await person({ email: address() })), principal(await person({ email: address() })), principal(await person({ email: address(), roles: ["operations"] }), ["operations"])];
    const sub = randomUUID();
    await link(one, { sub, email: address() });
    expect(await link(two, { sub, email: address() })).toEqual({ intent: "link", refused: true });
    expect(await link(two, { email: address() }, one)).toEqual({ intent: "link", refused: true });
    expect(await link(two, { email: address() }, null)).toEqual({ intent: "link", refused: true });
    expect(await link(staff, { email: address() })).toEqual({ intent: "link", refused: true });
    expect(await link(staff, { email: address(), hd: "broker.in" })).toEqual({ intent: "link" });
  });

  it("ends a link, unless it is the only way in", async () => {
    const email = address();
    const who = principal(await person({ email }));
    const sub = randomUUID();
    await link(who, { sub, email: address() });
    await oauth.unlink(who, "google");
    expect(succeeded(await signIn({ sub, email: address() }))).toBe(false);
    expect(await codeOf(oauth.unlink(who, "google"))).toBe("not_found");
    await link(who, { sub, email: address() });
    await system((trx) => sql`update iam.users set mobile_number = null, mobile_verified_at = null, email_verified_at = null where user_id = ${who.userId}`.execute(trx));
    expect(await codeOf(oauth.unlink(who, "google"))).toBe("last_factor");
  });
});
