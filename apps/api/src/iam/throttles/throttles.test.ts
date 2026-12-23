/**
 * IAM-03 throttles against the migrated dev database (specs/16 "## IAM-03" tests: limit reached
 * then released after the window; concurrent hits counted once each; resend does not reset). It
 * runs in the dev box as calc_app, like the AP-02 tests, under the `authentication` actor
 * (behaviour 4). Every test uses its own random subject, so runs never share a counter.
 */
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../../platform/config/index.js";
import { createCrypto } from "../../platform/crypto/index.js";
import type { Crypto } from "../../platform/crypto/index.js";
import { createDb } from "../../platform/db/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { createThrottles, OTP_REQUEST_LIMITS, throttlesPurger } from "./index.js";
import type { Throttles } from "./index.js";

let db: Database;
let crypto: Crypto;
let throttles: Throttles;

function asRole(role: string): string {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (decodeURIComponent(url.username) !== role) url.searchParams.set("options", `-crole=${role}`);
  return url.toString();
}

const ip = (): string => `10.${String(randomInt(256))}.${String(randomInt(256))}.${String(randomInt(256))}`;
const targetHash = (): string => `iam03-target-${randomUUID()}`;
const auth = <T>(work: (trx: Db) => Promise<T>): Promise<T> => db.withTransaction({ kind: "authentication" }, work);
const hit = (kind: string, subject: string, limit: number, windowSeconds: number) =>
  auth((trx) => throttles.hit(trx, kind, subject, limit, windowSeconds));

/** Moves a counter's window start back by `seconds`, as if that much time had passed (key per behaviour 1). */
async function age(kind: string, subject: string, seconds: number): Promise<void> {
  await auth((trx) =>
    sql`update iam.throttles set window_started_at = window_started_at - make_interval(secs => ${seconds})
         where key_hash = ${crypto.hmac(`${kind}:${subject}`)}`.execute(trx));
}

/** One OTP challenge row for the target and IP, created `agoSeconds` ago (behaviour 2 counts these). */
async function addChallenge(target: string, address: string, agoSeconds = 0): Promise<void> {
  await auth((trx) =>
    sql`insert into iam.challenges (delivery_method, purpose, target_hash, secret_hash, device_id, ip_address, created_at, expires_at)
        values ('otp_sms', 'login', ${target}, 'iam03-secret', ${randomUUID()}, ${address}::inet,
                now() - make_interval(secs => ${agoSeconds}), now() - make_interval(secs => ${agoSeconds}) + interval '5 minutes')`.execute(trx));
}

beforeAll(() => {
  const config = loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: asRole("calc_app"), DATABASE_READONLY_URL: asRole("calc_readonly"), DATABASE_POOL_MAX: "4",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  });
  db = createDb(config);
  crypto = createCrypto(config);
  throttles = createThrottles(crypto);
});
afterAll(() => db.close());

describe("hit: fixed-window counter", () => {
  it("allows up to the limit, refuses past it with a Retry-After inside the window, and releases after the window", async () => {
    const subject = ip();
    for (let n = 1; n <= 3; n += 1) {
      expect(await hit("iam03_test", subject, 3, 600)).toEqual({ allowed: true, retryAfter: 0, count: n });
    }
    const refused = await hit("iam03_test", subject, 3, 600);
    expect(refused.allowed).toBe(false);
    expect(refused.count).toBe(4);
    expect(refused.retryAfter).toBeGreaterThanOrEqual(1);
    expect(refused.retryAfter).toBeLessThanOrEqual(600);

    // Still inside the window: still refused, and Retry-After counts down to the window end.
    await age("iam03_test", subject, 500);
    const later = await hit("iam03_test", subject, 3, 600);
    expect(later.allowed).toBe(false);
    expect(later.retryAfter).toBeLessThanOrEqual(100);

    // The window has elapsed: the next hit starts a new window at 1.
    await age("iam03_test", subject, 100);
    expect(await hit("iam03_test", subject, 3, 600)).toEqual({ allowed: true, retryAfter: 0, count: 1 });
  });

  it("keeps counters apart by kind and by subject", async () => {
    const [a, b] = [ip(), ip()];
    expect((await hit("iam03_test", a, 1, 60)).allowed).toBe(true);
    expect((await hit("iam03_test", a, 1, 60)).allowed).toBe(false);
    expect((await hit("iam03_test", b, 1, 60)).allowed).toBe(true);
    expect((await hit("iam03_other", a, 1, 60)).allowed).toBe(true);
  });

  it("stores only the HMAC of kind:subject, never the subject", async () => {
    const subject = ip();
    await hit("iam03_test", subject, 5, 60);
    const rows = await auth((trx) =>
      trx.selectFrom("iam.throttles").select(["key_hash", "hit_count"]).where("key_hash", "=", crypto.hmac(`iam03_test:${subject}`)).execute());
    expect(rows).toEqual([{ key_hash: crypto.hmac(`iam03_test:${subject}`), hit_count: 1 }]);
    expect(rows[0]?.key_hash).not.toContain(subject);
  });

  it("counts concurrent hits once each", async () => {
    const subject = ip();
    const results = await Promise.all(Array.from({ length: 20 }, () => hit("iam03_test", subject, 5, 600)));
    expect(results.map((result) => result.count).sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(results.filter((result) => result.allowed)).toHaveLength(5);
    expect(await auth((trx) => throttles.peek(trx, "iam03_test", subject, 600))).toBe(20);
  });

  it("rejects an invalid kind, limit or window", async () => {
    await expect(hit("Bad Kind", ip(), 1, 60)).rejects.toThrow(TypeError);
    await expect(hit("iam03_test", ip(), 0, 60)).rejects.toThrow(TypeError);
    await expect(hit("iam03_test", ip(), 1, 0)).rejects.toThrow(TypeError);
  });
});

describe("failure counters", () => {
  it("are not reset by a resend or a new code (behaviour 3)", async () => {
    const target = targetHash();
    const address = ip();
    for (let n = 1; n <= 2; n += 1) expect((await hit("iam03_failure", target, 3, 1800)).count).toBe(n);

    // A resend: a new challenge for the same target and its request hit.
    await addChallenge(target, address);
    await hit("iam03_request", target, 10, 600);

    expect(await auth((trx) => throttles.peek(trx, "iam03_failure", target, 1800))).toBe(2);
    expect(await hit("iam03_failure", target, 3, 1800)).toEqual({ allowed: true, retryAfter: 0, count: 3 });
    expect((await hit("iam03_failure", target, 3, 1800)).allowed).toBe(false);

    // Another resend after the limit: still refused.
    await addChallenge(target, address);
    expect((await hit("iam03_failure", target, 3, 1800)).allowed).toBe(false);
  });
});

describe("countChallenges: OTP request limits over iam.challenges (behaviour 2)", () => {
  it("has the limits of doc 06: 3 per 10 min per mobile, 10 per hour per IP", () => {
    expect(OTP_REQUEST_LIMITS).toEqual({ perTarget: { limit: 3, windowSeconds: 600 }, perIp: { limit: 10, windowSeconds: 3600 } });
  });

  it("counts the challenges of a target and of an IP since the given time", async () => {
    const [target, other] = [targetHash(), targetHash()];
    const address = ip();
    await addChallenge(target, address);
    await addChallenge(target, address, 300);
    await addChallenge(target, address, 11 * 60);
    await addChallenge(other, address, 30 * 60);
    await addChallenge(other, ip());

    const count = (by: { targetHash?: string; ip?: string }, since: number) => auth((trx) => throttles.countChallenges(trx, by, since));
    expect(await count({ targetHash: target }, OTP_REQUEST_LIMITS.perTarget.windowSeconds)).toBe(2);
    expect(await count({ targetHash: target }, 3600)).toBe(3);
    expect(await count({ ip: address }, OTP_REQUEST_LIMITS.perIp.windowSeconds)).toBe(4);
    expect(await count({ ip: address }, 600)).toBe(2);
    expect(await count({ targetHash: other, ip: address }, 3600)).toBe(1);
    expect(await count({ targetHash: targetHash() }, 3600)).toBe(0);
    await expect(count({}, 600)).rejects.toThrow(TypeError);
  });
});

describe("purger (behaviour 6)", () => {
  it("deletes counters whose window started more than an hour ago, hourly, and keeps the rest", async () => {
    const [old, fresh] = [ip(), ip()];
    await hit("iam03_test", old, 5, 60);
    await hit("iam03_test", fresh, 5, 60);
    await age("iam03_test", old, 61 * 60);

    const purger = throttlesPurger(db);
    expect(purger.name).toBe("iam.throttles");
    expect(purger.schedule.split(" ")[1]).toBe("*");
    const { purged } = await purger.run(new Date());
    expect(purged).toBeGreaterThanOrEqual(1);

    const left = await auth((trx) =>
      trx.selectFrom("iam.throttles").select("key_hash")
        .where("key_hash", "in", [crypto.hmac(`iam03_test:${old}`), crypto.hmac(`iam03_test:${fresh}`)]).execute());
    expect(left).toEqual([{ key_hash: crypto.hmac(`iam03_test:${fresh}`) }]);
  });
});
