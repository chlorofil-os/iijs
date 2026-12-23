// AP-09 storage (specs/16 "## AP-09", LLD tests): a contract test run against the memory and S3
// adapters (and the fs driver, the other adapter config can select); a signed URL expires;
// unsigned access is denied. Plus the LLD behaviour: keys are random and opaque (1), signed URLs
// are short-lived, 10 minutes for documents and PDFs (3), and StorageError carries no provider
// detail. Every value below is a made-up fixture; no PII.
//
// The S3 contract runs against a real S3-compatible store only when asked for with
// AP09_S3_CONTRACT=1, plus S3_ENDPOINT, S3_BUCKET, S3_KEY and S3_SECRET (S3_REGION optional,
// default us-east-1, the MinIO default). The S3_* variables alone do not start it: the dev
// stack's app container always carries them (dev-stack/docker-compose.yml x-app-base) while
// dev-stack/config/stack.yml has storage: none, so no MinIO answers them. With the flag set, a
// missing variable or an unreachable endpoint fails the run instead of skipping it. (confirm:
// the specs do not say which S3 store the tests reach; doc 20 §4 gives the fs driver to dev, so
// the dev stack is not switched to MinIO here.) The S3 tests that need no network (URL shape,
// TTL, errors) always run.
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { createHash } from "node:crypto";
import { CreateBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config/index.js";
import type { Config } from "../config/index.js";
import { createCrypto } from "../crypto/index.js";
import {
  DOCUMENT_URL_TTL_SECONDS,
  FS_DOWNLOAD_PATH,
  MAX_SIGNED_URL_TTL_SECONDS,
  StorageError,
  createMemoryObjectStore,
  createStorage,
} from "./index.js";
import type { FsDownloadRoute, ObjectMeta, ObjectStore, Storage } from "./index.js";

const PUBLIC_ORIGIN = "http://localhost:3000";

function testConfig(storage: Record<string, string>, pepper = "ap09-test-pepper"): Config {
  return loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN,
    DATABASE_URL: "postgresql://calc_app:fixture@db:5432/calc", DATABASE_READONLY_URL: "postgresql://calc_readonly:fixture@db:5432/calc",
    DATABASE_POOL_MAX: "2", CRYPTO_PEPPER: pepper, KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
    ...storage,
  });
}

function storageOf(config: Config): Storage {
  return createStorage(config, createCrypto(config));
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const metaOf = (bytes: Buffer, mediaType = "application/pdf"): ObjectMeta => ({ mediaType, sizeBytes: bytes.length, sha256: sha256(bytes) });
const body = (bytes: Buffer): Readable => Readable.from([bytes]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An adapter under the contract, with the way an outside client reaches its signed URLs. */
interface Harness {
  store: ObjectStore;
  newKey(): string;
  /** The bytes a client gets for a signed URL at `at`; undefined when the store refuses it. */
  fetchSigned(url: string, at: Date): Promise<Buffer | undefined>;
  /** True when the object is refused to a client with no signature. */
  unsignedDenied(key: string): Promise<boolean>;
  /** The store checks expiry against the real clock; `at` cannot be simulated, the test waits. */
  realClock: boolean;
}

let fsRoots: string[] = [];
afterAll(async () => {
  await Promise.all(fsRoots.map((root) => rm(root, { recursive: true, force: true })));
});

async function fsStorage(pepper?: string): Promise<{ storage: Storage; root: string; route: FsDownloadRoute }> {
  const root = await mkdtemp(path.join(tmpdir(), "ap09-fs-"));
  fsRoots.push(root);
  const storage = storageOf(testConfig({ STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: root }, pepper));
  const route = storage.routes[0];
  if (route === undefined) throw new Error("the fs driver has no download route");
  return { storage, root, route };
}

/** Calls the fs download route as AP-05 would, with the clock set to `at`. */
async function callRoute(route: FsDownloadRoute, query: Record<string, unknown>, at?: Date) {
  if (at !== undefined) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
  }
  try {
    return await route.handler({ query });
  } finally {
    vi.useRealTimers();
  }
}

async function memoryHarness(): Promise<Harness> {
  const { storage } = await fsStorage();
  const store = createMemoryObjectStore();
  return {
    store,
    newKey: () => storage.newKey("documents"),
    fetchSigned: async (url, at) => store.fetchSigned(url, at),
    unsignedDenied: async (key) => store.fetchSigned(`memory://${key}`) === undefined && store.fetchSigned(key) === undefined,
    realClock: false,
  };
}

async function fsHarness(): Promise<Harness> {
  const { storage, route } = await fsStorage();
  return {
    store: storage.store,
    newKey: () => storage.newKey("documents"),
    async fetchSigned(url, at) {
      const token = new URL(url).searchParams.get("t");
      const response = await callRoute(route, token === null ? {} : { t: token }, at);
      return response.status === 200 && response.body !== undefined ? buffer(response.body) : undefined;
    },
    async unsignedDenied(key) {
      const statuses = await Promise.all([{}, { t: key }, { k: key }].map(async (query) => (await callRoute(route, query)).status));
      return statuses.every((status) => status === 404);
    },
    realClock: false,
  };
}

const s3Env = {
  endpoint: process.env.S3_ENDPOINT,
  bucket: process.env.S3_BUCKET,
  key: process.env.S3_KEY,
  secret: process.env.S3_SECRET,
  region: process.env.S3_REGION || "us-east-1",
};

const S3_CONTRACT_VARS = ["S3_ENDPOINT", "S3_BUCKET", "S3_KEY", "S3_SECRET"] as const;

/**
 * Whether the S3 contract runs: only on the explicit AP09_S3_CONTRACT=1 opt-in. Opted in with a
 * variable missing is an error, so a run that asked for the S3 contract never skips it quietly.
 */
function s3ContractRequested(env: Record<string, string | undefined>): boolean {
  if (env.AP09_S3_CONTRACT !== "1") return false;
  const missing = S3_CONTRACT_VARS.filter((name) => env[name] === undefined || env[name] === "");
  if (missing.length > 0) throw new Error(`AP09_S3_CONTRACT=1 but ${missing.join(", ")} not set`);
  return true;
}

const s3Available = s3ContractRequested(process.env);

/** Fails fast with a plain message when the endpoint does not answer, instead of SDK retries. */
async function probeS3(endpoint: string): Promise<void> {
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(3000) });
    await response.arrayBuffer();
  } catch (error) {
    throw new Error(`AP09_S3_CONTRACT=1 but the S3 endpoint ${endpoint} is unreachable: ${(error as Error).message}`);
  }
}

function s3Config(endpoint: string, bucket: string): Config {
  return testConfig({
    STORAGE_DRIVER: "s3", S3_ENDPOINT: endpoint, S3_REGION: s3Env.region, S3_BUCKET: bucket,
    S3_KEY: s3Env.key ?? "fixture-key", S3_SECRET: s3Env.secret ?? "fixture-secret",
  });
}

async function s3Harness(): Promise<Harness> {
  const endpoint = s3Env.endpoint as string;
  const bucket = s3Env.bucket as string;
  await probeS3(endpoint);
  // The bucket is made at installation (OPS); the test makes it when the dev store has none.
  const admin = new S3Client({
    region: s3Env.region, endpoint, forcePathStyle: true,
    credentials: { accessKeyId: s3Env.key as string, secretAccessKey: s3Env.secret as string },
  });
  try {
    await admin.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name !== "BucketAlreadyOwnedByYou" && name !== "BucketAlreadyExists") throw error;
  } finally {
    admin.destroy();
  }
  const storage = storageOf(s3Config(endpoint, bucket));
  return {
    store: storage.store,
    newKey: () => storage.newKey("ap09-test"),
    async fetchSigned(url, at) {
      const wait = at.getTime() - Date.now();
      if (wait > 0) await sleep(wait);
      const response = await fetch(url);
      return response.ok ? Buffer.from(await response.arrayBuffer()) : undefined;
    },
    async unsignedDenied(key) {
      const response = await fetch(`${endpoint.replace(/\/$/, "")}/${bucket}/${key}`);
      await response.arrayBuffer();
      return response.status === 403;
    },
    realClock: true,
  };
}

const adapters: Array<[string, () => Promise<Harness>, boolean]> = [
  ["memory", memoryHarness, true],
  ["fs", fsHarness, true],
  ["s3", s3Harness, s3Available],
];

describe.each(adapters)("the ObjectStore contract: %s adapter", (_name, make, available) => {
  let h: Harness;
  beforeAll(async () => {
    if (available) h = await make();
  });

  describe.skipIf(!available)("contract", () => {
    it("gets back the bytes it put", async () => {
      const key = h.newKey();
      const bytes = Buffer.from("%PDF-1.7 ap09 fixture schedule");
      await h.store.put(key, body(bytes), metaOf(bytes));
      expect((await buffer(await h.store.get(key))).equals(bytes)).toBe(true);
    });

    it("keeps a larger object whole across chunks", async () => {
      const key = h.newKey();
      const chunks = Array.from({ length: 8 }, (_, i) => Buffer.alloc(64 * 1024, i));
      const bytes = Buffer.concat(chunks);
      await h.store.put(key, Readable.from(chunks), metaOf(bytes, "image/jpeg"));
      expect((await buffer(await h.store.get(key))).equals(bytes)).toBe(true);
    });

    it("refuses bytes that differ from the declared SHA-256 or size, and keeps nothing", async () => {
      const bytes = Buffer.from("ap09 integrity fixture");
      const cases: ObjectMeta[] = [
        { ...metaOf(bytes), sha256: sha256(Buffer.from("other bytes")) },
        { ...metaOf(bytes), sizeBytes: bytes.length + 5 },
        { ...metaOf(bytes), sizeBytes: bytes.length - 5 },
      ];
      for (const meta of cases) {
        const key = h.newKey();
        await expect(h.store.put(key, body(bytes), meta)).rejects.toBeInstanceOf(StorageError);
        await expect(h.store.get(key)).rejects.toMatchObject({ name: "StorageError", kind: "not_found" });
      }
    });

    it("answers not_found for a key it never stored", async () => {
      await expect(h.store.get(h.newKey())).rejects.toMatchObject({ name: "StorageError", kind: "not_found" });
    });

    it("deletes an object, and deleting an absent one is not an error", async () => {
      const key = h.newKey();
      const bytes = Buffer.from("ap09 delete fixture");
      await h.store.put(key, body(bytes), metaOf(bytes));
      await h.store.delete(key);
      await expect(h.store.get(key)).rejects.toMatchObject({ kind: "not_found" });
      await expect(h.store.delete(key)).resolves.toBeUndefined();
    });

    it("refuses keys that are not opaque random keys (file names, paths, owner ids)", async () => {
      const bytes = Buffer.from("x");
      for (const key of ["policy-schedule.pdf", "../../etc/passwd", "/absolute/AAAAAAAAAAAAAAAAAAAAAAAA", "documents/../AAAAAAAAAAAAAAAAAAAAAAAA", "", "0193a1b2-c3d4-7e5f-8a6b-0123456789ab.pdf"]) {
        await expect(h.store.put(key, body(bytes), metaOf(bytes))).rejects.toMatchObject({ kind: "invalid_key" });
        await expect(h.store.get(key)).rejects.toMatchObject({ kind: "invalid_key" });
        await expect(h.store.signedGetUrl(key, 60)).rejects.toMatchObject({ kind: "invalid_key" });
        await expect(h.store.delete(key)).rejects.toMatchObject({ kind: "invalid_key" });
      }
    });

    it("issues a signed URL that serves the object until it expires", async () => {
      const key = h.newKey();
      const bytes = Buffer.from("ap09 signed fixture");
      await h.store.put(key, body(bytes), metaOf(bytes));
      const before = Date.now();
      const signed = await h.store.signedGetUrl(key, DOCUMENT_URL_TTL_SECONDS, "Policy schedule.pdf");
      const after = Date.now();
      const expiresAt = Date.parse(signed.expiresAt);
      expect(signed.expiresAt).toBe(new Date(expiresAt).toISOString());
      expect(expiresAt).toBeGreaterThanOrEqual(before + DOCUMENT_URL_TTL_SECONDS * 1000);
      expect(expiresAt).toBeLessThanOrEqual(after + DOCUMENT_URL_TTL_SECONDS * 1000);
      expect((await h.fetchSigned(signed.url, new Date()))?.equals(bytes)).toBe(true);
      if (!h.realClock) {
        expect((await h.fetchSigned(signed.url, new Date(expiresAt - 1000)))?.equals(bytes)).toBe(true);
      }
    });

    it("refuses a signed URL after it expires", async () => {
      const key = h.newKey();
      const bytes = Buffer.from("ap09 expiry fixture");
      await h.store.put(key, body(bytes), metaOf(bytes));
      const ttl = h.realClock ? 1 : DOCUMENT_URL_TTL_SECONDS;
      const signed = await h.store.signedGetUrl(key, ttl);
      const expiresAt = Date.parse(signed.expiresAt);
      expect(await h.fetchSigned(signed.url, new Date(expiresAt + (h.realClock ? 2000 : 1000)))).toBeUndefined();
      if (!h.realClock) expect(await h.fetchSigned(signed.url, new Date(expiresAt + 86_400_000))).toBeUndefined();
    }, 15_000);

    it("denies access to an object without a signature", async () => {
      const key = h.newKey();
      const bytes = Buffer.from("ap09 private fixture");
      await h.store.put(key, body(bytes), metaOf(bytes));
      expect(await h.unsignedDenied(key)).toBe(true);
    });

    it("denies a signed URL whose signature was altered", async () => {
      const key = h.newKey();
      const bytes = Buffer.from("ap09 tamper fixture");
      await h.store.put(key, body(bytes), metaOf(bytes));
      const { url } = await h.store.signedGetUrl(key, 60);
      const tampered = new URL(url);
      if (tampered.protocol === "memory:") {
        expect(await h.fetchSigned(`${url}x`, new Date())).toBeUndefined();
        return;
      }
      const param = tampered.searchParams.has("X-Amz-Signature") ? "X-Amz-Signature" : "t";
      const value = tampered.searchParams.get(param) ?? "";
      const last = value.at(-1) === "A" ? "B" : "A";
      tampered.searchParams.set(param, `${value.slice(0, -1)}${last}`);
      expect(await h.fetchSigned(tampered.toString(), new Date())).toBeUndefined();
    });

    it("stops serving a signed URL once the object is deleted", async () => {
      const key = h.newKey();
      const bytes = Buffer.from("ap09 retention fixture");
      await h.store.put(key, body(bytes), metaOf(bytes));
      const { url } = await h.store.signedGetUrl(key, 60);
      await h.store.delete(key);
      expect(await h.fetchSigned(url, new Date())).toBeUndefined();
    });

    it("refuses a signed URL lifetime outside 1 to 600 seconds", async () => {
      const key = h.newKey();
      for (const ttl of [0, -1, 1.5, MAX_SIGNED_URL_TTL_SECONDS + 1, 86_400]) {
        await expect(h.store.signedGetUrl(key, ttl)).rejects.toBeInstanceOf(StorageError);
      }
      await expect(h.store.signedGetUrl(key, MAX_SIGNED_URL_TTL_SECONDS)).resolves.toMatchObject({ url: expect.any(String) });
    });
  });
});

describe("the S3 contract gate", () => {
  // The dev stack's app container env: S3_* injected, no MinIO running (stack.yml storage: none).
  const devStackEnv = { S3_ENDPOINT: "http://minio:9000", S3_BUCKET: "calc-v2", S3_KEY: "minioadmin", S3_SECRET: "minioadmin" };

  it("does not start on the S3_* variables alone", () => {
    expect(s3ContractRequested(devStackEnv)).toBe(false);
    expect(s3ContractRequested({})).toBe(false);
    expect(s3ContractRequested({ ...devStackEnv, AP09_S3_CONTRACT: "0" })).toBe(false);
  });

  it("starts on the explicit opt-in with every variable set", () => {
    expect(s3ContractRequested({ ...devStackEnv, AP09_S3_CONTRACT: "1" })).toBe(true);
  });

  it("fails, not skips, when opted in with a variable missing", () => {
    expect(() => s3ContractRequested({ AP09_S3_CONTRACT: "1", S3_ENDPOINT: "http://minio:9000", S3_KEY: "k" }))
      .toThrow("S3_BUCKET, S3_SECRET not set");
  });
});

describe("object keys (behaviour 1)", () => {
  it("are random, opaque and grouped by kind only", async () => {
    const { storage } = await fsStorage();
    const keys = new Set(Array.from({ length: 200 }, () => storage.newKey("documents")));
    expect(keys.size).toBe(200);
    for (const key of keys) expect(key).toMatch(/^documents\/[A-Za-z0-9_-]{43}$/);
    expect(storage.newKey()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("refuse a prefix that could carry user input or a path", async () => {
    const { storage } = await fsStorage();
    for (const prefix of ["", "../documents", "Documents", "documents/2026", "owner@example.in", "a".repeat(32)]) {
      expect(() => storage.newKey(prefix)).toThrow();
    }
  });
});

describe("signed URL lifetime (behaviour 3)", () => {
  it("is 10 minutes for documents and PDFs", () => {
    expect(DOCUMENT_URL_TTL_SECONDS).toBe(600);
    expect(MAX_SIGNED_URL_TTL_SECONDS).toBe(600);
  });
});

describe("the fs driver", () => {
  afterEach(() => vi.useRealTimers());

  it("signs URLs to its own download route", async () => {
    const { storage } = await fsStorage();
    const key = storage.newKey("documents");
    const { url } = await storage.store.signedGetUrl(key, 60);
    const parsed = new URL(url);
    expect(parsed.origin).toBe(PUBLIC_ORIGIN);
    expect(parsed.pathname).toBe(FS_DOWNLOAD_PATH);
    expect([...parsed.searchParams.keys()]).toEqual(["t"]);
  });

  it("serves the media type, a safe download name and no caching", async () => {
    const { storage, route } = await fsStorage();
    const key = storage.newKey("documents");
    const bytes = Buffer.from("ap09 headers fixture");
    await storage.store.put(key, body(bytes), metaOf(bytes, "application/pdf"));
    const { url } = await storage.store.signedGetUrl(key, 60, "../Schedule \"2026\";\r\nX-Injected: 1.pdf");
    const response = await callRoute(route, { t: new URL(url).searchParams.get("t") });
    expect(response.status).toBe(200);
    expect(response.headers).toMatchObject({
      "content-type": "application/pdf",
      "content-length": String(bytes.length),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    });
    const disposition = response.headers["content-disposition"] ?? "";
    expect(disposition).toMatch(/^attachment; filename="[^"\\/\r\n]*"$/);
    expect(disposition).not.toContain("/");
    await buffer(response.body as Readable);
  });

  it("refuses a token signed with another key", async () => {
    const a = await fsStorage("ap09-pepper-a");
    const b = await fsStorage("ap09-pepper-b");
    const key = a.storage.newKey("documents");
    const bytes = Buffer.from("ap09 foreign token fixture");
    await a.storage.store.put(key, body(bytes), metaOf(bytes));
    await b.storage.store.put(key, body(bytes), metaOf(bytes));
    const { url } = await a.storage.store.signedGetUrl(key, 60);
    expect((await callRoute(b.route, { t: new URL(url).searchParams.get("t") })).status).toBe(404);
    expect((await callRoute(a.route, { t: new URL(url).searchParams.get("t") })).status).toBe(200);
  });

  it("answers an expired token, a forged one and an absent object alike (404, no body)", async () => {
    const { storage, route } = await fsStorage();
    const key = storage.newKey("documents");
    const bytes = Buffer.from("ap09 alike fixture");
    await storage.store.put(key, body(bytes), metaOf(bytes));
    const signed = await storage.store.signedGetUrl(key, 60);
    const token = new URL(signed.url).searchParams.get("t") as string;
    const [payload, expiry, mac] = token.split(".");
    const forgedPayload = Buffer.from(JSON.stringify({ k: storage.newKey("documents") })).toString("base64url");
    const absent = new URL((await storage.store.signedGetUrl(storage.newKey("documents"), 60)).url).searchParams.get("t");
    const answers = [
      await callRoute(route, { t: token }, new Date(Date.parse(signed.expiresAt) + 1000)),
      await callRoute(route, { t: `${forgedPayload}.${expiry}.${mac}` }),
      await callRoute(route, { t: `${payload}.${Number(expiry) + 3600}.${mac}` }),
      await callRoute(route, { t: absent }),
      await callRoute(route, { t: ["a", "b"] }),
    ];
    for (const answer of answers) expect(answer).toEqual({ status: 404, headers: {} });
  });

  it("leaves no partial file behind a refused put", async () => {
    const { storage, root } = await fsStorage();
    const bytes = Buffer.from("ap09 partial fixture");
    await expect(storage.store.put(storage.newKey("documents"), body(bytes), { ...metaOf(bytes), sizeBytes: 3 })).rejects.toMatchObject({ kind: "integrity" });
    const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    expect(files).toEqual([]);
  });
});

describe("the S3 adapter without a store (presigning and errors)", () => {
  const bucket = "calc-objects-fixture";
  // Port 1 on loopback: nothing listens, so every request fails without leaving the machine.
  const storage = storageOf(s3Config("http://127.0.0.1:1", bucket));

  it("presigns a SigV4 GET for the key alone, with the lifetime asked for", async () => {
    const key = storage.newKey("documents");
    const before = Date.now();
    const signed = await storage.store.signedGetUrl(key, DOCUMENT_URL_TTL_SECONDS, "Policy schedule.pdf");
    const url = new URL(signed.url);
    expect(url.pathname).toBe(`/${bucket}/${key}`);
    expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(url.searchParams.get("X-Amz-Expires")).toBe(String(DOCUMENT_URL_TTL_SECONDS));
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("X-Amz-Credential")).toContain(`/${s3Env.region}/s3/aws4_request`);
    expect(url.searchParams.get("response-content-disposition")).toBe('attachment; filename="Policy schedule.pdf"');
    expect(url.searchParams.get("response-cache-control")).toBe("private, no-store");
    expect(url.searchParams.has("x-amz-acl")).toBe(false);
    expect(Date.parse(signed.expiresAt) - before).toBeGreaterThanOrEqual(DOCUMENT_URL_TTL_SECONDS * 1000);
    expect(Date.parse(signed.expiresAt) - before).toBeLessThan(DOCUMENT_URL_TTL_SECONDS * 1000 + 5000);
  });

  it("refuses a lifetime longer than 10 minutes and a malformed key before any request", async () => {
    await expect(storage.store.signedGetUrl(storage.newKey(), MAX_SIGNED_URL_TTL_SECONDS + 1)).rejects.toBeInstanceOf(StorageError);
    await expect(storage.store.get("invoice.pdf")).rejects.toMatchObject({ kind: "invalid_key" });
  });

  it("maps an unreachable store to StorageError unavailable, with no provider detail in the message", async () => {
    const failures = await Promise.all([
      storage.store.get(storage.newKey()).catch((error: unknown) => error),
      storage.store.delete(storage.newKey()).catch((error: unknown) => error),
    ]);
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(StorageError);
      expect(failure).toMatchObject({ kind: "unavailable" });
      const message = (failure as StorageError).message;
      expect(message).toMatch(/^storage (read|delete) failed$/);
      expect(message).not.toMatch(/127\.0\.0\.1|ECONNREFUSED|amz|fixture/i);
    }
  }, 30_000);
});
