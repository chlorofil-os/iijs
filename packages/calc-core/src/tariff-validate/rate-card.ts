// CC-11 tariff-validate: rate-card rules (specs/15 "## CC-11" behaviour — rate card; doc 03 §10; doc 09 §2).
// Findings are returned, never thrown. The checksum comparison is the caller's (it hashes CC-03 `canonicalise`).
import { allCapabilities } from "../capability/index.js";
import type { Capability } from "../capability/index.js";
import { fuelToPowertrain } from "../domain/index.js";
import type { Powertrain, VehicleClass } from "../domain/index.js";
import {
  MissingTariffError,
  buildParamBag,
  lookupOwnDamageRate,
  lookupThirdPartyAmount,
} from "../tariff/index.js";
import type { Band, OwnDamageRate, RateCard, ThirdPartyAmount } from "../tariff/index.js";
import { diffRateCards } from "./diff.js";
import { MISCD_TP_PARTS, OD_SUBCLASS_CLASSES, PARAMETER_PREFIXES, requiredKeys } from "./engine-keys.js";
import { Findings, keyText, plainDecimal, thousandths } from "./report.js";
import type { ValidationReport } from "./report.js";

const HUNDRED = 100_000n;
const NOT_APPLICABLE = "-";

function odKey(r: OwnDamageRate): string {
  return keyText(r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode);
}

function tpKey(r: ThirdPartyAmount): string {
  return keyText(r.vehicleClass, r.component, r.powertrain, r.subclass, r.bandCode, r.tenureYears);
}

function bandsOf(card: RateCard, cls: VehicleClass, kinds: ReadonlyArray<Band["bandKind"]>): Band[] {
  return card.bands
    .filter((b) => b.vehicleClass === cls && kinds.includes(b.bandKind))
    .sort((a, b) => Number((thousandths(a.lower) ?? 0n) - (thousandths(b.lower) ?? 0n)));
}

function hasOd(c: Capability): boolean {
  return c.variants.includes("comprehensive") || c.variants.includes("own_damage_only");
}

function hasTp(c: Capability): boolean {
  return c.variants.includes("comprehensive") || c.variants.includes("liability_only");
}

function powertrainsOf(c: Capability): Powertrain[] {
  return c.fuels.length === 0 ? [NOT_APPLICABLE] : [...new Set(c.fuels.map(fuelToPowertrain))];
}

function bandCodes(c: Capability): string[] {
  return c.band === null ? [NOT_APPLICABLE] : Array.from({ length: c.band.count }, (_, i) => String(i + 1));
}

// ---- types ----

function checkTypes(card: RateCard, f: Findings): void {
  const pct = (value: string) => {
    const t = thousandths(value);
    return t !== null && t >= 0n && t <= HUNDRED;
  };
  for (const r of card.ownDamageRates) {
    if (!pct(r.rate.toString())) f.error("types", "own_damage_rates", odKey(r), `rate ${r.rate.toString()} is not within 0..100`);
  }
  for (const r of card.thirdPartyAmounts) {
    if (r.amount.isNegative()) f.error("types", "third_party_amounts", tpKey(r), `amount ${r.amount.toString()} is negative`);
  }
  for (const b of card.bands) {
    const key = keyText(b.vehicleClass, b.bandKind, b.bandCode);
    const lower = thousandths(b.lower);
    const upper = b.upper === undefined ? undefined : thousandths(b.upper);
    if (lower === null || lower < 0n) f.error("types", "bands", key, `lower bound ${b.lower} is not a decimal ≥ 0`);
    if (upper === null) f.error("types", "bands", key, `upper bound ${String(b.upper)} is not a decimal`);
    else if (upper !== undefined && lower !== null && upper <= lower) {
      f.error("types", "bands", key, `upper bound ${String(b.upper)} is not above the lower bound ${b.lower}`);
    }
  }
  for (const p of card.parameters) {
    const key = keyText(p.vehicleClass, p.parameterKey);
    const t = thousandths(p.value);
    if (t === null) {
      f.error("types", "parameters", key, `value ${p.value} is not a decimal with at most 3 dp`);
      continue;
    }
    switch (p.unit) {
      case "rupees":
        if (t < 0n || t % 10n !== 0n) f.error("types", "parameters", key, `rupee value ${p.value} is not ≥ 0 with 2 dp`);
        break;
      case "percent":
        if (t < 0n || t > HUNDRED) f.error("types", "parameters", key, `percent value ${p.value} is not within 0..100`);
        break;
      case "count":
        if (t < 0n || t % 1000n !== 0n) f.error("types", "parameters", key, `count ${p.value} is not a whole number ≥ 0`);
        break;
      case "kg":
        if (t < 0n) f.error("types", "parameters", key, `weight ${p.value} is negative`);
        break;
    }
  }
  for (const r of card.taxRules) {
    if (!pct(r.rate.toString())) {
      f.error("types", "tax_rules", keyText(r.vehicleClass, r.premiumLineCode), `rate ${r.rate.toString()} is not within 0..100`);
    }
  }
}

// ---- references ----

function checkReferences(card: RateCard, f: Findings): void {
  const capabilities = new Map(allCapabilities().map((c) => [c.cls, c]));
  const codes = (cls: VehicleClass, kinds: ReadonlyArray<Band["bandKind"]>) =>
    new Set(bandsOf(card, cls, kinds).map((b) => b.bandCode));
  for (const r of card.ownDamageRates) {
    if (r.ageSlab !== NOT_APPLICABLE && !codes(r.vehicleClass, ["age"]).has(r.ageSlab)) {
      f.error("references", "own_damage_rates", odKey(r), `age slab ${r.ageSlab} is not an age band of ${r.vehicleClass}`);
    }
    if (r.bandCode !== NOT_APPLICABLE && !codes(r.vehicleClass, ["engine_capacity", "power_output"]).has(r.bandCode)) {
      f.error("references", "own_damage_rates", odKey(r), `band ${r.bandCode} is not a band of ${r.vehicleClass}`);
    }
    const c = capabilities.get(r.vehicleClass);
    if (r.subclass !== NOT_APPLICABLE && c !== undefined && !(c.subclass?.options ?? []).includes(r.subclass)) {
      f.error("references", "own_damage_rates", odKey(r), `subclass ${r.subclass} is not a subclass of ${r.vehicleClass}`);
    }
  }
  for (const r of card.thirdPartyAmounts) {
    const nonAge: Array<Band["bandKind"]> = ["engine_capacity", "power_output", "gross_vehicle_weight", "seating_capacity"];
    if (r.bandCode !== NOT_APPLICABLE && !codes(r.vehicleClass, nonAge).has(r.bandCode)) {
      f.error("references", "third_party_amounts", tpKey(r), `band ${r.bandCode} is not a band of ${r.vehicleClass}`);
    }
    const c = capabilities.get(r.vehicleClass);
    const subclasses = new Set([
      ...(c?.subclass?.options ?? []),
      ...(c?.miscdTypes ?? []),
      ...Object.values(MISCD_TP_PARTS).flat(),
    ]);
    if (r.subclass !== NOT_APPLICABLE && !subclasses.has(r.subclass)) {
      f.error("references", "third_party_amounts", tpKey(r), `subclass ${r.subclass} is not a subclass of ${r.vehicleClass}`);
    }
  }
}

// ---- bands_contiguous ----

function checkBands(card: RateCard, f: Findings): void {
  const groups = new Map<string, Band[]>();
  for (const b of card.bands) {
    const key = keyText(b.vehicleClass, b.bandKind);
    groups.set(key, [...(groups.get(key) ?? []), b]);
  }
  for (const [key, list] of groups) {
    const sorted = [...list].sort((a, b) => Number((thousandths(a.lower) ?? 0n) - (thousandths(b.lower) ?? 0n)));
    const first = sorted[0];
    // (confirm) "the first band starts at the minimum" is read as a lower bound of 0.
    if (first !== undefined && thousandths(first.lower) !== 0n) {
      f.error("bands_contiguous", "bands", key, `first band ${first.bandCode} does not start at 0`);
    }
    sorted.forEach((band, i) => {
      const next = sorted[i + 1];
      if (next === undefined) {
        if (band.upper !== undefined) f.error("bands_contiguous", "bands", key, `last band ${band.bandCode} is not open ended`);
        return;
      }
      if (band.upper === undefined) {
        f.error("bands_contiguous", "bands", key, `band ${band.bandCode} is open ended but is not the last`);
      } else if (thousandths(band.upper) !== thousandths(next.lower)) {
        f.error(
          "bands_contiguous",
          "bands",
          key,
          `band ${band.bandCode} ends at ${band.upper} but ${next.bandCode} starts at ${next.lower} (gap or overlap)`,
        );
      }
    });
  }
}

// ---- od_grid_complete, tp_complete ----

function checkOdGrid(card: RateCard, c: Capability, f: Findings): void {
  if (!hasOd(c)) return;
  const ageSlabs = bandsOf(card, c.cls, ["age"]).map((b) => b.bandCode);
  if (ageSlabs.length === 0) {
    f.error("od_grid_complete", "bands", c.cls, `no age bands for ${c.cls}`);
    return;
  }
  const subclasses = OD_SUBCLASS_CLASSES.has(c.cls) && c.subclass !== null ? c.subclass.options : [NOT_APPLICABLE];
  for (const zone of c.zones)
    for (const powertrain of powertrainsOf(c))
      for (const subclass of subclasses)
        for (const ageSlab of ageSlabs)
          for (const band of bandCodes(c)) {
            try {
              lookupOwnDamageRate(card, { cls: c.cls, zone, powertrain, subclass, ageSlab, band });
            } catch (error) {
              if (!(error instanceof MissingTariffError)) throw error;
              f.error(
                "od_grid_complete",
                "own_damage_rates",
                keyText(c.cls, zone, powertrain, subclass, ageSlab, band),
                "no OD rate for a cell the capability requires",
              );
            }
          }
}

/** The (subclass, band) keys of the basic TP of a class. */
function tpCells(card: RateCard, c: Capability): Array<{ subclass: string; band: string; parts?: readonly string[] }> {
  if (c.miscdTypes !== null) {
    return c.miscdTypes.map((type) => ({ subclass: type, band: NOT_APPLICABLE, parts: MISCD_TP_PARTS[type] ?? [type] }));
  }
  if (c.gvw) {
    const gvwBands = bandsOf(card, c.cls, ["gross_vehicle_weight"]).map((b) => b.bandCode);
    return (c.subclass?.options ?? [NOT_APPLICABLE]).flatMap((subclass) => gvwBands.map((band) => ({ subclass, band })));
  }
  if (c.band !== null) return bandCodes(c).map((band) => ({ subclass: NOT_APPLICABLE, band }));
  return (c.subclass?.options ?? [NOT_APPLICABLE]).map((subclass) => ({ subclass, band: NOT_APPLICABLE }));
}

function checkTp(card: RateCard, c: Capability, f: Findings): void {
  if (!hasTp(c)) return;
  const tenures = [...new Set([1, c.newTpTenureYears])];
  const perPassenger = c.features.passenger_cover?.kind === "required" || c.features.passenger_cover?.kind === "count";
  const powertrains = c.miscdTypes !== null ? [NOT_APPLICABLE as Powertrain] : powertrainsOf(c);
  const need = (component: string, powertrain: Powertrain, subclass: string, band: string, tenureYears: number) => {
    try {
      lookupThirdPartyAmount(card, { cls: c.cls, component, powertrain, subclass, band, tenureYears });
    } catch (error) {
      if (!(error instanceof MissingTariffError)) throw error;
      f.error(
        "tp_complete",
        "third_party_amounts",
        keyText(c.cls, component, powertrain, subclass, band, tenureYears),
        "no TP amount for a cell the capability requires",
      );
    }
  };
  for (const cell of tpCells(card, c))
    for (const powertrain of powertrains) {
      for (const tenure of tenures)
        for (const part of cell.parts ?? [cell.subclass]) need("basic", powertrain, part, cell.band, tenure);
      if (perPassenger) need("per_passenger", powertrain, cell.subclass, cell.band, 1);
    }
}

// ---- params_complete, option_lists ----

function checkParams(card: RateCard, c: Capability, f: Findings): void {
  const params = buildParamBag(card, c.cls);
  for (const key of requiredKeys(c)) {
    if (!params.has(key)) f.error("params_complete", "parameters", keyText(c.cls, key), `parameter ${key} is missing`);
  }
  const forClass = card.parameters.filter((p) => p.vehicleClass === c.cls || p.vehicleClass === "*");
  if (c.features.bus_passenger_load && c.variants.includes("comprehensive")) {
    const seats = bandsOf(card, c.cls, ["seating_capacity"]);
    if (seats.length === 0) f.error("params_complete", "bands", c.cls, "no seating_capacity bands for the bus passenger loading");
    for (const band of seats) {
      const key = `${PARAMETER_PREFIXES.busPassengerLoad}${band.bandCode}`;
      if (!params.has(key)) f.error("params_complete", "parameters", keyText(c.cls, key), `parameter ${key} is missing`);
    }
  }
  if (c.features.passenger_cover?.kind === "count_with_pa_sum_insured") {
    if (!forClass.some((p) => p.parameterKey.startsWith(PARAMETER_PREFIXES.passengerPersonalAccident))) {
      f.error("params_complete", "parameters", c.cls, "no personal_accident_per_passenger.<cover amount> parameter");
    }
  }
  if (c.features.voluntary_deductible) {
    const percents = forClass.filter((p) => p.parameterKey.startsWith(PARAMETER_PREFIXES.voluntaryDeductiblePercent));
    if (percents.length === 0) f.error("option_lists", "parameters", c.cls, "no voluntary-deductible values");
    for (const p of percents) {
      const capKey = `${PARAMETER_PREFIXES.voluntaryDeductibleCap}${plainDecimal(p.value)}`;
      if (!params.has(capKey)) {
        f.error("option_lists", "parameters", keyText(c.cls, p.parameterKey), `no cap ${capKey} for the tier of ${p.parameterKey}`);
      }
    }
  }
  if (hasOd(c)) {
    if (c.features.ncb && !forClass.some((p) => p.parameterKey.startsWith(PARAMETER_PREFIXES.ncbOptions))) {
      f.error("option_lists", "parameters", c.cls, "no NCB list (ncb_options.<percent>)");
    }
    if (c.features.adjustment && !forClass.some((p) => p.parameterKey.startsWith(PARAMETER_PREFIXES.loadingOptions))) {
      f.error("option_lists", "parameters", c.cls, "no loading list (loading_options.<percent>)");
    }
  }
}

function checkTaxRules(card: RateCard, f: Findings): void {
  if (!card.taxRules.some((r) => r.vehicleClass === "*" && r.premiumLineCode === "*")) {
    f.error("tax_rules_resolvable", "tax_rules", "*/*", "no ('*','*') tax rule");
  }
  const rates = new Map<string, string>();
  for (const r of card.taxRules) {
    const seen = rates.get(r.taxGroupCode);
    if (seen === undefined) rates.set(r.taxGroupCode, r.rate.toString());
    else if (seen !== r.rate.toString()) {
      f.error("tax_rules_resolvable", "tax_rules", r.taxGroupCode, `group ${r.taxGroupCode} carries two rates: ${seen} and ${r.rate.toString()}`);
    }
  }
}

// ---- warnings: monotonic_age_band, zone_order, ev_not_above_non_ev, review_flag_coincides ----

function orderOf(card: RateCard): (cls: VehicleClass, kinds: ReadonlyArray<Band["bandKind"]>, code: string) => bigint {
  return (cls, kinds, code) => {
    const band = card.bands.find((b) => b.vehicleClass === cls && kinds.includes(b.bandKind) && b.bandCode === code);
    return band === undefined ? thousandths(code) ?? 0n : thousandths(band.lower) ?? 0n;
  };
}

function checkWarnings(card: RateCard, f: Findings): void {
  const warned = new Set<string>();
  const order = orderOf(card);
  const warn = (rule: string, table: string, key: string, message: string) => {
    f.warning(rule, table, key, message);
    warned.add(`${table}|${key}`);
  };

  const monotonic = <T>(
    rows: readonly T[],
    group: (r: T) => string,
    rank: (r: T) => bigint,
    value: (r: T) => bigint,
    table: string,
    key: (r: T) => string,
    what: string,
  ) => {
    const groups = new Map<string, T[]>();
    for (const r of rows) groups.set(group(r), [...(groups.get(group(r)) ?? []), r]);
    for (const list of groups.values()) {
      const sorted = [...list].sort((a, b) => Number(rank(a) - rank(b)));
      for (let i = 1; i < sorted.length; i += 1) {
        const prev = sorted[i - 1] as T;
        const cur = sorted[i] as T;
        if (value(cur) < value(prev)) warn("monotonic_age_band", table, key(cur), `${what} falls from ${key(prev)}`);
      }
    }
  };

  const odRate = (r: OwnDamageRate) => thousandths(r.rate.toString()) ?? 0n;
  const tpAmount = (r: ThirdPartyAmount) => thousandths(r.amount.toString()) ?? 0n;
  monotonic(
    card.ownDamageRates,
    (r) => keyText(r.vehicleClass, r.zone, r.powertrain, r.subclass, r.bandCode),
    (r) => order(r.vehicleClass, ["age"], r.ageSlab),
    odRate,
    "own_damage_rates",
    odKey,
    "OD rate with age slab",
  );
  monotonic(
    card.ownDamageRates,
    (r) => keyText(r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab),
    (r) => order(r.vehicleClass, ["engine_capacity", "power_output"], r.bandCode),
    odRate,
    "own_damage_rates",
    odKey,
    "OD rate with band",
  );
  monotonic(
    card.thirdPartyAmounts,
    (r) => keyText(r.vehicleClass, r.component, r.powertrain, r.subclass, r.tenureYears),
    (r) => order(r.vehicleClass, ["engine_capacity", "power_output", "gross_vehicle_weight", "seating_capacity"], r.bandCode),
    tpAmount,
    "third_party_amounts",
    tpKey,
    "TP amount with band",
  );

  // zone_order: A ≥ B ≥ C.
  const zones = new Map<string, Map<string, OwnDamageRate>>();
  for (const r of card.ownDamageRates) {
    const key = keyText(r.vehicleClass, r.powertrain, r.subclass, r.ageSlab, r.bandCode);
    const byZone = zones.get(key) ?? new Map<string, OwnDamageRate>();
    byZone.set(r.zone, r);
    zones.set(key, byZone);
  }
  for (const byZone of zones.values()) {
    const pairs: Array<[string, string]> = [
      ["A", "B"],
      ["B", "C"],
    ];
    for (const [higher, lower] of pairs) {
      const h = byZone.get(higher);
      const l = byZone.get(lower);
      if (h !== undefined && l !== undefined && odRate(l) > odRate(h)) {
        warn("zone_order", "own_damage_rates", odKey(l), `zone ${lower} rate is above zone ${higher}`);
      }
    }
  }

  // ev_not_above_non_ev.
  const fuels = new Map<string, Map<string, ThirdPartyAmount>>();
  for (const r of card.thirdPartyAmounts) {
    const key = keyText(r.vehicleClass, r.component, r.subclass, r.bandCode, r.tenureYears);
    const byFuel = fuels.get(key) ?? new Map<string, ThirdPartyAmount>();
    byFuel.set(r.powertrain, r);
    fuels.set(key, byFuel);
  }
  for (const byFuel of fuels.values()) {
    const ev = byFuel.get("electric");
    const nonEv = byFuel.get("non_electric");
    if (ev !== undefined && nonEv !== undefined && tpAmount(ev) > tpAmount(nonEv)) {
      warn("ev_not_above_non_ev", "third_party_amounts", tpKey(ev), "EV TP is above the non-EV TP of the same cell");
    }
  }

  // review_flag_coincides.
  for (const r of card.ownDamageRates) {
    const key = odKey(r);
    const isWarned = warned.has(`own_damage_rates|${key}`);
    if (isWarned && !r.isReviewRequired) f.warning("review_flag_coincides", "own_damage_rates", key, "cell has a warning but is not flagged is_review_required");
    if (!isWarned && r.isReviewRequired) f.warning("review_flag_coincides", "own_damage_rates", key, "cell is flagged is_review_required without a warning: record a review note");
  }
  for (const r of card.thirdPartyAmounts) {
    const key = tpKey(r);
    const isWarned = warned.has(`third_party_amounts|${key}`);
    if (isWarned && !r.isReviewRequired) f.warning("review_flag_coincides", "third_party_amounts", key, "cell has a warning but is not flagged is_review_required");
    if (!isWarned && r.isReviewRequired) f.warning("review_flag_coincides", "third_party_amounts", key, "cell is flagged is_review_required without a warning: record a review note");
  }
}

/**
 * Whether a draft card may leave `draft`: errors block, warnings are reported for human sign-off. With
 * `previous`, the report carries the cell-by-cell diff (`diff_previous`, report only). Sanity ranges are not typed
 * in code (doc 03 §7): only the structural rules of specs/15 CC-11 are checked.
 */
export function validateRateCard(card: RateCard, previous?: RateCard): ValidationReport {
  const f = new Findings();
  checkTypes(card, f);
  checkReferences(card, f);
  checkBands(card, f);
  for (const c of allCapabilities()) {
    checkOdGrid(card, c, f);
    checkTp(card, c, f);
    checkParams(card, c, f);
  }
  checkTaxRules(card, f);
  checkWarnings(card, f);
  return f.report(previous === undefined ? undefined : diffRateCards(previous, card));
}
