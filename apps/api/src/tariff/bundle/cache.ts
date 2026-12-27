// TAR-04 process cache and service (specs/17 "## TAR-04" behaviours 1, 5, 6 and 9).
import type { InsurerOverrideCard, RateCard, RegulatoryGuideline, RoundingPolicyCode, TariffBundle } from "@calc-v2/calc-core";
import type { Database } from "../../platform/db/index.js";
import type { DomainEventName, Events } from "../../platform/events/index.js";
import { isoDate, problem } from "../../platform/http/index.js";
import { logger, type Logger } from "../../platform/observability/index.js";
import { todayIst as today } from "../card-lifecycle/index.js";
import { publishedTag, resolveBundle, type PublishedBundle } from "./resolver.js";

export { today };

/** The tariff in force on one IST date, as calc-core documents (LLD `ResolvedBundle`). */
export interface ResolvedBundle {
  /** IST date YYYY-MM-DD. */
  on: string;
  /** CC-03. */
  rateCard: RateCard;
  /** CC-04. */
  guideline: RegulatoryGuideline;
  /** By insurer id, only those valid on `on` (behaviour 4). */
  insurerOverrides: Readonly<Record<string, InsurerOverrideCard>>;
  /** The bundle tag (behaviour 7). */
  etag: string;
  // (confirm) Not in the LLD's interface: the card and override settings the engine takes beside the documents
  // (CC-10 `TariffBundle`, doc 06 `TariffBundle`), so `bundleFor` can hand them on.
  ncbTransferEnabled: boolean;
  rateCardRounding: RoundingPolicyCode;
  insurerRounding: Readonly<Record<string, RoundingPolicyCode>>;
}

/** One cache entry: the bundle as calc-core takes it and as `GET /tariff/bundle` serves it. */
export interface BuiltBundle {
  resolved: ResolvedBundle;
  document: PublishedBundle["body"];
}

/** How long an entry is served before its checksums are re-read (behaviour 6 backstop). (confirm: the age) */
export const BUNDLE_MAX_AGE_MS = 3000;
/** Dates kept per process, least recently used out first (behaviour 5). (confirm: the size) */
export const BUNDLE_DATES = 8;

export interface BundleCacheOptions {
  /** Builds the entry of a date (one read-only system transaction in production). */
  load(on: string): Promise<BuiltBundle>;
  /** The tag of the published checksums on the date, from the headers only; undefined when nothing is in force. */
  tagOf(on: string): Promise<string | undefined>;
  maxAgeMs?: number;
  maxDates?: number;
  now?: () => number;
}

export interface BundleCache {
  get(on: string): Promise<BuiltBundle>;
  invalidate(): void;
}

/**
 * Behaviours 5 and 6: entries keyed by `on`, immutable, shared by concurrent callers; a failed build is not kept.
 * An entry older than `maxAgeMs` is checked against the published checksums and rebuilt only when they changed.
 */
export function createBundleCache(options: BundleCacheOptions): BundleCache {
  const maxAgeMs = options.maxAgeMs ?? BUNDLE_MAX_AGE_MS;
  const maxDates = options.maxDates ?? BUNDLE_DATES;
  const now = options.now ?? Date.now;
  const entries = new Map<string, { at: number; value: Promise<BuiltBundle> }>();

  async function revalidate(on: string, stale: Promise<BuiltBundle>): Promise<BuiltBundle> {
    const [built, tag] = await Promise.all([stale, options.tagOf(on)]);
    return tag === built.resolved.etag ? built : options.load(on);
  }

  return {
    get(on) {
      const at = now();
      const hit = entries.get(on);
      entries.delete(on);
      if (hit !== undefined && at - hit.at < maxAgeMs) {
        entries.set(on, hit);
        return hit.value;
      }
      const value = hit === undefined ? options.load(on) : revalidate(on, hit.value);
      const entry = { at, value };
      entries.set(on, entry);
      while (entries.size > maxDates) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      void value.catch(() => { if (entries.get(on) === entry) entries.delete(on); });
      return value;
    },
    invalidate() {
      entries.clear();
    },
  };
}

/** Builds the immutable entry from the resolver's result. */
export function builtBundle(on: string, bundle: PublishedBundle): BuiltBundle {
  const { body, parsed, tag } = bundle;
  const resolved: ResolvedBundle = Object.freeze({
    on, rateCard: parsed.rateCard, guideline: parsed.guideline, insurerOverrides: Object.freeze({ ...parsed.insurerOverrides }),
    etag: tag, ncbTransferEnabled: body.ncb_transfer_enabled, rateCardRounding: body.rate_card_rounding,
    insurerRounding: Object.freeze({ ...body.insurer_rounding }),
  });
  return Object.freeze({ resolved, document: Object.freeze(body) });
}

/** Behaviour 1: an IST calendar date; absent means today in IST, computed here (never from the database). */
export function bundleDate(on: string | undefined): string {
  if (on === undefined) return today();
  if (!isoDate.safeParse(on).success) throw problem("validation_failed", { errors: { on: ["Expected a date YYYY-MM-DD"] } });
  return on;
}

/** Behaviour 9: the CC-10 input for one insurer, or the base tariff without one. */
export function tariffBundleOf(resolved: ResolvedBundle, insurerId?: string): TariffBundle {
  const override = insurerId !== undefined && Object.hasOwn(resolved.insurerOverrides, insurerId)
    ? resolved.insurerOverrides[insurerId] : undefined;
  const rounding = override !== undefined && insurerId !== undefined && Object.hasOwn(resolved.insurerRounding, insurerId)
    ? resolved.insurerRounding[insurerId] : undefined;
  return {
    rateCard: resolved.rateCard, guideline: resolved.guideline,
    ...(override === undefined ? {} : { insurerOverride: override }),
    ncbTransferEnabled: resolved.ncbTransferEnabled, rateCardRounding: resolved.rateCardRounding,
    ...(rounding === undefined ? {} : { insurerRounding: rounding }),
  };
}

/** The NOTIFY channel of migration 0058: a committed write to the headers the bundle is resolved from. */
export const TARIFF_CHANGE_CHANNEL = "tariff_change";

/** The three publish events that change what is in force (doc 14 §5). */
export const PUBLISH_EVENTS = ["RateCardPublished", "GuidelinePublished", "InsurerOverridePublished"] as const satisfies readonly DomainEventName[];

export interface BundleService {
  getBundle(on?: string): Promise<ResolvedBundle>;
  bundleFor(on: string, insurerId?: string): Promise<TariffBundle>;
  bundleEtag(on: string): Promise<string>;
  invalidate(): void;
}

export interface BundleDeps {
  db: Database;
  /** When given, the three publish events call `invalidate()` (behaviour 6). */
  events?: Events;
  log?: Logger;
  cache?: Omit<BundleCacheOptions, "load" | "tagOf">;
}

/** The service and the cache it reads, for `routes.ts`. */
export function createBundleService(deps: BundleDeps): { service: BundleService; cache: BundleCache } {
  const log = deps.log ?? logger;
  // Behaviour 2: as the `system` actor; only published rows are read. (confirm) The transaction is not switched to
  // READ ONLY: a call nested in a caller's transaction would make the caller's transaction read-only too.
  const cache = createBundleCache({
    ...deps.cache,
    load: async on => builtBundle(on, await deps.db.withTransaction({ kind: "system" }, tx => resolveBundle(tx, on, log))),
    tagOf: on => deps.db.withTransaction({ kind: "system" }, tx => publishedTag(tx, on)),
  });
  const service: BundleService = {
    getBundle: async on => (await cache.get(bundleDate(on))).resolved,
    bundleFor: async (on, insurerId) => tariffBundleOf((await cache.get(bundleDate(on))).resolved, insurerId),
    bundleEtag: async on => (await cache.get(bundleDate(on))).resolved.etag,
    invalidate: () => cache.invalidate(),
  };
  // Behaviour 6: every process drops its cache on NOTIFY tariff_change, sent at the commit of any write to the
  // headers the bundle is resolved from (migration 0058), so a change published through one process is in force in
  // all of them at once. The publish events still drop the cache of the process that runs their job, and the
  // max-age re-check stays as the backstop when no connection listens.
  deps.db.listen?.(TARIFF_CHANGE_CHANNEL, () => service.invalidate());
  for (const name of PUBLISH_EVENTS) {
    deps.events?.subscribe(name, "TAR-04.invalidate", async () => service.invalidate());
  }
  return { service, cache };
}

/** How long a node trusts a tag it read before re-reading the published checksums (behaviour 6). */
export const TAG_MAX_AGE_MS = 3000;
const TAG_DATES = 16;

/**
 * A per-process memo of `publishedTag` by date (CAT-01 `PublishedOptions.tagOn`): each date's headers are re-read
 * at most every `maxAgeMs`, and concurrent callers share one read. A failed read is not kept. NOTIFY tariff_change
 * empties it (behaviour 6), so a new tag is seen at once.
 */
export function publishedTags(db: Database, maxAgeMs = TAG_MAX_AGE_MS, now: () => number = Date.now) {
  const entries = new Map<string, { at: number; tag: Promise<string | undefined> }>();
  db.listen?.(TARIFF_CHANGE_CHANNEL, () => entries.clear());
  return (on: string): Promise<string | undefined> => {
    const at = now();
    const hit = entries.get(on);
    if (hit !== undefined && at - hit.at < maxAgeMs) return hit.tag;
    const tag = db.withTransaction({ kind: "system" }, tx => publishedTag(tx, on));
    entries.delete(on);
    entries.set(on, { at, tag });
    while (entries.size > TAG_DATES) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
    void tag.catch(() => { if (entries.get(on)?.tag === tag) entries.delete(on); });
    return tag;
  };
}
