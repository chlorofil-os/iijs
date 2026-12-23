// WEB-03 tariff-cache (specs/19 "## WEB-03" behaviour 2, 3): the in-memory registry. Bundles are
// parsed once (CC-03 `parseRateCard`, CC-04 `parseGuideline`, `parseInsurerOverride`) and kept by
// their IST as-of date, so a card action reads them synchronously and `calculate` stays pure.
import {
  isRoundingPolicy,
  type RoundingPolicyCode,
  type InsurerOverrideCard,
  parseGuideline,
  parseInsurerOverride,
  parseRateCard,
  type RateCard,
  type RegulatoryGuideline,
  type TariffBundle,
} from "@calc-v2/calc-core";
import type { TariffBundle as TariffBundleDto } from "@calc-v2/domain-types";

/** One parsed bundle: the rate card, the guideline and the published insurer override cards. */
export interface RegistryEntry {
  readonly asOf: string;
  readonly etag: string;
  readonly fetchedAt: string;
  readonly rateCard: RateCard;
  readonly ncbTransferEnabled: boolean;
  readonly rateCardRounding: RoundingPolicyCode;
  readonly insurerRounding: ReadonlyMap<string, RoundingPolicyCode>;
  readonly guideline: RegulatoryGuideline;
  /** By insurer id. */
  readonly overrides: ReadonlyMap<string, InsurerOverrideCard>;
}

/** How many dates are kept in memory: today's and the one before (a session over midnight). */
const KEEP = 2;

const entries = new Map<string, RegistryEntry>();

/**
 * Parses a bundle as served. Throws the parser's error (TariffFormatError and the like) for a
 * malformed document; an override card that does not parse is left out, so one bad insurer card
 * does not take the base tariff down with it.
 */
export function parseBundle(dto: TariffBundleDto, meta: { asOf: string; etag: string; fetchedAt: string }): RegistryEntry {
  const rateCard = parseRateCard(dto.rate_card);
  const guideline = parseGuideline(dto.guideline);
  const overrides = new Map<string, InsurerOverrideCard>();
  for (const [insurerId, json] of Object.entries(dto.insurer_overrides)) {
    try {
      const card = parseInsurerOverride(json);
      overrides.set(card.insurerId === "" ? insurerId : card.insurerId, card);
    } catch (error) {
      console.warn(`calc-v2: the override card of insurer ${insurerId} could not be read; its quotes use the base tariff.`, error);
    }
  }
  // An older cached bundle has neither options field. New options must be valid.
  const rateCardRounding = dto.rate_card_rounding ?? "LINE_HALF_UP";
  if (!isRoundingPolicy(rateCardRounding)) throw new Error("Unknown rate-card rounding policy");
  const insurerRounding = new Map<string, RoundingPolicyCode>();
  for (const [insurer, rounding] of Object.entries(dto.insurer_rounding ?? {})) {
    if (!isRoundingPolicy(rounding)) throw new Error("Unknown insurer rounding policy");
    if (overrides.has(insurer)) insurerRounding.set(insurer, rounding);
  }
  return { ...meta, rateCard, guideline, overrides, ncbTransferEnabled: dto.ncb_transfer_enabled === true,
    rateCardRounding, insurerRounding };
}

/** Keeps `entry` under its as-of date; older dates beyond the last KEEP are dropped. */
export function putEntry(entry: RegistryEntry): void {
  entries.set(entry.asOf, entry);
  const dates = [...entries.keys()].sort();
  for (const date of dates.slice(0, Math.max(0, dates.length - KEEP))) entries.delete(date);
}

/** The entry of `asOf`, if loaded. */
export function entryOn(asOf: string): RegistryEntry | undefined {
  return entries.get(asOf);
}

/** The entry of the latest date loaded, if any. */
export function latestEntry(): RegistryEntry | undefined {
  const dates = [...entries.keys()].sort();
  const last = dates[dates.length - 1];
  return last === undefined ? undefined : entries.get(last);
}

/** A copy of `entry` with a new fetch time (after a `304`). */
export function touchEntry(entry: RegistryEntry, fetchedAt: string): RegistryEntry {
  const next = { ...entry, fetchedAt };
  entries.set(entry.asOf, next);
  return next;
}

/**
 * The calc-core bundle of `entry` for a quote with `insurerId` (behaviour 3): the rate card, the
 * guideline and that insurer's override card when one is published; otherwise the base tariff,
 * so the result is badged `base_tariff` by `calculate`.
 */
export function bundleOf(entry: RegistryEntry, insurerId?: string): TariffBundle {
  const override = insurerId === undefined ? undefined : entry.overrides.get(insurerId);
  const insurerRounding = override && entry.insurerRounding.get(override.insurerId);
  return {
    rateCard: entry.rateCard,
    ncbTransferEnabled: entry.ncbTransferEnabled,
    rateCardRounding: entry.rateCardRounding,
    ...(insurerRounding ? { insurerRounding } : {}),
    guideline: entry.guideline,
    ...(override === undefined ? {} : { insurerOverride: override }),
  };
}
