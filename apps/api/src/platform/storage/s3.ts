// AP-09 storage, the `s3` driver: any S3-compatible bucket (AWS S3 in an India region, or MinIO
// and similar with S3_ENDPOINT). The bucket is private: objects are written without an ACL, and
// nothing here lists the bucket. Versioning, the private policy and the India data region are
// bucket settings made at installation (OPS), not code (behaviour 2 and 4).
//
// Dependency: @aws-sdk/client-s3 and @aws-sdk/s3-request-presigner, the reference S3 client and
// SigV4 presigner; a hand-rolled SigV4 would be security code of our own. (confirm, doc 13 §7)
import {
  DeleteObjectCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Readable } from "node:stream";
import { integrityCheck } from "./integrity.js";
import { checkKey, checkTtl, contentDisposition, StorageError } from "./types.js";
import type { ObjectMeta, ObjectStore, SignedUrl } from "./types.js";

export interface S3StoreConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

function mapError(error: unknown, action: string): StorageError {
  if (error instanceof StorageError) return error;
  if (error instanceof NoSuchKey) return new StorageError("not_found", "object not found", { cause: error });
  if (error instanceof S3ServiceException) {
    if (error.name === "NotFound" || error.$metadata.httpStatusCode === 404) {
      return new StorageError("not_found", "object not found", { cause: error });
    }
    const status = error.$metadata.httpStatusCode ?? 0;
    if (status === 503 || status === 500 || error.$retryable !== undefined) {
      return new StorageError("unavailable", `storage ${action} failed`, { cause: error });
    }
    return new StorageError("internal", `storage ${action} failed`, { cause: error });
  }
  // Network failures (no response) are availability problems.
  return new StorageError("unavailable", `storage ${action} failed`, { cause: error });
}

export function createS3ObjectStore(config: S3StoreConfig): ObjectStore {
  const client = new S3Client({
    region: config.region,
    ...(config.endpoint === undefined ? {} : { endpoint: config.endpoint, forcePathStyle: true }),
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // The SHA-256 the caller declared is sent as the checksum; no second checksum is computed
    // over the stream (S3-compatible stores differ in their support of the newer defaults).
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  async function put(key: string, body: Readable, meta: ObjectMeta): Promise<void> {
    checkKey(key);
    const checked = body.pipe(integrityCheck(meta));
    body.once("error", (error) => checked.destroy(error));
    // The SDK pipes the body into the request without watching it for errors: a failed integrity
    // check (or source) would leave the request waiting for bytes. Abort it and report the cause.
    const abort = new AbortController();
    let streamError: unknown;
    checked.once("error", (error) => {
      streamError = error;
      abort.abort();
    });
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: checked,
          ContentLength: meta.sizeBytes,
          ContentType: meta.mediaType,
          // The store recomputes it and refuses the object when it differs.
          ChecksumSHA256: Buffer.from(meta.sha256, "hex").toString("base64"),
          ServerSideEncryption: config.endpoint === undefined ? "AES256" : undefined, // (confirm: SSE-S3 on AWS)
        }),
        { abortSignal: abort.signal },
      );
    } catch (error) {
      if (streamError instanceof StorageError) throw streamError;
      if (streamError !== undefined) throw new StorageError("internal", "storage write failed", { cause: streamError });
      throw mapError(error, "write");
    }
  }

  async function get(key: string): Promise<Readable> {
    checkKey(key);
    try {
      const response = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
      const stream = response.Body;
      if (stream === undefined) throw new StorageError("internal", "storage read returned no body");
      // In Node the SDK body is an IncomingMessage (a Readable) mixed with helpers.
      if (stream instanceof Readable) return stream;
      return Readable.fromWeb(stream.transformToWebStream() as Parameters<typeof Readable.fromWeb>[0]);
    } catch (error) {
      throw mapError(error, "read");
    }
  }

  async function signedGetUrl(key: string, ttlSeconds: number, downloadName?: string): Promise<SignedUrl> {
    checkKey(key);
    checkTtl(ttlSeconds);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    try {
      const url = await getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: key,
          ResponseCacheControl: "private, no-store",
          ...(downloadName === undefined ? {} : { ResponseContentDisposition: contentDisposition(downloadName) }),
        }),
        { expiresIn: ttlSeconds },
      );
      return { url, expiresAt: expiresAt.toISOString() };
    } catch (error) {
      throw mapError(error, "sign");
    }
  }

  async function remove(key: string): Promise<void> {
    checkKey(key);
    try {
      // With bucket versioning on this writes a delete marker; the noncurrent versions are
      // removed by the bucket's lifecycle rule. (confirm: lifecycle period for retention deletes)
      await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
    } catch (error) {
      throw mapError(error, "delete");
    }
  }

  return { put, get, signedGetUrl, delete: remove };
}
