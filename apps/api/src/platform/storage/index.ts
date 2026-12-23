// AP-09 storage: public interface (specs/16 "## AP-09"). Private bytes behind one interface:
// `put`, `get`, `signedGetUrl`, `delete` (retention only). AP-10 documents is the only
// domain-facing caller; signed URLs are issued only by AP-10 after authorisation.
//
// The composition root builds the store from config (`STORAGE_DRIVER` fs or s3). The fs driver
// needs AP-06 to sign its download tokens and exposes `fsDownloadRoute` for AP-05 to mount.
// (confirm: factory shape, as for AP-02 createDb and AP-06 createCrypto)
import type { Config } from "../config/index.js";
import type { Crypto } from "../crypto/index.js";
import { createFsObjectStore, fsDownloadRoute } from "./fs.js";
import type { FsDownloadRoute } from "./fs.js";
import { createS3ObjectStore } from "./s3.js";
import type { ObjectStore } from "./types.js";

export { FS_DOWNLOAD_PATH, fsDownloadRoute } from "./fs.js";
export type { FsDownloadResponse, FsDownloadRoute, FsObjectStore } from "./fs.js";
export { createMemoryObjectStore } from "./memory.js";
export type { MemoryObjectStore } from "./memory.js";
export { MAX_SIGNED_URL_TTL_SECONDS, StorageError } from "./types.js";
export type { ObjectMeta, ObjectStore, SignedUrl } from "./types.js";

/** Lifetime of the signed URL of a document or PDF download (behaviour 3). */
export const DOCUMENT_URL_TTL_SECONDS = 600;

export interface Storage {
  store: ObjectStore;
  /** The download route of the fs driver; undefined for s3 (the bucket serves signed URLs). */
  routes: FsDownloadRoute[];
  /**
   * A new object key: CSPRNG, opaque, never derived from user input, file name or owner id
   * (behaviour 1). `prefix` groups objects by kind (`documents`, `pdf`), never by owner.
   */
  newKey(prefix?: string): string;
  sha256(value: Uint8Array): string;
}

export function createStorage(config: Config, crypto: Crypto): Storage {
  const storage = config.storage;
  const newKey = (prefix?: string): string => {
    if (prefix !== undefined && !/^[a-z][a-z0-9_-]{0,30}$/.test(prefix)) throw new Error("malformed object key prefix");
    const random = crypto.randomToken(32);
    return prefix === undefined ? random : `${prefix}/${random}`;
  };
  if (storage.driver === "fs") {
    const store = createFsObjectStore(storage.root, config.http.publicOrigin, crypto);
    return { store, routes: [fsDownloadRoute(store)], newKey, sha256: crypto.sha256 };
  }
  const store = createS3ObjectStore({
    endpoint: storage.endpoint,
    region: storage.region,
    bucket: storage.bucket,
    accessKeyId: storage.accessKeyId,
    secretAccessKey: storage.secretAccessKey.reveal(),
  });
  return { store, routes: [], newKey, sha256: crypto.sha256 };
}
