// AP-09 storage: checks the bytes of a put against the size and SHA-256 the caller declared
// (AP-10 computed them from the upload). An integrity check, not a secret: node:crypto's hash is
// used directly for streaming. (confirm: AP-06 exposes a one-shot sha256 only)
import { createHash } from "node:crypto";
import { Transform } from "node:stream";
import type { TransformCallback } from "node:stream";
import { StorageError } from "./types.js";
import type { ObjectMeta } from "./types.js";

/** Passes the bytes through; fails the stream when they exceed the size, and at the end when size or hash differ. */
export function integrityCheck(meta: ObjectMeta): Transform {
  const hash = createHash("sha256");
  let seen = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
      seen += chunk.length;
      if (seen > meta.sizeBytes) {
        callback(new StorageError("integrity", "object larger than declared"));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
    flush(callback: TransformCallback) {
      if (seen !== meta.sizeBytes) {
        callback(new StorageError("integrity", "object size differs from declared"));
        return;
      }
      if (hash.digest("hex") !== meta.sha256.toLowerCase()) {
        callback(new StorageError("integrity", "object SHA-256 differs from declared"));
        return;
      }
      callback();
    },
  });
}
