/**
 * IAM-06 passkeys against the migrated dev database (specs/16 "## IAM-06" tests), with an authenticator in software that signs
 * what a real one signs. Every user is new and every test comes from an address of its own.
 */
import { createHash, generateKeyPairSync, randomBytes, randomInt, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import { loadConfig } from "../../platform/config/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database } from "../../platform/db/index.js";
import { createMethodPolicies } from "../method-policies/index.js";
import { createSessions } from "../sessions/index.js";
import type { Sessions } from "../sessions/index.js";
import { createThrottles } from "../throttles/index.js";
import { createUsers } from "../users/index.js";
import { createSecondFactors, totpCode, totpCounter } from "../totp-recovery/index.js";
import { countPasskeys, createPasskeys } from "./index.js";
import type { Passkeys } from "./index.js";
import { readCbor } from "./webauthn.js";

const ORIGIN = "https://calc.example.in";
const notified: string[] = [];
const users = createUsers();
let db: Database;
let passkeys: Passkeys;
let sessions: Sessions;
let totp = false;
let realTotp = false;
let crypto: Crypto;
let stepUpFresh = true;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest();
const head = (major: number, size: number) => (size < 24 ? Buffer.from([(major << 5) | size]) : size < 256 ? Buffer.from([(major << 5) | 24, size]) : Buffer.from([(major << 5) | 25, size >> 8, size & 255]));
const cbor = (value: number | string | Buffer | Map<unknown, unknown>): Buffer => {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") return Buffer.concat([head(3, value.length), Buffer.from(value)]);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  return Buffer.concat([head(5, value.size), ...[...value].flatMap(([key, item]) => [cbor(key as string), cbor(item as string)])]);
};

type Kind = "ES256" | "EdDSA" | "RS256";
class Device {
  readonly id = randomBytes(32);
  counter = 0;
  private readonly key: KeyObject;
  private readonly cose: Buffer;
  constructor(private readonly kind: Kind = "ES256") {
    const pair = kind === "ES256" ? generateKeyPairSync("ec", { namedCurve: "P-256" }) : kind === "EdDSA" ? generateKeyPairSync("ed25519") : generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.key = pair.privateKey;
    const jwk = pair.publicKey.export({ format: "jwk" });
    const part = (text: string | undefined) => Buffer.from(text ?? "", "base64url");
    this.cose = cbor(new Map<number, number | Buffer>(kind === "ES256" ? [[1, 2], [3, -7], [-1, 1], [-2, part(jwk.x)], [-3, part(jwk.y)]] : kind === "EdDSA" ? [[1, 1], [3, -8], [-1, 6], [-2, part(jwk.x)]] : [[1, 3], [3, -257], [-1, part(jwk.n)], [-2, part(jwk.e)]]));
  }
  private data(flags: number, rpId: string, extra: Buffer = Buffer.alloc(0)): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    return Buffer.concat([sha(rpId), Buffer.from([flags]), counter, extra]);
  }
  private client(type: string, challenge: string, change: object): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin: ORIGIN, crossOrigin: false, ...change }));
  }
  create(challenge: string, { flags = 0x5d, rpId = "calc.example.in", client = {} } = {}) {
    const credential = Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, this.cose]);
    return { response: { clientDataJSON: this.client("webauthn.create", challenge, client).toString("base64url"), transports: ["internal", "made-up"],
      attestationObject: cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", this.data(flags, rpId, credential)]])).toString("base64url") } };
  }
  get(challenge: string, { flags = 0x1d, rpId = "calc.example.in", client = {}, step = 1, userHandle }: { flags?: number; rpId?: string; client?: object; step?: number; userHandle?: string } = {}) {
    this.counter += step;
    const [data, clientData] = [this.data(flags, rpId), this.client("webauthn.get", challenge, client)];
    const signature = sign(this.kind === "EdDSA" ? null : "sha256", Buffer.concat([data, sha(clientData)]), this.key);
    return { id: this.id.toString("base64url"), response: { clientDataJSON: clientData.toString("base64url"), authenticatorData: data.toString("base64url"), signature: signature.toString("base64url"), userHandle } };
  }
}

const system = <T>(fn: Parameters<Database["withTransaction"]>[1]) => db.withTransaction({ kind: "system" }, fn) as Promise<T>;
const address = () => `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(256))}`;
const codeOf = (work: Promise<unknown>) => work.then(() => "ok", (error: { code?: string }) => error.code ?? String(error));

async function person(role: RoleName = "operations"): Promise<Principal> {
  const { userId } = await system<{ userId: string }>((trx) => users.createUser(trx, { fullName: "Test person", status: "active", roles: [role], mobile: `9${String(randomInt(1e8, 1e9))}` }));
  const { sessionId } = await db.withTransaction({ kind: "authentication" }, (trx) => sessions.issueSession(trx, userId, "cookie", ["otp"], {}));
  return { userId, roles: [role], sessionId, authLevel: 1, multiFactorRequired: role === "operations" };
}
async function register(who: Principal, device = new Device()) {
  const { challenge } = await passkeys.addOptions(who, "browser", address());
  const made = await passkeys.add(who, device.create(challenge), "Test device", "browser");
  return { device, ...made };
}
async function signIn(device: Device, change: Parameters<Device["get"]>[1] = {}, binding: string | undefined = "browser", ip = address()) {
  const { challenge } = await passkeys.useOptions("browser", ip);
  return passkeys.signIn(device.get(challenge, change), "cookie", { ipAddress: ip }, binding);
}

beforeAll(() => {
  const keyFile = join(mkdtempSync(join(tmpdir(), "calc-passkeys-")), "keys.json");
  writeFileSync(keyFile, JSON.stringify({ 1: randomBytes(32).toString("base64") }));
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: ORIGIN,
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: keyFile, KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  crypto = createCrypto(config);
  const policies = createMethodPolicies(db);
  sessions = createSessions({ crypto, policies });
  passkeys = createPasskeys({ db, crypto, users, sessions, policies, throttles: createThrottles(crypto), publicOrigin: ORIGIN, siteName: async () => "Test", hasTotp: async (trx, userId) => (realTotp ? (await trx.selectFrom("iam.totp").select("user_id").where("user_id", "=", userId).executeTakeFirst()) !== undefined : totp),
    notify: { notify: async (_trx, message) => void notified.push(message.userId) },
    requireFreshStepUp: async () => {
      if (!stepUpFresh) throw Object.assign(new Error("stale"), { code: "step_up_required" });
    } });
});
afterAll(() => db.close());

describe("registering", () => {
  it.each<Kind>(["ES256", "EdDSA", "RS256"])("adds a first %s passkey, raises the session and signs in with it at level 2", async (kind) => {
    const who = await person();
    const { device, passkey, issued } = await register(who, new Device(kind));
    expect(passkey).toMatchObject({ device_name: "Test device", last_used_at: null });
    expect(issued?.authLevel).toBe(2);
    expect(notified).toContain(who.userId);
    const { issued: session, user } = await signIn(device);
    expect([session.authLevel, user.userId]).toEqual([2, who.userId]);
  });

  it("asks for an existing factor before another is added", async () => {
    const who = await person();
    await register(who);
    expect(await codeOf(passkeys.addOptions(who, "browser", address()))).toBe("second_factor_required");
    const raised: Principal = { ...who, authLevel: 2 };
    stepUpFresh = false;
    expect(await codeOf(passkeys.addOptions(raised, "browser", address()))).toBe("step_up_required");
    stepUpFresh = true;
    const { excludeCredentials } = await passkeys.addOptions(raised, "browser", address());
    expect(excludeCredentials).toHaveLength(1);
    expect((await register(raised)).issued).toBeUndefined();
    expect(await passkeys.list(raised)).toHaveLength(2);
  });

  it("refuses a challenge of another browser or person, a used one, another site and an unverified user", async () => {
    const [who, other] = [await person("agent"), await person("agent")];
    const device = new Device();
    const fresh = async (principal = who) => (await passkeys.addOptions(principal, "browser", address())).challenge;
    const tries: [string, () => Promise<unknown>][] = [
      ["other browser", async () => passkeys.add(who, device.create(await fresh()), "x", "elsewhere")], ["no cookie", async () => passkeys.add(who, device.create(await fresh()), "x", undefined)], ["other person", async () => passkeys.add(who, device.create(await fresh(other)), "x", "browser")],
      ["other origin", async () => passkeys.add(who, device.create(await fresh(), { client: { origin: "https://calc.example.in.evil.test" } }), "x", "browser")], ["framed", async () => passkeys.add(who, device.create(await fresh(), { client: { crossOrigin: true } }), "x", "browser")],
      ["other site", async () => passkeys.add(who, device.create(await fresh(), { rpId: "evil.test" }), "x", "browser")], ["not verified", async () => passkeys.add(who, device.create(await fresh(), { flags: 0x59 }), "x", "browser")],
      ["made up", async () => passkeys.add(who, device.create(randomBytes(32).toString("base64url")), "x", "browser")], ["login answer", async () => passkeys.add(who, device.create(await fresh(), { client: { type: "webauthn.get" } }), "x", "browser")],
    ];
    for (const [name, work] of tries) expect([name, await codeOf(work())]).toEqual([name, "validation_failed"]);
    const challenge = await fresh();
    await passkeys.add(who, device.create(challenge), "x", "browser");
    expect(await codeOf(passkeys.add({ ...who, authLevel: 2 }, new Device().create(challenge), "x", "browser"))).toBe("validation_failed");
    expect(await codeOf(passkeys.add(other, device.create(await fresh(other)), "x", "browser"))).toBe("conflict");
  });
});

describe("together with the authenticator app", () => {
  const factors = () => createSecondFactors({ db, crypto, users, sessions, throttles: createThrottles(crypto), countPasskeys, notify: { notify: async () => undefined }, issuer: async () => "Test", requireFreshStepUp: async () => undefined });
  const secretOf = (uri: string) => new URL(uri).searchParams.get("secret") ?? "";

  it("a session with one factor cannot confirm an app it began to add before the owner added a passkey", async () => {
    const who = await person("agent");
    const { otpauthUri } = await factors().enrolTotp(who);
    const held = await system<{ secret_encrypted: Buffer }>((trx) => trx.selectFrom("iam.totp_enrolments").select("secret_encrypted").where("user_id", "=", who.userId).executeTakeFirstOrThrow());
    await register(who);
    const code = totpCode(secretOf(otpauthUri), totpCounter());
    expect(await codeOf(factors().verifyTotp(who, code))).toBe("invalid_credentials");
    await system((trx) => trx.insertInto("iam.totp_enrolments").values({ user_id: who.userId, secret_encrypted: held.secret_encrypted }).execute());
    expect(await codeOf(factors().verifyTotp(who, code))).toBe("invalid_credentials");
    expect((await factors().factorsOf(who.userId)).totp).toBe(false);
  });

  it("keeps one of two factors when both are removed at the same moment", async () => {
    for (let round = 0; round < 5; round += 1) {
      const who = await person();
      const { passkey } = await register(who);
      const raised: Principal = { ...who, authLevel: 2 };
      await system((trx) => sql`insert into iam.totp (user_id, secret_encrypted, confirmed_at) values (${who.userId}, '\\x00', now())`.execute(trx));
      realTotp = true;
      const answers = await Promise.all([codeOf(factors().removeTotp(raised)), codeOf(passkeys.revoke(raised, passkey.id))]);
      realTotp = false;
      expect(answers.sort()).toEqual(["last_factor", "ok"]);
    }
  });
});

describe("signing in", () => {
  it("answers everyone alike beforehand, and refuses every wrong answer alike", async () => {
    const { device } = await register(await person());
    const options = await passkeys.useOptions("browser", address());
    expect(Object.keys(options).sort()).toEqual(["challenge", "rpId", "timeout", "userVerification"]);
    const wrong: [string, () => Promise<unknown>][] = [["unknown key", async () => signIn(new Device())], ["other browser", async () => signIn(device, {}, "elsewhere")], ["no cookie", async () => passkeys.signIn(device.get(options.challenge), "cookie", { ipAddress: address() }, undefined)],
      ["other site", async () => signIn(device, { rpId: "evil.test" })], ["other origin", async () => signIn(device, { client: { origin: "https://evil.test" } })], ["not verified", async () => signIn(device, { flags: 0x19 })], ["not a synced passkey any more", async () => signIn(device, { flags: 0x05 })], ["named another user", async () => signIn(device, { userHandle: randomBytes(32).toString("base64url") })], ["registration answer", async () => signIn(device, { client: { type: "webauthn.create" } })]];
    for (const [name, work] of wrong) expect([name, await codeOf(work())]).toEqual([name, "invalid_credentials"]);
    const { challenge } = await passkeys.useOptions("browser", address());
    const forged = device.get(challenge);
    forged.response.signature = new Device().get(challenge).response.signature;
    expect(await codeOf(passkeys.signIn(forged, "cookie", { ipAddress: address() }, "browser"))).toBe("invalid_credentials");
  });

  it("spends a challenge once, also when the same answer arrives twice at once or after a wrong one", async () => {
    const { device } = await register(await person());
    const { challenge } = await passkeys.useOptions("browser", address());
    const answer = device.get(challenge);
    const send = () => codeOf(passkeys.signIn(answer, "cookie", { ipAddress: address() }, "browser"));
    expect((await Promise.all([send(), send()])).sort()).toEqual(["invalid_credentials", "ok"]);
    const next = (await passkeys.useOptions("browser", address())).challenge;
    expect(await codeOf(passkeys.signIn(device.get(next, { flags: 0x19 }), "cookie", { ipAddress: address() }, "browser"))).toBe("invalid_credentials");
    expect(await codeOf(passkeys.signIn(device.get(next), "cookie", { ipAddress: address() }, "browser"))).toBe("invalid_credentials");
  });

  it("takes a counter that stays at zero or grows, and reports one that does not", async () => {
    const who = await person();
    const { device } = await register(who);
    expect(await codeOf(signIn(device, { step: 0 }))).toBe("ok");
    expect(await codeOf(signIn(device, { step: 5 }))).toBe("ok");
    expect(await codeOf(signIn(device, { step: 0 }))).toBe("invalid_credentials");
    expect(await codeOf(signIn(device, { step: -2 }))).toBe("invalid_credentials");
    expect(await codeOf(signIn(device, { step: 9 }))).toBe("ok");
    const { rows } = await system<{ rows: { n: string }[] }>((trx) => sql`select count(*) as n from platform.audit_log where action_name = 'passkey_clone_suspected' and entity_id = ${who.userId}`.execute(trx));
    expect(rows[0]?.n).toBe("2");
  });

  it("refuses a disabled user, and an address after too many failures", async () => {
    const who = await person("agent");
    const { device } = await register(who);
    await system((trx) => users.disableUser(trx, who.userId, "test"));
    expect(await codeOf(signIn(device))).toBe("invalid_credentials");
    const [ip, good] = [address(), (await register(await person())).device];
    for (let attempt = 0; attempt < 20; attempt += 1) await codeOf(signIn(new Device("EdDSA"), {}, "browser", ip));
    expect(await codeOf(signIn(good, {}, "browser", ip))).toBe("too_many_attempts");
    expect(await codeOf(signIn(good))).toBe("ok");
  });
});

describe("removing", () => {
  it("needs a fresh confirmation, spares the last factor of staff, and ends the passkey for good", async () => {
    const who = await person();
    const { device, passkey } = await register(who);
    const raised: Principal = { ...who, authLevel: 2 };
    stepUpFresh = false;
    expect(await codeOf(passkeys.revoke(raised, passkey.id))).toBe("step_up_required");
    stepUpFresh = true;
    expect(await codeOf(passkeys.revoke(raised, passkey.id))).toBe("last_factor");
    expect(await codeOf(signIn(device))).toBe("ok");
    const stranger: Principal = { ...(await person("agent")), authLevel: 2 };
    expect([await codeOf(passkeys.revoke(stranger, passkey.id)), await codeOf(passkeys.rename(stranger, passkey.id, "Mine"))]).toEqual(["not_found", "not_found"]);
    expect(await passkeys.rename(raised, passkey.id, "Phone")).toMatchObject({ device_name: "Phone" });
    totp = true;
    await passkeys.revoke(raised, passkey.id);
    totp = false;
    expect(await passkeys.list(raised)).toEqual([]);
    expect(await codeOf(signIn(device))).toBe("invalid_credentials");
  });
});

describe("reading CBOR", () => {
  it("refuses what is cut short, nested without end, repeated or of another kind", () => {
    for (const hex of ["", "42", "4200", "a1", "a201010102", "9f", "5b0000000000000001", "fb3ff0000000000000", "818181818181818101", "c001", "9affffffff"]) expect(() => readCbor(Buffer.from(hex, "hex")), hex).toThrow("webauthn");
  });
});
