// CC-09 pipeline: helpers shared by the step modules (internal, not re-exported by index.ts).
import { Money, Percent, fuelToPowertrain } from "../domain/index.js";
import type { Powertrain, VehicleClass } from "../domain/index.js";
import { makeLine } from "../result/index.js";
import type { Line, LineSpec } from "../result/index.js";
import type { Context, HeldAmount } from "./context.js";

export const NOT_APPLICABLE = "-";

/**
 * Classes whose OD cell is keyed by the subclass (calc-rules §4: seat class for pcv-three-wheeler, private/public
 * for goods vehicles; bus and misc-d have no extra OD key). (confirm) Structural, kept in code; CC-11
 * `engine-keys.ts` mirrors it.
 */
const OD_SUBCLASS_CLASSES: ReadonlySet<VehicleClass> = new Set<VehicleClass>([
  "pcv-three-wheeler",
  "gcv-three-wheeler",
  "gcv-four-wheeler",
]);

/** Misc-D equipment type → the TP subclass rows it is priced from; other types are priced by their own row. */
export const MISCD_TP_PARTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  tractor_with_trailer: ["tractor", "trailer"],
  tractor_without_trailer: ["tractor"],
});
export const TRACTOR_PART = "tractor";

/** "comp" of doc 03 §4: OD is priced. */
export function isOdVariant(c: Context): boolean {
  return c.request.policy_variant === "comprehensive" || c.request.policy_variant === "own_damage_only";
}

/** TP is priced. */
export function isTpVariant(c: Context): boolean {
  return c.request.policy_variant === "comprehensive" || c.request.policy_variant === "liability_only";
}

/** A validated value the step needs; its absence is a programming error (CC-06 requires it). */
export function need<T>(value: T | undefined, field: string): T {
  if (value === undefined) throw new Error(`pipeline: inputs.${field} is missing on a validated request`);
  return value;
}

export function powertrainOf(c: Context): Powertrain {
  const fuel = c.request.inputs.fuel;
  return fuel === undefined ? NOT_APPLICABLE : fuelToPowertrain(fuel);
}

/** The cc or kW band code, "-" when the class has none. */
export function bandOf(c: Context): string {
  const i = c.request.inputs;
  const band = i.cc_band ?? i.kw_band;
  return band === undefined ? NOT_APPLICABLE : String(band);
}

export function odSubclassOf(c: Context): string {
  return OD_SUBCLASS_CLASSES.has(c.capability.cls) ? need(c.request.inputs.subclass, "subclass") : NOT_APPLICABLE;
}

export function insuredValueOf(c: Context): Money {
  return Money.of(need(c.request.inputs.insured_value, "insured_value"));
}

/** A whole or decimal percentage from the request as a Percent. */
export function percentOf(value: number | string): Percent {
  return Percent.of(String(value));
}

/** "5.000" → "5": the form a parameter key suffix uses (`voluntary_deductible_cap.5`). */
export function plainDecimal(value: string): string {
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
}

/** Makes a line, appends it and keeps `totalOd` / `totalTp` equal to the sums of their lines. */
export function addLine(c: Context, spec: LineSpec): Line {
  const line = makeLine(spec, { policy: c.policy, guideline: c.guideline, cls: c.capability.cls });
  c.lines.push(line);
  if (line.section === "OD") c.acc.totalOd = c.acc.totalOd.plus(line.amount);
  if (line.section === "TP") c.acc.totalTp = c.acc.totalTp.plus(line.amount);
  return line;
}

/** An OD line before NCB: it adds to `odBeforeNcb` (and so to `odAfterNcb`, which NCB then reduces). */
export function addPreNcbLine(c: Context, spec: LineSpec): Line {
  const line = addLine(c, spec);
  c.acc.odBeforeNcb = c.acc.odBeforeNcb.plus(line.amount);
  c.acc.odAfterNcb = c.acc.odAfterNcb.plus(line.amount);
  return line;
}

/** Emits a held TP amount as a line. */
export function emitHeld(c: Context, code: string, held: HeldAmount | undefined): void {
  if (held === undefined) return;
  addLine(c, {
    code,
    amount: held.amount,
    ...(held.base !== undefined ? { base: held.base } : {}),
    ...(held.rate !== undefined ? { rate: held.rate } : {}),
    ...(held.isReviewRequired === true ? { is_review_required: true } : {}),
  });
}

/** Records a non-blocking note once per used cell flagged `is_review_required`. */
export function noteReview(c: Context, flagged: boolean, cell: string): void {
  if (!flagged) return;
  const warning = `${cell} is flagged is_review_required on rate card ${c.card.rateCardCode}`;
  if (!c.warnings.includes(warning)) c.warnings.push(warning);
}
