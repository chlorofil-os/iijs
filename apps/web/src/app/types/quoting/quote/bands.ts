// WEB-05 quoting: the engine capacity and motor power bands as choices a person can read
// ("Up to 1,000 cc", "1,001–1,500 cc", "Above 1,500 cc") instead of a band code to type. The
// ranges come from the rate card in the tariff bundle (its `bands`, CC-03); the value stored is
// still the band code (`inputs.cc_band` / `inputs.kw_band`, a whole number). Pure.
// (confirm: the labels are built on the device from the card's bounds; the class schema of CC-05
// carries the band count only.)
import type { Band, TariffBundle, VehicleClass } from "@calc-v2/calc-core";
import { fill } from "../../../schema-form";
import { t } from "../../../strings";
import { numberText } from "./summarize";

export type BandKind = "engine_capacity" | "power_output";

/** One choice of a field drawn as a list: the value stored and its label. */
export interface Choice {
  readonly value: number;
  readonly label: string;
}

/** The band field of each kind. */
export const BAND_FIELDS: Readonly<Record<BandKind, string>> = {
  engine_capacity: "inputs.cc_band",
  power_output: "inputs.kw_band",
};

const WHOLE = /^(\d+)(?:\.0*)?$/;

/**
 * The label of one band. Engine capacity, power output: the value exceeds `lower` and does not
 * exceed `upper` (calc-core `resolveBand`), so a whole-cc range starts one above its lower bound.
 */
function bandLabel(band: Band, kind: BandKind): string {
  const unit = t(`band.unit.${kind}`);
  const lower = numberText(band.lower);
  if (band.upper === undefined) return fill(t("band.above"), { lower, unit });
  const upper = numberText(band.upper);
  const whole = WHOLE.exec(band.lower)?.[1];
  if (whole === undefined) return fill(t("band.over"), { lower, upper, unit });
  if (BigInt(whole) === 0n) return fill(t("band.upTo"), { upper, unit });
  if (kind === "engine_capacity") return fill(t("band.range"), { from: numberText(String(BigInt(whole) + 1n)), upper, unit });
  return fill(t("band.over"), { lower, upper, unit });
}

/** The bands of `kind` for `cls` on the bundle's rate card, in code order; undefined without any. */
export function bandChoices(bundle: TariffBundle | undefined, cls: VehicleClass, kind: BandKind): readonly Choice[] | undefined {
  if (bundle === undefined) return undefined;
  const bands = bundle.rateCard.bands
    .filter((b) => b.vehicleClass === cls && b.bandKind === kind && /^[1-9]\d*$/.test(b.bandCode))
    .sort((a, b) => Number(a.bandCode) - Number(b.bandCode));
  if (bands.length === 0) return undefined;
  return bands.map((band) => ({ value: Number(band.bandCode), label: bandLabel(band, kind) }));
}

/** The band choices of every band field of `cls`, keyed by field path (for the schema form). */
export function bandChoicesByField(
  bundle: TariffBundle | undefined,
  cls: VehicleClass,
): Readonly<Record<string, readonly Choice[]>> {
  const out: Record<string, readonly Choice[]> = {};
  for (const kind of ["engine_capacity", "power_output"] as const) {
    const choices = bandChoices(bundle, cls, kind);
    if (choices !== undefined) out[BAND_FIELDS[kind]] = choices;
  }
  return out;
}
