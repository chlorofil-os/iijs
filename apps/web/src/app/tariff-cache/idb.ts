// WEB-03 tariff-cache (specs/19 "## WEB-03" behaviour 1, 6): the IndexedDB store `tariff-bundle`.
// It holds the last bundle the server sent, as sent, with its ETag; published tariff data only, no
// PII. A browser without IndexedDB (or one that refuses it, e.g. a private window) just has no
// cache: every function then resolves without one and never rejects.
import type { TariffBundle as TariffBundleDto } from "@calc-v2/domain-types";

/** One cached bundle (specs/19 WEB-03 LLD). */
export interface CachedBundle {
  /** The IST date the bundle was fetched for (`on`). */
  readonly asOf: string;
  readonly etag: string;
  readonly bundle: TariffBundleDto;
  /** ISO time of the fetch (or of the last `304`). */
  readonly fetchedAt: string;
}

const DB_NAME = "calc-v2";
const DB_VERSION = 1;
const STORE = "tariff-bundle";
/** One record: the bundle of the latest date fetched. */
const KEY = "current";

let opening: Promise<IDBDatabase | undefined> | undefined;

function open(): Promise<IDBDatabase | undefined> {
  opening ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(undefined);
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(undefined);
      return;
    }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
    request.onblocked = () => resolve(undefined);
  });
  return opening;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isCached(value: unknown): value is CachedBundle {
  return (
    isRecord(value) &&
    typeof value["asOf"] === "string" &&
    typeof value["etag"] === "string" &&
    typeof value["fetchedAt"] === "string" &&
    isRecord(value["bundle"])
  );
}

/** The cached bundle, or undefined (none, unreadable, or no IndexedDB). */
export async function readCached(): Promise<CachedBundle | undefined> {
  const db = await open();
  if (db === undefined) return undefined;
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
      request.onsuccess = () => resolve(isCached(request.result) ? request.result : undefined);
      request.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

/** Replaces the cached bundle; false when it could not be stored (the app goes on without it). */
export async function writeCached(entry: CachedBundle): Promise<boolean> {
  const db = await open();
  if (db === undefined) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(entry, KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}
