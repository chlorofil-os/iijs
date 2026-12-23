// WEB-03 tariff-cache (specs/19 "## WEB-03"; doc 13 §4; doc 06 §3 `GET /tariff/bundle`; doc 03
// §12): the rate card, the guideline and the insurer override cards in memory before any card
// action runs, so `calculate` stays pure and synchronous. Start: the IndexedDB copy, then
// `GET /tariff/bundle?on=<IST today>` with `If-None-Match`; `304` keeps the copy, `200` replaces
// it. A bundle is valid for one IST date; when the date changes while the app is open the bundle is
// fetched again. A failed fetch with a usable cache is silent apart from the status (badge);
// without any bundle the calculator says "rates unavailable" and `calculate` refuses.
import type { TariffBundle } from "@calc-v2/calc-core";
import { api, NOT_MODIFIED, ProblemError } from "../api-client";
import { readCached, writeCached } from "./idb";
import { bundleOf, entryOn, latestEntry, parseBundle, putEntry, type RegistryEntry, touchEntry } from "./registry";

export type { CachedBundle } from "./idb";

/**
 * - `loading`: the first load has not finished and nothing is cached;
 * - `current`: the bundle of today, confirmed by the server;
 * - `cached`: a cached bundle, the server not reached (offline) or failing;
 * - `unavailable`: no bundle at all.
 */
export type BundleState = "loading" | "current" | "cached" | "unavailable";

export interface BundleStatus {
  readonly state: BundleState;
  /** The IST date of the bundle in use. */
  readonly asOf?: string;
  /** Today in IST. */
  readonly today: string;
  /** The bundle in use is of another day than today: the rates may be out of date (behaviour 4). */
  readonly outOfDate: boolean;
  /** Why the last fetch failed (WEB-02 problem), when it did. */
  readonly problem?: ProblemError;
}

/** How long the bundle request may take before the cache is used instead. */
const FETCH_TIMEOUT_MS = 10_000;
/** How often the IST date is checked while the app is open. */
const DATE_CHECK_MS = 60_000;

const IST_DATE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The IST calendar date of `now`, `YYYY-MM-DD` (the `on` of the bundle and the `asOf` of calculate). */
export function istToday(now: Date = new Date()): string {
  const parts = IST_DATE.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

let status: BundleStatus = { state: "loading", today: istToday(), outOfDate: false };
const listeners = new Set<(status: BundleStatus) => void>();

function setStatus(next: Omit<BundleStatus, "today" | "outOfDate">): void {
  const today = istToday();
  status = { ...next, today, outOfDate: next.asOf !== undefined && next.asOf !== today };
  for (const listener of listeners) {
    try {
      listener(status);
    } catch (error) {
      console.error("calc-v2: a tariff status listener failed.", error);
    }
  }
}

/** The current status of the bundle. */
export function getBundleStatus(): BundleStatus {
  return status;
}

/** Calls `listener` on every status change; returns the unsubscribe. */
export function onBundleStatus(listener: (status: BundleStatus) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The problem of a bundle that arrived but could not be read. */
function unreadable(cause: unknown): ProblemError {
  return new ProblemError(
    { status: 200, code: "invalid_bundle", title: "The tariff could not be read" },
    { cause },
  );
}

/** Loads the IndexedDB copy into the registry once, when nothing is in memory. */
async function warmFromCache(): Promise<void> {
  if (latestEntry() !== undefined) return;
  const cached = await readCached();
  if (cached === undefined) return;
  try {
    putEntry(parseBundle(cached.bundle, { asOf: cached.asOf, etag: cached.etag, fetchedAt: cached.fetchedAt }));
  } catch (error) {
    console.warn("calc-v2: the cached tariff could not be read; it is fetched again.", error);
  }
}

async function fetchBundle(asOf: string): Promise<void> {
  await warmFromCache();
  const held: RegistryEntry | undefined = entryOn(asOf);
  try {
    const response = await api.getIfChanged("/tariff/bundle", held?.etag, {
      query: { on: asOf },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const fetchedAt = new Date().toISOString();
    if (response.data === NOT_MODIFIED) {
      if (held !== undefined) {
        const entry = touchEntry(held, fetchedAt);
        setStatus({ state: "current", asOf });
        const cached = await readCached();
        if (cached !== undefined && cached.asOf === asOf) await writeCached({ ...cached, fetchedAt: entry.fetchedAt });
        return;
      }
      // A 304 for a copy this client does not hold cannot happen without an etag; treat it as no bundle.
      throw new ProblemError({ status: 304, code: "unexpected_not_modified", title: "Unexpected 304 Not Modified" });
    }
    const dto = response.data;
    const etag = response.etag ?? "";
    let entry: RegistryEntry;
    try {
      entry = parseBundle(dto, { asOf: dto.on || asOf, etag, fetchedAt });
    } catch (error) {
      throw unreadable(error);
    }
    putEntry(entry);
    setStatus({ state: "current", asOf: entry.asOf });
    await writeCached({ asOf: entry.asOf, etag, bundle: dto, fetchedAt });
  } catch (error) {
    const problem =
      error instanceof ProblemError
        ? error
        : new ProblemError({ status: 0, code: "network", title: "The server could not be reached" }, { cause: error });
    const fallback = latestEntry();
    if (fallback === undefined) setStatus({ state: "unavailable", problem });
    else setStatus({ state: "cached", asOf: fallback.asOf, problem });
  }
}

let inFlight: Promise<void> | undefined;
let watching = false;
let watchedDay = istToday();

/** Fetches again when the IST date has changed since the last check (behaviour 2). */
function checkDate(): void {
  const today = istToday();
  if (today === watchedDay) return;
  watchedDay = today;
  void refresh();
}

function watchDate(): void {
  if (watching || typeof window === "undefined") return;
  watching = true;
  window.setInterval(checkDate, DATE_CHECK_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") checkDate();
  });
  // Back online with an old or cached bundle: confirm it with the server.
  window.addEventListener("online", () => {
    if (status.state !== "current") void refresh();
  });
}

/**
 * Loads the bundle of `asOf` (default: today in IST): the cached copy first, then the server.
 * Called before the mount. Never rejects: a failure is the status (`cached` or `unavailable`).
 */
export function loadBundle(asOf?: string): Promise<void> {
  watchDate();
  const day = asOf ?? istToday();
  inFlight ??= fetchBundle(day).finally(() => {
    inFlight = undefined;
  });
  return inFlight;
}

/** Fetches today's bundle again (a new date, back online, the user's retry). */
export function refresh(): Promise<void> {
  return loadBundle(istToday());
}

/**
 * The bundle for a card action, synchronously (behaviour 3): today's, else the latest one held
 * (offline; the status says it may be out of date), with `insurerId`'s override card when one is
 * published, else the base tariff. Undefined when no bundle is held at all (behaviour 5).
 */
export function getBundle(insurerId?: string): TariffBundle | undefined {
  const entry = entryOn(istToday()) ?? latestEntry();
  return entry === undefined ? undefined : bundleOf(entry, insurerId);
}

/** The IST date of the bundle `getBundle` returns, if any. */
export function bundleDate(): string | undefined {
  return (entryOn(istToday()) ?? latestEntry())?.asOf;
}

/** The insurer ids that have a published override card in the bundle in use. */
export function insurersWithOverrides(): readonly string[] {
  const entry = entryOn(istToday()) ?? latestEntry();
  return entry === undefined ? [] : [...entry.overrides.keys()];
}
