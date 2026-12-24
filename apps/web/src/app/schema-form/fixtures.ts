// WEB-04 schema-form: test fixtures only (imported by the *.test.ts files, never by the app).
// The option lists are anonymised rate-card data for the tests (doc 07 §3 "Field catalogue"
// gives them for orientation); the real ones come from the rate card in force (CC-05 behaviour 4).
import { type ClassSchema, getCapability, type OptionLists, toClassSchema, type VehicleClass } from "@calc-v2/calc-core";
import { type FieldId, type FormValue, setPath } from "./value";

export const LISTS: OptionLists = {
  ncbPercents: ["0", "20", "25", "35", "45", "50"],
  loadingPercents: ["0", "10", "15", "20", "25"],
  discountPercentRange: { min: "0", max: "100" },
  voluntaryDeductibles: ["0", "500", "750", "1000", "1500", "3000"],
  passengerCoverAmounts: ["100000", "200000"],
};

/** The same lists with the new-vehicle NCB transfer switched on (OQ-48). */
export const LISTS_WITH_TRANSFER: OptionLists = { ...LISTS, ncbTransferEnabled: true };

export const CLASSES: readonly VehicleClass[] = [
  "two-wheeler",
  "two-wheeler-pcv",
  "private-car",
  "pcv-taxi",
  "pcv-three-wheeler",
  "pcv-bus",
  "gcv-three-wheeler",
  "gcv-four-wheeler",
  "misc-d",
];

export function schemaOf(cls: VehicleClass, lists: OptionLists = LISTS): ClassSchema {
  return toClassSchema(getCapability(cls), lists);
}

/** One answer of the disclosure chain: the field path and the value chosen. */
export type Step = readonly [FieldId, unknown];

/**
 * The disclosure chain of each class for comprehensive cover, in the order of quote-flow-rules
 * §2.1 items 1 to 8: variant, zone, fuel, subclass, age, equipment type, band, insured value and
 * GVW. Written from the rules and calc-rules §3, not read from the schema.
 */
export const COMPREHENSIVE_CHAIN: Readonly<Record<VehicleClass, readonly Step[]>> = {
  "two-wheeler": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "A"],
    ["inputs.fuel", "non-ev"],
    ["inputs.vehicle_age", 3],
    ["inputs.cc_band", 2],
    ["inputs.insured_value", "65000"],
  ],
  "two-wheeler-pcv": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "B"],
    ["inputs.fuel", "non-ev"],
    ["inputs.vehicle_age", 3],
    ["inputs.cc_band", 1],
    ["inputs.insured_value", "48000"],
  ],
  "private-car": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "A"],
    ["inputs.fuel", "non-ev"],
    ["inputs.vehicle_age", 3],
    ["inputs.cc_band", 2],
    ["inputs.insured_value", "550000"],
  ],
  "pcv-taxi": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "A"],
    ["inputs.fuel", "non-ev"],
    ["inputs.vehicle_age", 3],
    ["inputs.cc_band", 1],
    ["inputs.insured_value", "420000"],
  ],
  "pcv-three-wheeler": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "C"],
    ["inputs.fuel", "non-ev"],
    ["inputs.subclass", "upto6"],
    ["inputs.vehicle_age", 3],
    ["inputs.insured_value", "180000"],
  ],
  "pcv-bus": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "B"],
    ["inputs.fuel", "non-ev"],
    ["inputs.subclass", "school"],
    ["inputs.vehicle_age", 3],
    ["inputs.insured_value", "2400000"],
  ],
  "gcv-three-wheeler": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "C"],
    ["inputs.fuel", "non-ev"],
    ["inputs.subclass", "public"],
    ["inputs.vehicle_age", 3],
    ["inputs.insured_value", "210000"],
  ],
  "gcv-four-wheeler": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "A"],
    ["inputs.fuel", "non-ev"],
    ["inputs.subclass", "public"],
    ["inputs.vehicle_age", 3],
    ["inputs.insured_value", "1600000"],
    ["inputs.gvw_kg", 12000],
  ],
  "misc-d": [
    ["policy_variant", "comprehensive"],
    ["inputs.zone", "B"],
    ["inputs.vehicle_age", 3],
    ["inputs.miscd_type", "hearse"],
    ["inputs.insured_value", "900000"],
  ],
};

/** The chain for liability only: no zone and no insured value (quote-flow-rules §2.1). */
export const LIABILITY_CHAIN: Readonly<Record<VehicleClass, readonly Step[]>> = Object.fromEntries(
  CLASSES.map((cls): [VehicleClass, readonly Step[]] => [
    cls,
    COMPREHENSIVE_CHAIN[cls]
      .filter(([path]) => path !== "inputs.zone" && path !== "inputs.insured_value")
      .map(([path, v]): Step => (path === "policy_variant" ? [path, "liability_only"] : [path, v])),
  ]),
) as Record<VehicleClass, readonly Step[]>;

/** The chain for stand-alone own damage: the comprehensive chain with the other variant. */
export const OWN_DAMAGE_CHAIN: Readonly<Partial<Record<VehicleClass, readonly Step[]>>> = {
  "two-wheeler": COMPREHENSIVE_CHAIN["two-wheeler"].map(([p, v]): Step => (p === "policy_variant" ? [p, "own_damage_only"] : [p, v])),
  "private-car": COMPREHENSIVE_CHAIN["private-car"].map(([p, v]): Step => (p === "policy_variant" ? [p, "own_damage_only"] : [p, v])),
};

/** The chains of every variant a class offers, by variant. */
export function chainsOf(cls: VehicleClass): readonly (readonly [string, readonly Step[]])[] {
  const own = OWN_DAMAGE_CHAIN[cls];
  return [
    ["comprehensive", COMPREHENSIVE_CHAIN[cls]],
    ["liability_only", LIABILITY_CHAIN[cls]],
    ...(own === undefined ? [] : [["own_damage_only", own] as const]),
  ];
}

/** The form value of a class with `steps` answered in order. */
export function answered(cls: VehicleClass, steps: readonly Step[]): FormValue {
  let value: FormValue = { vehicle_class: cls, inputs: {} };
  for (const [path, v] of steps) value = setPath(value, path, v);
  return value;
}

/** `value` with more answers set directly (no reset), for building a filled form. */
export function withAnswers(value: FormValue, steps: readonly Step[]): FormValue {
  let out = value;
  for (const [path, v] of steps) out = setPath(out, path, v);
  return out;
}
