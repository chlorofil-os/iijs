// CAT-01 behaviour 5: the class schema uses the published card and guideline for the same controls
// as a device preview. Built once per (TAR-04 bundle tag, slug); the constant option lists answer
// when no card or guideline is in force.
import { capabilityView, effectiveCapability, optionsFor, type TariffBundle, ENGINE_VERSION, getCapability, toClassSchema } from "@calc-v2/calc-core";
import type { ClassSchema, OptionLists, VehicleClass } from "@calc-v2/calc-core";
import { etagOf } from "../../platform/http/index.js";

/** reference-lists.md §8. */
export const DEFAULT_OPTION_LISTS: OptionLists = Object.freeze({
  ncbPercents: ["0", "20", "25", "35", "45", "50"],
  loadingPercents: ["0", "10", "15", "20", "25"],
  discountPercentRange: { min: "0", max: "100" },
  voluntaryDeductibles: ["0", "500", "750", "1000", "1500", "3000"],
  passengerCoverAmounts: ["100000", "200000"],
}) as OptionLists;

export interface ClassSchemaEntry { schema: ClassSchema; etag: string }

const cache = new Map<VehicleClass, ClassSchemaEntry>();

/**
 * The schema of a class from the constant option lists and its ETag (engine version, slug); the
 * caller has checked the slug (`isVehicleClass`).
 */
export function getClassSchema(slug: VehicleClass): ClassSchemaEntry {
  const hit = cache.get(slug);
  if (hit !== undefined) return hit;
  const lists: OptionLists = {
    ...DEFAULT_OPTION_LISTS,
    ncbPercents: [...DEFAULT_OPTION_LISTS.ncbPercents],
    loadingPercents: [...DEFAULT_OPTION_LISTS.loadingPercents],
    discountPercentRange: { ...DEFAULT_OPTION_LISTS.discountPercentRange },
    voluntaryDeductibles: [...DEFAULT_OPTION_LISTS.voluntaryDeductibles],
    passengerCoverAmounts: [...DEFAULT_OPTION_LISTS.passengerCoverAmounts],
  };
  const entry = { schema: toClassSchema(getCapability(slug), lists), etag: etagOf(`${ENGINE_VERSION}\u0001${slug}`) };
  cache.set(slug, entry);
  return entry;
}

/** The schema of a class from a published bundle; the ETag covers engine version, slug and bundle tag. */
export function bundleClassSchema(slug: VehicleClass, bundle: TariffBundle, tag: string): ClassSchemaEntry {
  const capability = effectiveCapability(slug, capabilityView(bundle.guideline));
  const schema = toClassSchema(capability, optionsFor(bundle, slug));
  return { schema, etag: etagOf(JSON.stringify([ENGINE_VERSION, slug, tag])) };
}

/**
 * The published tariff as the schema endpoint reads it. AP-00 hands in TAR-04 here, so CAT-01 does
 * not import it (behaviour 6). `on` is an IST date; the port defaults to today in IST.
 */
export interface PublishedOptions {
  /** The TAR-04 bundle tag on the date (a cheap read of checksums); `undefined` when no card or guideline is in force. */
  tagOn(on?: string): Promise<string | undefined>;
  /** The parsed bundle and its tag; `undefined` when no card or guideline is in force. */
  bundleOn(on?: string): Promise<{ tag: string; bundle: TariffBundle } | undefined>;
}

/** Bundle tags kept per process: today, a tag being replaced, and a few dates asked with `on`. */
const MAX_TAGS = 4;

interface Tagged {
  loaded: Promise<{ tag: string; bundle: TariffBundle } | undefined>;
  schemas: Map<VehicleClass, ClassSchemaEntry>;
}

/**
 * The schema endpoint's source: one bundle build per tag, shared by every class, and one schema per
 * (tag, slug). A request whose tag has not changed neither rebuilds nor re-parses the bundle.
 */
export function classSchemas(published: PublishedOptions | undefined) {
  const tagged = new Map<string, Tagged>();

  function remember(tag: string, entry: Tagged): void {
    tagged.delete(tag);
    tagged.set(tag, entry);
    while (tagged.size > MAX_TAGS) {
      const oldest = tagged.keys().next().value;
      if (oldest === undefined) break;
      tagged.delete(oldest);
    }
  }

  function forget(tag: string, entry: Tagged): void {
    if (tagged.get(tag) === entry) tagged.delete(tag);
  }

  return async function classSchemaOn(slug: VehicleClass, on?: string): Promise<ClassSchemaEntry> {
    if (published === undefined) return getClassSchema(slug);
    const tag = await published.tagOn(on);
    if (tag === undefined) return getClassSchema(slug);
    let entry = tagged.get(tag);
    if (entry === undefined) {
      const created: Tagged = { loaded: published.bundleOn(on), schemas: new Map() };
      void created.loaded.catch(() => forget(tag, created));
      remember(tag, created);
      entry = created;
    } else {
      remember(tag, entry);
    }
    const hit = entry.schemas.get(slug);
    if (hit !== undefined) return hit;
    const loaded = await entry.loaded;
    if (loaded === undefined) {
      // The card or guideline went out of force between the two reads.
      forget(tag, entry);
      return getClassSchema(slug);
    }
    if (loaded.tag !== tag) {
      // A publish landed between the two reads: keep the build under the tag it really has.
      forget(tag, entry);
      const fresh: Tagged = tagged.get(loaded.tag) ?? { loaded: Promise.resolve(loaded), schemas: new Map() };
      remember(loaded.tag, fresh);
      entry = fresh;
    }
    const built = entry.schemas.get(slug) ?? bundleClassSchema(slug, loaded.bundle, loaded.tag);
    entry.schemas.set(slug, built);
    return built;
  };
}
