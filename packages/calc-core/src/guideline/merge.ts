// CC-04 guideline: OD override resolution and the parameter merge (specs/15 "## CC-04" behaviour 4, 5, 8;
// doc 03 §7A).
import { Percent } from "../domain/index.js";
import type { VehicleClass } from "../domain/index.js";
import type { Parameter } from "../tariff/index.js";
import { TariffFormatError } from "../tariff/index.js";
import { assertOverride, odRowTarget } from "./check.js";
import { divideHalfUp, fromThousandths, toThousandths } from "./decimal.js";
import type { RegulatoryGuideline } from "./guideline.js";
import type { InsurerOverrideCard, InsurerOwnDamageOverride, OdCellKey } from "./override-card.js";

const WILDCARD = "-";
const ANY_CLASS = "*";

/** An OD override row that matches a cell, with the number of its non-wildcard dimensions. */
export interface OdOverrideMatch {
  readonly row: InsurerOwnDamageOverride;
  readonly specificity: number;
}

/**
 * The rows of the card that match the cell: same class, and each of zone, powertrain, subclass, age slab and
 * band either equal to the cell's or the wildcard "-". Most specific first.
 */
export function matchingOdOverrides(o: InsurerOverrideCard, cell: OdCellKey): OdOverrideMatch[] {
  const pairs: Array<(row: InsurerOwnDamageOverride) => [string, string]> = [
    (r) => [r.zone, cell.zone],
    (r) => [r.powertrain, cell.powertrain],
    (r) => [r.subclass, cell.subclass],
    (r) => [r.ageSlab, cell.ageSlab],
    (r) => [r.bandCode, cell.band],
  ];
  const matches: OdOverrideMatch[] = [];
  for (const row of o.ownDamageOverrides) {
    if (row.vehicleClass !== cell.cls) continue;
    let specificity = 0;
    let isMatch = true;
    for (const pair of pairs) {
      const [rowValue, cellValue] = pair(row);
      if (rowValue === WILDCARD) continue;
      if (rowValue !== cellValue) {
        isMatch = false;
        break;
      }
      specificity += 1;
    }
    if (isMatch) matches.push({ row, specificity });
  }
  return matches.sort((a, b) => b.specificity - a.specificity);
}

/** `base × (1 − d / 100)` at 3 dp HALF_UP. */
function discounted(base: Percent, discount: Percent): Percent {
  const rate = toThousandths(base.toString());
  const d = toThousandths(discount.toString());
  if (rate === null || d === null) throw new RangeError("discounted: malformed percent");
  // rate (thousandths) × (100 − d) (thousandths of a percent) / 100 000 → thousandths.
  return Percent.of(fromThousandths(divideHalfUp(rate * (100_000n - d), 100_000n)));
}

/**
 * The OD rate of a cell after the insurer override. The insurer row is found by exact key, then by rows whose
 * dimensions are "-" wildcards, most specific first; a tie at the top is a card error (TariffFormatError here,
 * a finding in CC-11). `rate_percent` replaces the base rate, checked against the `own_damage_rate` rule;
 * `discount_percent` gives `base × (1 − d/100)` at 3 dp HALF_UP, checked against `od_discount_percent`. The
 * rule is looked up with the cell's zone as key, also for a row whose zone is the wildcard "-". A violation
 * throws GuidelineViolationError. No row (or no card) gives the base rate with `base_tariff`.
 *
 * (confirm) Whether the insurer discount is folded into the rate (as here) or shown as its own line is not stated
 * in doc 03.
 */
export function resolveOwnDamageRate(
  base: Percent,
  cell: OdCellKey,
  g: RegulatoryGuideline,
  o?: InsurerOverrideCard,
): { rate: Percent; source: "base_tariff" | "insurer_override" } {
  if (o === undefined) return { rate: base, source: "base_tariff" };
  const matches = matchingOdOverrides(o, cell);
  const best = matches[0];
  if (best === undefined) return { rate: base, source: "base_tariff" };
  const runnerUp = matches[1];
  if (runnerUp !== undefined && runnerUp.specificity === best.specificity) {
    throw new TariffFormatError(
      `insurer override card ${o.overrideCode}: two OD rows match class ${cell.cls}, zone ${cell.zone}, powertrain ${cell.powertrain}, subclass ${cell.subclass}, age slab ${cell.ageSlab}, band ${cell.band} with equal specificity`,
    );
  }
  // The runtime check is of the override as used for this cell (behaviour 8): the key is the cell's zone, so a
  // wildcard-zone row is held to the zone's own rule, exactly as a row written for that zone would be.
  const { kind } = odRowTarget(best.row);
  assertOverride(g, cell.cls, kind, cell.zone, best.row.value.toString());
  const rate = best.row.mode === "rate_percent" ? best.row.value : discounted(base, best.row.value);
  return { rate, source: "insurer_override" };
}

/**
 * The insurer parameter rows of the class (`cls` or `'*'`) for CC-03 `buildParamBag` to lay over the base.
 * Each row is checked against the `parameter` rule of `(class, parameter_key)`.
 * (confirm) A row that fails the rule throws GuidelineViolationError rather than being dropped, so an invalid
 * card that somehow got published cannot price (behaviour 8; specs/15 says the merge "returns the rows that pass").
 */
export function mergeParameters(g: RegulatoryGuideline, cls: VehicleClass, o?: InsurerOverrideCard): Parameter[] {
  if (o === undefined) return [];
  const rows = o.parameterOverrides.filter((p) => p.vehicleClass === cls || p.vehicleClass === ANY_CLASS);
  for (const row of rows) {
    assertOverride(g, cls, "parameter", row.parameterKey, row.value);
  }
  return rows;
}
