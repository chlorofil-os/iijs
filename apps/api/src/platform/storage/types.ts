// AP-09 storage, the port and its error (specs/16 "## AP-09").
import type { Readable } from "node:stream";

export interface ObjectMeta {
  mediaType: string;
  sizeBytes: number;
  /** Lowercase hex SHA-256 of the body; the adapter checks the bytes it received against it. */
  sha256: string;
}

export interface SignedUrl {
  url: string;
  /** ISO 8601 instant (UTC) after which the URL is refused. */
  expiresAt: string;
}

/** Private bytes behind one interface. The bucket is private: no public ACL, no listing. */
export interface ObjectStore {
  put(key: string, body: Readable, meta: ObjectMeta): Promise<void>;
  get(key: string): Promise<Readable>;
  signedGetUrl(key: string, ttlSeconds: number, downloadName?: string): Promise<SignedUrl>;
  /** Retention only (AP-10 Purger, AP-20). */
  delete(key: string): Promise<void>;
}

/**
 * Any storage failure. The HTTP layer answers 500 (or 503 when `unavailable`) with no provider
 * detail; `cause` is for the server log only.
 */
export class StorageError extends Error {
  readonly kind: "not_found" | "integrity" | "invalid_key" | "unavailable" | "internal";

  constructor(kind: StorageError["kind"], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "StorageError";
    this.kind = kind;
  }
}

/** Keys are opaque: a prefix segment and the random part, base64url characters and `/` only. */
const KEY = /^(?:[a-z][a-z0-9_-]{0,30}\/)?[A-Za-z0-9_-]{22,128}$/;

export function checkKey(key: string): void {
  if (!KEY.test(key)) throw new StorageError("invalid_key", "malformed object key");
}

/** Signed URLs are short-lived (10 minutes for documents and PDFs, behaviour 3). */
export const MAX_SIGNED_URL_TTL_SECONDS = 600;

export function checkTtl(ttlSeconds: number): void {
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_SIGNED_URL_TTL_SECONDS) {
    throw new StorageError("internal", `signed URL lifetime must be 1 to ${MAX_SIGNED_URL_TTL_SECONDS} seconds`);
  }
}

/**
 * The file name of a download, reduced to a safe ASCII form for Content-Disposition. Never a
 * path: separators and control characters are removed.
 */
export function safeDownloadName(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/["\\/:*?<>|;]/g, "_")
    .trim()
    .slice(0, 150);
  return cleaned === "" ? "download" : cleaned;
}

export function contentDisposition(downloadName: string): string {
  return `attachment; filename="${safeDownloadName(downloadName)}"`;
}
