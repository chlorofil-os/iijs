// CC-03 tariff: band, age-slab, own-damage and third-party lookups (specs/15 "## CC-03" behaviour 1 to 4;
// doc 03 §7, doc 05 §4, M-4). The only code that reads rates and amounts from a card.
import { ageToYears } from "../domain/index.js";
import type { Money, Percent, Powertrain, VehicleAge, VehicleClass, Zone } from "../domain/index.js";
import { MissingTariffError, TariffFormatError } from "./errors.js";
import { joinKey, toThousandths } from "./rate-card.js";
import type { Band, OwnDamageRate, RateCard, ThirdPartyAmount } from "./rate-card.js";

/** The dimension that does not apply (behaviour 3); also the powertrain of a cell with no fuel split. */
const NOT_APPLICABLE = "-";

interface BandEdge {
  readonly bandCode: string;
  readonly lower: bigint;
  readonly upper?: bigint;
}

interface CardIndex {
  /** (class, band kind) → bands in ascending order of their lower edge. */
  readonly bands: Map<string, BandEdge[]>;
  /** Primary key of tariff.own_damage_rates → row. */
  readonly ownDamageRates: Map<string, OwnDamageRate>;
  /** Primary key of tariff.third_party_amounts → row. */
  readonly thirdPartyAmounts: Map<string, ThirdPartyAmount>;
}

// Built once per card, on its first lookup; a card is frozen, so its index never goes stale.
const indexes = new WeakMap<RateCard, CardIndex>();

function edge(card: RateCard, band: Band, text: string): bigint {
  const thousandths = toThousandths(text);
  if (thousandths === null) {
    throw new TariffFormatError(
      `rate card ${card.rateCardCode}: band ${band.vehicleClass}/${band.bandKind}/${band.bandCode}: bound is not a decimal string with at most 3 dp`,
    );
  }
  return thousandths;
}

function buildIndex(card: RateCard): CardIndex {
  const bands = new Map<string, BandEdge[]>();
  for (const band of card.bands) {
    const key = joinKey(band.vehicleClass, band.bandKind);
    const lower = edge(card, band, band.lower);
    const entry: BandEdge =
      band.upper === undefined
        ? { bandCode: band.bandCode, lower }
        : { bandCode: band.bandCode, lower, upper: edge(card, band, band.upper) };
    const list = bands.get(key);
    if (list === undefined) bands.set(key, [entry]);
    else list.push(entry);
  }
  for (const list of bands.values()) {
    list.sort((a, b) => (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0));
  }

  const ownDamageRates = new Map<string, OwnDamageRate>();
  for (const row of card.ownDamageRates) {
    ownDamageRates.set(
      joinKey(row.vehicleClass, row.zone, row.powertrain, row.subclass, row.ageSlab, row.bandCode),
      row,
    );
  }

  const thirdPartyAmounts = new Map<string, ThirdPartyAmount>();
  for (const row of card.thirdPartyAmounts) {
    thirdPartyAmounts.set(
      joinKey(row.vehicleClass, row.component, row.powertrain, row.subclass, row.bandCode, row.tenureYears),
      row,
    );
  }

  return { bands, ownDamageRates, thirdPartyAmounts };
}

function indexOf(card: RateCard): CardIndex {
  let index = indexes.get(card);
  if (index === undefined) {
    index = buildIndex(card);
    indexes.set(card, index);
  }
  return index;
}

function bandsOf(card: RateCard, cls: VehicleClass, kind: Band["bandKind"]): BandEdge[] {
  const list = indexOf(card).bands.get(joinKey(cls, kind));
  if (list === undefined || list.length === 0) {
    throw new MissingTariffError(`rate card ${card.rateCardCode}: no ${kind} bands for ${cls}`);
  }
  return list;
}

/** `lower < value ≤ upper`: the tariff wording "exceeding … not exceeding" (doc 03 §7; M-4). */
function isExceedingKind(kind: Band["bandKind"]): boolean {
  return kind === "engine_capacity" || kind === "power_output" || kind === "gross_vehicle_weight";
}

/**
 * The code of the band that holds `value` (a decimal string in the unit of the band kind).
 * Engine capacity, power output and gross vehicle weight: `lower < value ≤ upper`. Age and seating capacity:
 * `lower ≤ value < upper` (M-4; migration 0004). `upper` absent = open ended.
 * Throws MissingTariffError when no band holds the value, RangeError when `value` is not a decimal string
 * with at most 3 dp (a programming error: request input is validated in CC-06).
 */
export function resolveBand(card: RateCard, cls: VehicleClass, kind: Band["bandKind"], value: string): string {
  const measured = toThousandths(value);
  if (measured === null) {
    throw new RangeError(`resolveBand: not a decimal string with at most 3 dp: ${JSON.stringify(value)}`);
  }
  const exceeding = isExceedingKind(kind);
  for (const band of bandsOf(card, cls, kind)) {
    const aboveLower = exceeding ? band.lower < measured : band.lower <= measured;
    const withinUpper = band.upper === undefined || (exceeding ? measured <= band.upper : measured < band.upper);
    if (aboveLower && withinUpper) return band.bandCode;
  }
  throw new MissingTariffError(`rate card ${card.rateCardCode}: no ${kind} band for ${cls} holds ${value}`);
}

/**
 * The age slab of a vehicle age (whole years, rounded up): `new` is in the first slab, `over10` in the last,
 * and n years in the slab with `lower ≤ n < upper`. Throws MissingTariffError when the class has no age band
 * or none holds the age.
 */
export function resolveAgeSlab(card: RateCard, cls: VehicleClass, age: VehicleAge): string {
  const years = ageToYears(age);
  if (age === "new" || age === "over10") {
    const slabs = bandsOf(card, cls, "age");
    const slab = age === "new" ? slabs[0] : slabs[slabs.length - 1];
    if (slab !== undefined) return slab.bandCode;
  }
  return resolveBand(card, cls, "age", String(years));
}

/** The exact powertrain first, then the cell with no fuel split (behaviour 4). */
function powertrainOrder(powertrain: Powertrain): Powertrain[] {
  return powertrain === NOT_APPLICABLE ? [NOT_APPLICABLE] : [powertrain, NOT_APPLICABLE];
}

/**
 * The own-damage rate of a cell. `subclass`, `ageSlab` and `band` are "-" when the class has none.
 * Throws MissingTariffError when the card has no row for the cell; never returns a zero for a missing rate.
 */
export function lookupOwnDamageRate(
  card: RateCard,
  key: { cls: VehicleClass; zone: Zone; powertrain: Powertrain; subclass: string; ageSlab: string; band: string },
): { rate: Percent; isReviewRequired: boolean } {
  const rates = indexOf(card).ownDamageRates;
  for (const powertrain of powertrainOrder(key.powertrain)) {
    const row = rates.get(joinKey(key.cls, key.zone, powertrain, key.subclass, key.ageSlab, key.band));
    if (row !== undefined) return Object.freeze({ rate: row.rate, isReviewRequired: row.isReviewRequired });
  }
  throw new MissingTariffError(
    `rate card ${card.rateCardCode}: no own-damage rate for class ${key.cls}, zone ${key.zone}, powertrain ${key.powertrain}, subclass ${key.subclass}, age slab ${key.ageSlab}, band ${key.band}`,
  );
}

/**
 * The third-party amount of a cell. `subclass` and `band` are "-" when the class has none.
 * Throws MissingTariffError when the card has no row for the cell; never returns a zero for a missing amount.
 */
export function lookupThirdPartyAmount(
  card: RateCard,
  key: {
    cls: VehicleClass;
    component: string;
    powertrain: Powertrain;
    subclass: string;
    band: string;
    tenureYears: number;
  },
): { amount: Money; isReviewRequired: boolean } {
  const amounts = indexOf(card).thirdPartyAmounts;
  for (const powertrain of powertrainOrder(key.powertrain)) {
    const row = amounts.get(
      joinKey(key.cls, key.component, powertrain, key.subclass, key.band, key.tenureYears),
    );
    if (row !== undefined) return Object.freeze({ amount: row.amount, isReviewRequired: row.isReviewRequired });
  }
  throw new MissingTariffError(
    `rate card ${card.rateCardCode}: no third-party amount for class ${key.cls}, component ${key.component}, powertrain ${key.powertrain}, subclass ${key.subclass}, band ${key.band}, tenure ${key.tenureYears}`,
  );
}
