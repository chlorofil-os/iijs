// AP-09 storage, the in-memory adapter (specs/16 AP-09 LLD files: for tests, and the contract
// test run against every adapter). Never selected by config.
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { integrityCheck } from "./integrity.js";
import { checkKey, checkTtl, StorageError } from "./types.js";
import type { ObjectMeta, ObjectStore, SignedUrl } from "./types.js";

export interface MemoryObjectStore extends ObjectStore {
  /** Resolves a URL of signedGetUrl as the store would: the bytes, or undefined when expired or unknown. */
  fetchSigned(url: string, now?: Date): Buffer | undefined;
}

export function createMemoryObjectStore(): MemoryObjectStore {
  const objects = new Map<string, { bytes: Buffer; meta: ObjectMeta }>();
  const signed = new Map<string, { key: string; expiresAt: number }>();
  let counter = 0;

  return {
    async put(key: string, body: Readable, meta: ObjectMeta): Promise<void> {
      checkKey(key);
      const bytes = await buffer(body.pipe(integrityCheck(meta)));
      objects.set(key, { bytes, meta });
    },
    async get(key: string): Promise<Readable> {
      checkKey(key);
      const object = objects.get(key);
      if (object === undefined) throw new StorageError("not_found", "object not found");
      return Readable.from([object.bytes]);
    },
    async signedGetUrl(key: string, ttlSeconds: number): Promise<SignedUrl> {
      checkKey(key);
      checkTtl(ttlSeconds);
      const expiresAt = Date.now() + ttlSeconds * 1000;
      counter += 1;
      const url = `memory://signed/${counter}`;
      signed.set(url, { key, expiresAt });
      return { url, expiresAt: new Date(expiresAt).toISOString() };
    },
    async delete(key: string): Promise<void> {
      checkKey(key);
      objects.delete(key);
    },
    fetchSigned(url: string, now: Date = new Date()): Buffer | undefined {
      const entry = signed.get(url);
      if (entry === undefined || entry.expiresAt <= now.getTime()) return undefined;
      return objects.get(entry.key)?.bytes;
    },
  };
}
