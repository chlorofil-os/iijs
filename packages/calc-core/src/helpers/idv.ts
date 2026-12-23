// CC-12 helpers: the IDV depreciation helper (specs/15 "## CC-12" behaviour 1 to 3; doc 03 §2; FR-K9, OQ-04).
// It only suggests `insured_value`; the request carries the final number, so a recompute never needs it.
import type { Money, Percent, VehicleAge, VehicleClass } from "../domain/index.js";
import { ageToYears } from "../domain/index.js";
import { buildParamBag } from "../tariff/index.js";
import type { RateCard } from "../tariff/index.js";

/** The schedule stops at five years; an older vehicle is insured by agreement. */
const LAST_SCHEDULED_YEAR = 5;

/**
 * (confirm) Parameter key of the depreciation percentage of an age: `idv_depreciation_percent.<age>` with
 * `<age>` = `new` or 1 to 5 (whole years, rounded up, as the request carries them). The key names are this
 * document's proposal; the seed holds none of them yet.
 */
function depreciationKey(age: VehicleAge): string {
  return `idv_depreciation_percent.${age === "new" ? "new" : String(age)}`;
}

/**
 * `idv = exShowroom × (100 − depreciation) / 100`, rounded to 2 dp HALF_UP ((confirm) the LLD says "rounded to
 * 2 dp" without a mode; HALF_UP is the CC-01 default). The depreciation comes from the card's
 * parameters by age. Beyond five years: `age_beyond_schedule`; no parameter for the age: `helper_not_configured`.
 */
export function suggestIdv(
  exShowroomPrice: Money,
  age: VehicleAge,
  card: RateCard,
  cls: VehicleClass,
):
  | { ok: true; idv: Money; depreciationPercent: Percent }
  | { ok: false; reason: "age_beyond_schedule" | "helper_not_configured" } {
  if (ageToYears(age) > LAST_SCHEDULED_YEAR) return { ok: false, reason: "age_beyond_schedule" };
  const params = buildParamBag(card, cls);
  const key = depreciationKey(age);
  if (!params.has(key)) return { ok: false, reason: "helper_not_configured" };
  const depreciationPercent = params.percent(key);
  const idv = exShowroomPrice.minus(exShowroomPrice.times(depreciationPercent)).roundHalfUp(2);
  return { ok: true, idv, depreciationPercent };
}
