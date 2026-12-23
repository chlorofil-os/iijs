// AP-06 crypto (specs/16 "## AP-06", LLD tests): known-answer vectors; tampered blob fails; old
// key version still decrypts after rotation; OTP distribution unbiased. The naming test is in
// naming.test.ts. Every key, pepper and plaintext below is a made-up fixture.
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  generateKeyPairSync,
  privateDecrypt,
  randomBytes,
} from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Secret } from "../config/index.js";
import type { Config, KekConfig } from "../config/index.js";
import { CryptoError, createCrypto, randomOtp, randomToken, sha256, timingSafeEqual } from "./index.js";
import type { Crypto, KmsClient } from "./index.js";
import { hmacSha256 } from "./hash.js";

const PEPPER = "pepper-fixture-5e6f7a8b9c0d";
const OTHER_PEPPER = "pepper-fixture-other-1a2b3c";
const PLAIN = "ABCDE1234F";

const KEK_V1 = Buffer.alloc(32, 0x11);
const KEK_V2 = Buffer.alloc(32, 0x22);

const keyDir = mkdtempSync(join(tmpdir(), "ap06-crypto-"));
afterAll(() => rmSync(keyDir, { recursive: true, force: true }));

let keyFileCount = 0;
function keyFile(keys: Record<number, Buffer>): string {
  const path = join(keyDir, `kek-${++keyFileCount}.json`);
  writeFileSync(path, JSON.stringify(Object.fromEntries(Object.entries(keys).map(([v, k]) => [v, k.toString("base64")]))));
  return path;
}

function configOf(kek: KekConfig, activeKeyVersion: number, pepper = PEPPER): Config {
  return { crypto: { pepper: new Secret(pepper), kek, activeKeyVersion } } as Config;
}

function fileCrypto(path: string, activeKeyVersion: number, pepper = PEPPER): Crypto {
  return createCrypto(configOf({ driver: "file", keyRef: path }, activeKeyVersion, pepper));
}

async function cryptoError(run: () => Promise<unknown> | unknown): Promise<CryptoError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CryptoError) return error;
    throw error;
  }
  throw new Error("expected a CryptoError");
}

describe("known-answer vectors", () => {
  it("sha256 matches FIPS 180-2 vectors, as lowercase hex", () => {
    expect(sha256("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  it("sha256 takes a string as UTF-8 and bytes as they are", () => {
    expect(sha256(new TextEncoder().encode("abc"))).toBe(sha256("abc"));
    expect(sha256("₹")).toBe(sha256(new Uint8Array([0xe2, 0x82, 0xb9])));
  });

  it("HMAC-SHA-256 matches RFC 4231 test cases 1 and 2", () => {
    expect(hmacSha256(Buffer.alloc(20, 0x0b), "Hi There")).toBe("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
    expect(hmacSha256(Buffer.from("Jefe"), "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it("hmac is keyed with the server pepper: deterministic, 64 hex characters, other pepper other hash", () => {
    const path = keyFile({ 1: KEK_V1 });
    const crypto = fileCrypto(path, 1);
    const hash = crypto.hmac("9876543210");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(crypto.hmac("9876543210")).toBe(hash);
    expect(crypto.hmac("9876543211")).not.toBe(hash);
    expect(fileCrypto(path, 1, OTHER_PEPPER).hmac("9876543210")).not.toBe(hash);
    // A low-entropy value is never stored as its plain SHA-256 (doc 05 §0).
    expect(hash).not.toBe(sha256("9876543210"));
    expect(hash).not.toBe(createHmac("sha256", PEPPER).update("9876543210").digest("hex"));
  });

  it("decryptField reads a blob built independently from the documented layout", async () => {
    // [key version 4 | wrapped size 2 | wrapped data key | iv 12 | ciphertext | tag 16]; the
    // file KEK wraps the data key as [iv 12 | key 32 | tag 16] with AES-256-GCM, the version as AAD;
    // the header is the AAD of the value.
    const version = 1;
    const dataKey = Buffer.alloc(32, 0x5a);
    const wrapIv = Buffer.alloc(12, 0x01);
    const versionBytes = Buffer.alloc(4);
    versionBytes.writeUInt32BE(version);
    const wrap = createCipheriv("aes-256-gcm", KEK_V1, wrapIv);
    wrap.setAAD(versionBytes);
    const wrapped = Buffer.concat([wrapIv, wrap.update(dataKey), wrap.final(), wrap.getAuthTag()]);
    const size = Buffer.alloc(2);
    size.writeUInt16BE(wrapped.length);
    const header = Buffer.concat([versionBytes, size, wrapped]);
    const iv = Buffer.alloc(12, 0x02);
    const cipher = createCipheriv("aes-256-gcm", dataKey, iv);
    cipher.setAAD(header);
    const blob = Buffer.concat([header, iv, cipher.update(PLAIN, "utf8"), cipher.final(), cipher.getAuthTag()]);

    await expect(fileCrypto(keyFile({ 1: KEK_V1 }), 1).decryptField(new Uint8Array(blob))).resolves.toBe(PLAIN);
  });
});

describe("encryptField and decryptField", () => {
  const path = keyFile({ 1: KEK_V1 });
  const crypto = fileCrypto(path, 1);

  it("round-trips UTF-8 text, the empty string included", async () => {
    for (const plain of [PLAIN, "", "खाता 0123456789", "x".repeat(10_000)]) {
      await expect(crypto.decryptField(await crypto.encryptField(plain))).resolves.toBe(plain);
    }
  });

  it("starts the blob with the active key version and never holds the plaintext", async () => {
    const blob = Buffer.from(await crypto.encryptField(PLAIN));
    expect(blob.readUInt32BE(0)).toBe(1);
    expect(blob.includes(Buffer.from(PLAIN, "utf8"))).toBe(false);
  });

  it("uses a fresh data key and iv per call", async () => {
    const a = Buffer.from(await crypto.encryptField(PLAIN));
    const b = Buffer.from(await crypto.encryptField(PLAIN));
    expect(a.equals(b)).toBe(false);
  });

  it("decrypts a blob that is a view into a larger buffer", async () => {
    const blob = await crypto.encryptField(PLAIN);
    const outer = new Uint8Array(blob.length + 10);
    outer.set(blob, 5);
    await expect(crypto.decryptField(outer.subarray(5, 5 + blob.length))).resolves.toBe(PLAIN);
  });
});

describe("tampered blob fails", () => {
  const path = keyFile({ 1: KEK_V1, 2: KEK_V2 });
  const crypto = fileCrypto(path, 1);

  it("fails with CryptoError when any byte is changed: version, size, wrapped key, iv, ciphertext or tag", async () => {
    const blob = Buffer.from(await crypto.encryptField(PLAIN));
    const wrappedSize = blob.readUInt16BE(4);
    const offsets = {
      version: 3,
      size: 5,
      wrappedKey: 6 + Math.floor(wrappedSize / 2),
      iv: 6 + wrappedSize + 3,
      ciphertext: 6 + wrappedSize + 12 + 1,
      tag: blob.length - 1,
    };
    for (const [part, offset] of Object.entries(offsets)) {
      const tampered = Buffer.from(blob);
      tampered[offset] = (tampered[offset] ?? 0) ^ 0x01;
      const error = await cryptoError(() => crypto.decryptField(tampered));
      expect(error.message, part).not.toContain(PLAIN);
    }
  });

  it("fails when the version is moved to another key that exists", async () => {
    const tampered = Buffer.from(await crypto.encryptField(PLAIN));
    tampered.writeUInt32BE(2, 0);
    await cryptoError(() => crypto.decryptField(tampered));
  });

  it("fails on a truncated, extended, empty or version-0 blob", async () => {
    const blob = Buffer.from(await crypto.encryptField(PLAIN));
    const zeroVersion = Buffer.from(blob);
    zeroVersion.writeUInt32BE(0, 0);
    for (const bad of [blob.subarray(0, blob.length - 1), blob.subarray(0, 20), Buffer.concat([blob, Buffer.from([0])]), Buffer.alloc(0), zeroVersion]) {
      await cryptoError(() => crypto.decryptField(bad));
    }
  });

  it("fails under another key-encryption key of the same version", async () => {
    const blob = await crypto.encryptField(PLAIN);
    await cryptoError(() => fileCrypto(keyFile({ 1: KEK_V2 }), 1).decryptField(blob));
  });
});

describe("key rotation", () => {
  it("old key version still decrypts after rotation; new blobs take the new version", async () => {
    const before = fileCrypto(keyFile({ 1: KEK_V1 }), 1);
    const oldBlob = await before.encryptField(PLAIN);

    const after = fileCrypto(keyFile({ 1: KEK_V1, 2: KEK_V2 }), 2);
    await expect(after.decryptField(oldBlob)).resolves.toBe(PLAIN);

    // Lazy re-encryption: decrypt, then encrypt under the active version.
    const newBlob = Buffer.from(await after.encryptField(await after.decryptField(oldBlob)));
    expect(newBlob.readUInt32BE(0)).toBe(2);
    await expect(after.decryptField(newBlob)).resolves.toBe(PLAIN);
  });

  it("a blob of a version the key file no longer holds fails with CryptoError", async () => {
    const blob = await fileCrypto(keyFile({ 1: KEK_V1 }), 1).encryptField(PLAIN);
    await cryptoError(() => fileCrypto(keyFile({ 2: KEK_V2 }), 2).decryptField(blob));
  });

  it("encryptField fails when the active version has no key", async () => {
    await cryptoError(() => fileCrypto(keyFile({ 1: KEK_V1 }), 3).encryptField(PLAIN));
  });

  it("rejects an active version that is not a whole number from 1", async () => {
    for (const version of [0, -1, 1.5, Number.NaN]) {
      await cryptoError(() => fileCrypto(keyFile({ 1: KEK_V1 }), version));
    }
  });

  it("fails with CryptoError on a key file that is missing, not JSON or holds a short key", async () => {
    const notJson = join(keyDir, "not-json.json");
    writeFileSync(notJson, "{ not json");
    const shortKey = join(keyDir, "short.json");
    writeFileSync(shortKey, JSON.stringify({ 1: randomBytes(16).toString("base64") }));
    for (const path of [join(keyDir, "absent.json"), notJson, shortKey]) {
      await cryptoError(() => fileCrypto(path, 1).encryptField(PLAIN));
    }
  });
});

describe("KMS key drivers", () => {
  it("driver kms wraps and unwraps through the KMS with the key ref and version", async () => {
    const calls: string[] = [];
    const kek = Buffer.alloc(32, 0x33);
    const kms: KmsClient = {
      async wrap(keyRef, version, dataKey) {
        calls.push(`wrap ${keyRef} ${version}`);
        const iv = randomBytes(12);
        const c = createCipheriv("aes-256-gcm", kek, iv);
        return Buffer.concat([iv, c.update(dataKey), c.final(), c.getAuthTag()]);
      },
      async unwrap(keyRef, version, wrapped) {
        calls.push(`unwrap ${keyRef} ${version}`);
        const blob = Buffer.from(wrapped);
        const d = createDecipheriv("aes-256-gcm", kek, blob.subarray(0, 12));
        d.setAuthTag(blob.subarray(blob.length - 16));
        return Buffer.concat([d.update(blob.subarray(12, blob.length - 16)), d.final()]);
      },
      async getPublicKey() {
        throw new Error("not used by driver kms");
      },
    };
    const crypto = createCrypto(configOf({ driver: "kms", keyRef: "kms-key-fixture-01" }, 4), kms);
    const blob = await crypto.encryptField(PLAIN);
    expect(Buffer.from(blob).readUInt32BE(0)).toBe(4);
    await expect(crypto.decryptField(blob)).resolves.toBe(PLAIN);
    expect(calls).toEqual(["wrap kms-key-fixture-01 4", "unwrap kms-key-fixture-01 4"]);
  });

  it("driver kms-public-key wraps with the public key; only the KMS holding the private key unwraps", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    let wrapCalls = 0;
    const kms: KmsClient = {
      async wrap() {
        wrapCalls += 1;
        throw new Error("the app wraps with the public key");
      },
      async unwrap(_keyRef, _version, wrapped) {
        return privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, wrapped);
      },
      async getPublicKey() {
        return publicKey.export({ type: "spki", format: "pem" }).toString();
      },
    };
    const crypto = createCrypto(configOf({ driver: "kms-public-key", keyRef: "hsm-key-fixture-01" }, 1), kms);
    await expect(crypto.decryptField(await crypto.encryptField(PLAIN))).resolves.toBe(PLAIN);
    expect(wrapCalls).toBe(0);
  });

  it("a KMS driver without a KMS client fails at start-up; a KMS failure is a CryptoError", async () => {
    await cryptoError(() => createCrypto(configOf({ driver: "kms", keyRef: "k" }, 1)));
    await cryptoError(() => createCrypto(configOf({ driver: "kms-public-key", keyRef: "k" }, 1)));
    const failing: KmsClient = {
      wrap: () => Promise.reject(new Error("kms down")),
      unwrap: () => Promise.reject(new Error("kms down")),
      getPublicKey: () => Promise.reject(new Error("kms down")),
    };
    await cryptoError(() => createCrypto(configOf({ driver: "kms", keyRef: "k" }, 1), failing).encryptField(PLAIN));
  });
});

describe("randomToken", () => {
  it("defaults to 32 bytes from the CSPRNG, base64url", () => {
    const token = randomToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
  });

  it("takes a size of at least 16 bytes (128 bit)", () => {
    expect(Buffer.from(randomToken(16), "base64url")).toHaveLength(16);
    expect(Buffer.from(randomToken(48), "base64url")).toHaveLength(48);
  });

  it("refuses fewer than 16 bytes or a size that is not a whole number", async () => {
    for (const bytes of [15, 0, -1, 16.5, Number.NaN]) {
      await cryptoError(() => randomToken(bytes));
    }
  });

  it("never repeats and is no UUID", () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => randomToken()));
    expect(tokens.size).toBe(1000);
    for (const token of tokens) expect(token).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
  });
});

describe("randomOtp", () => {
  it("is 6 digits, leading zeros kept", () => {
    for (let i = 0; i < 1000; i += 1) expect(randomOtp()).toMatch(/^[0-9]{6}$/);
  });

  it("OTP distribution unbiased: each digit position is uniform over 0-9 (chi-square)", () => {
    const samples = 100_000;
    const counts = Array.from({ length: 6 }, () => new Array<number>(10).fill(0));
    let belowTenThousand = 0;
    for (let i = 0; i < samples; i += 1) {
      const otp = randomOtp();
      if (otp.startsWith("00")) belowTenThousand += 1;
      for (let position = 0; position < 6; position += 1) {
        const row = counts[position]!;
        const digit = Number(otp[position]);
        row[digit] = (row[digit] ?? 0) + 1;
      }
    }
    const expected = samples / 10;
    // Chi-square, 9 degrees of freedom: 39.34 is the 99.999 % quantile, so a fair source fails
    // this about once in 100 000 runs per position.
    for (const row of counts) {
      const chiSquare = row.reduce((sum, observed) => sum + (observed - expected) ** 2 / expected, 0);
      expect(chiSquare).toBeLessThan(39.34);
    }
    // Codes below 010000 occur (no leading-digit loss): expected 1 % of samples.
    expect(belowTenThousand).toBeGreaterThan(samples * 0.008);
    expect(belowTenThousand).toBeLessThan(samples * 0.012);
  });
});

describe("timingSafeEqual", () => {
  it("is true only for equal strings, false for different lengths without throwing", () => {
    expect(timingSafeEqual("secret-value", "secret-value")).toBe(true);
    expect(timingSafeEqual("", "")).toBe(true);
    expect(timingSafeEqual("secret-value", "secret-valuf")).toBe(false);
    expect(timingSafeEqual("secret-value", "secret-value-longer")).toBe(false);
    expect(timingSafeEqual("secret", "")).toBe(false);
    expect(timingSafeEqual("é", "e\u0301")).toBe(false);
  });
});

describe("signToken and verifyToken", () => {
  const path = keyFile({ 1: KEK_V1 });
  const crypto = fileCrypto(path, 1);
  const now = new Date("2026-12-23T10:00:00.000Z");
  const later = new Date("2026-12-24T10:00:00.000Z");

  it("round-trips the payload with the expiry inside", () => {
    const token = crypto.signToken("quote:Q-0001", later);
    expect(crypto.verifyToken(token, now)).toEqual({ ok: true, payload: "quote:Q-0001", expiresAt: later });
    const [, expiry] = token.split(".");
    expect(expiry).toBe(String(later.getTime() / 1000));
  });

  it("signs with HMAC-SHA-256 under a key derived from the pepper, not the pepper itself", () => {
    const token = crypto.signToken("quote:Q-0001", later);
    const [body, expiry, signature] = token.split(".");
    const withPepper = createHmac("sha256", PEPPER).update(`${body}.${expiry}`).digest("base64url");
    expect(signature).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(signature).not.toBe(withPepper);
    // A signed token is never readable as a column hash.
    expect(Buffer.from(signature ?? "", "base64url").toString("hex")).not.toBe(crypto.hmac(`${body}.${expiry}`));
  });

  it("is expired at and after the expiry", () => {
    const token = crypto.signToken("quote:Q-0001", later);
    expect(crypto.verifyToken(token, later)).toEqual({ ok: false, reason: "expired" });
    expect(crypto.verifyToken(token, new Date(later.getTime() + 1000))).toEqual({ ok: false, reason: "expired" });
  });

  it("rejects a changed payload, expiry or signature, and a token of another pepper", () => {
    const token = crypto.signToken("quote:Q-0001", later);
    const [body, expiry, signature] = token.split(".") as [string, string, string];
    const otherBody = Buffer.from("quote:Q-0002").toString("base64url");
    const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
    for (const bad of [`${otherBody}.${expiry}.${signature}`, `${body}.${Number(expiry) + 1}.${signature}`, `${body}.${expiry}.${flipped}`]) {
      expect(crypto.verifyToken(bad, now)).toEqual({ ok: false, reason: "bad_signature" });
    }
    expect(fileCrypto(path, 1, OTHER_PEPPER).verifyToken(token, now)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("rejects a malformed token", () => {
    for (const bad of ["", "abc", "a.b", "a.1.b.c", "a b.1.c", "YQ.-1.c", "YQ.01.c", "YQ.1.c=="]) {
      expect(crypto.verifyToken(bad, now)).toEqual({ ok: false, reason: "malformed" });
    }
  });

  it("refuses an empty payload or an invalid expiry", async () => {
    await cryptoError(() => crypto.signToken("", later));
    await cryptoError(() => crypto.signToken("x", new Date(Number.NaN)));
    await cryptoError(() => crypto.signToken("x", new Date(0)));
  });
});

describe("createCrypto", () => {
  it("exposes the public interface and nothing that reveals a key", () => {
    const crypto = fileCrypto(keyFile({ 1: KEK_V1 }), 1);
    expect(Object.keys(crypto).sort()).toEqual(
      ["decryptField", "encryptField", "hmac", "randomOtp", "randomToken", "sha256", "signToken", "timingSafeEqual", "verifyToken"].sort(),
    );
    expect(Object.isFrozen(crypto)).toBe(true);
    expect(JSON.stringify(crypto)).not.toContain(PEPPER);
  });

  it("refuses an empty pepper", async () => {
    await cryptoError(() => fileCrypto(keyFile({ 1: KEK_V1 }), 1, ""));
  });

  it("sha256 on the unit is the free function", () => {
    const crypto = fileCrypto(keyFile({ 1: KEK_V1 }), 1);
    expect(crypto.sha256("abc")).toBe(createHash("sha256").update("abc").digest("hex"));
  });
});
