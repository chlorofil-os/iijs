// AP-09 storage, the `fs` driver (STORAGE_DRIVER=fs, doc 20 §4: a directory on the host for the
// S profile and development). Objects are files under `root`; a sidecar `<file>.meta.json` keeps
// the media type for downloads. Writes go to a temporary file first and are renamed into place,
// so a failed or refused put leaves nothing behind.
//
// Signed URLs: there is no bucket to sign for, so the URL points at the app's own download route
// (`fsDownloadRoute`), carrying an AP-06 signed token with the key, the download name and the
// expiry inside. The token is signed, not encrypted: the key is random and opaque, and AP-10
// passes a download name without PII. (confirm: the route path and that the name holds no PII)
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Crypto } from "../crypto/index.js";
import { integrityCheck } from "./integrity.js";
import { checkKey, checkTtl, contentDisposition, StorageError } from "./types.js";
import type { ObjectMeta, ObjectStore, SignedUrl } from "./types.js";

/** The path of the download route the signed URLs of this driver point at. */
export const FS_DOWNLOAD_PATH = "/storage/download";

export type TokenSigner = Pick<Crypto, "signToken" | "verifyToken" | "randomToken">;

interface SidecarMeta {
  mediaType: string;
  sizeBytes: number;
  sha256: string;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

export interface FsObjectStore extends ObjectStore {
  /** Reads the sidecar meta of a stored object (for the download route). */
  meta(key: string): Promise<SidecarMeta>;
  /** Verifies a token of signedGetUrl; undefined when malformed, forged or expired. */
  verifyDownloadToken(token: string, now?: Date): { key: string; downloadName?: string } | undefined;
}

export function createFsObjectStore(root: string, publicOrigin: string, signer: TokenSigner): FsObjectStore {
  const base = path.resolve(root);

  function filePath(key: string): string {
    checkKey(key);
    const resolved = path.resolve(base, key);
    // checkKey already forbids `..` and absolute keys; this keeps the guarantee local.
    if (!resolved.startsWith(base + path.sep)) throw new StorageError("invalid_key", "object key outside the root");
    return resolved;
  }

  async function put(key: string, body: Readable, meta: ObjectMeta): Promise<void> {
    const target = filePath(key);
    const temporary = `${target}.${signer.randomToken(16)}.partial`;
    try {
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await pipeline(body, integrityCheck(meta), createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
      const sidecar: SidecarMeta = { mediaType: meta.mediaType, sizeBytes: meta.sizeBytes, sha256: meta.sha256.toLowerCase() };
      await writeFile(`${target}.meta.json`, JSON.stringify(sidecar), { mode: 0o600 });
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      if (error instanceof StorageError) throw error;
      throw new StorageError("internal", "storage write failed", { cause: error });
    }
  }

  async function get(key: string): Promise<Readable> {
    const file = filePath(key);
    try {
      await stat(file);
    } catch (error) {
      if (isNotFound(error)) throw new StorageError("not_found", "object not found");
      throw new StorageError("internal", "storage read failed", { cause: error });
    }
    return createReadStream(file);
  }

  async function meta(key: string): Promise<SidecarMeta> {
    const file = filePath(key);
    try {
      return JSON.parse(await readFile(`${file}.meta.json`, "utf8")) as SidecarMeta;
    } catch (error) {
      if (isNotFound(error)) throw new StorageError("not_found", "object not found");
      throw new StorageError("internal", "storage read failed", { cause: error });
    }
  }

  async function signedGetUrl(key: string, ttlSeconds: number, downloadName?: string): Promise<SignedUrl> {
    checkKey(key);
    checkTtl(ttlSeconds);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const payload = JSON.stringify(downloadName === undefined ? { k: key } : { k: key, n: downloadName });
    const token = signer.signToken(payload, expiresAt);
    const url = new URL(FS_DOWNLOAD_PATH, publicOrigin);
    url.searchParams.set("t", token);
    return { url: url.toString(), expiresAt: expiresAt.toISOString() };
  }

  function verifyDownloadToken(token: string, now?: Date): { key: string; downloadName?: string } | undefined {
    const verified = signer.verifyToken(token, now);
    if (!verified.ok) return undefined;
    try {
      const parsed = JSON.parse(verified.payload) as { k?: unknown; n?: unknown };
      if (typeof parsed.k !== "string") return undefined;
      checkKey(parsed.k);
      return typeof parsed.n === "string" ? { key: parsed.k, downloadName: parsed.n } : { key: parsed.k };
    } catch {
      return undefined;
    }
  }

  async function remove(key: string): Promise<void> {
    const file = filePath(key);
    try {
      await rm(file, { force: true });
      await rm(`${file}.meta.json`, { force: true });
    } catch (error) {
      throw new StorageError("internal", "storage delete failed", { cause: error });
    }
  }

  return { put, get, meta, signedGetUrl, verifyDownloadToken, delete: remove };
}

export interface FsDownloadResponse {
  status: 200 | 404;
  headers: Record<string, string>;
  /** The file stream; undefined with 404. */
  body?: Readable;
}

export interface FsDownloadRoute {
  method: "GET";
  path: typeof FS_DOWNLOAD_PATH;
  /** No session: the signed token is the authorisation (issued by AP-10 after its checks). */
  access: "public";
  handler(input: { query: Record<string, unknown> }): Promise<FsDownloadResponse>;
}

/**
 * The route the fs driver's signed URLs point at. A missing, forged or expired token and an
 * absent object all answer 404, so the route tells nothing about which keys exist.
 * HTTP-agnostic: AP-05 mounts it and pipes `body` to the response.
 */
export function fsDownloadRoute(store: FsObjectStore): FsDownloadRoute {
  const notFound: FsDownloadResponse = { status: 404, headers: {} };
  return {
    method: "GET",
    path: FS_DOWNLOAD_PATH,
    access: "public",
    async handler({ query }) {
      const token = query["t"];
      if (typeof token !== "string") return notFound;
      const claims = store.verifyDownloadToken(token);
      if (claims === undefined) return notFound;
      try {
        const meta = await store.meta(claims.key);
        const body = await store.get(claims.key);
        const headers: Record<string, string> = {
          "content-type": meta.mediaType,
          "content-length": String(meta.sizeBytes),
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
        };
        if (claims.downloadName !== undefined) headers["content-disposition"] = contentDisposition(claims.downloadName);
        return { status: 200, headers, body };
      } catch (error) {
        if (error instanceof StorageError && error.kind === "not_found") return notFound;
        throw error;
      }
    },
  };
}
