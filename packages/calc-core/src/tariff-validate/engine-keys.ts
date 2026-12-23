// CC-11 tariff-validate: what the engine reads from a card, as far as validation needs it.
// (confirm) This mirrors the step modules of CC-09 (`pipeline/steps/*`) and the option-list derivation of CC-10,
// which this unit may not import (specs/14 §3.1: CC-11 depends on CC-01, CC-03, CC-04, CC-05 only). A step that
// starts reading a new key must add it here too.
import type { Capability } from "../capability/index.js";
import type { VehicleClass } from "../domain/index.js";

/** Classes whose OD cell is keyed by the subclass (calc-rules §4: seat class, private/public). */
export const OD_SUBCLASS_CLASSES: ReadonlySet<VehicleClass> = new Set<VehicleClass>([
  "pcv-three-wheeler",
  "gcv-three-wheeler",
  "gcv-four-wheeler",
]);

/** Misc-D equipment type → the TP subclass rows it is priced from (calc-rules §4). */
export const MISCD_TP_PARTS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  tractor_with_trailer: ["tractor", "trailer"],
  tractor_without_trailer: ["tractor"],
});

/** Prefixes of parameter families: each key is `<prefix><suffix>`. */
export const PARAMETER_PREFIXES = Object.freeze({
  voluntaryDeductiblePercent: "voluntary_deductible_percent.",
  voluntaryDeductibleCap: "voluntary_deductible_cap.",
  busPassengerLoad: "own_damage_passenger_load.",
  passengerPersonalAccident: "personal_accident_per_passenger.",
  addons: "addons.",
  idvDepreciation: "idv_depreciation_percent.",
  ncbOptions: "ncb_options.",
  loadingOptions: "loading_options.",
});

/** Single parameter keys the steps can read, whatever the class. */
export const SINGLE_KEYS: readonly string[] = [
  "accessories_percent",
  "cng_third_party",
  "cng_own_damage_percent",
  "cng_inbuilt_own_damage_percent",
  "imt23_percent",
  "imt23_base",
  "geo_extension_comprehensive",
  "geo_extension_liability",
  "legal_liability_per_employee",
  "legal_liability_employees_max",
  "paid_driver",
  "pillion_personal_accident",
  "gross_vehicle_weight_surcharge_above_kg",
  "gross_vehicle_weight_surcharge_per_100kg",
  "imt34_percent",
  "imt44_percent",
  "imt46_hearse",
  "imt46_ambulance",
  "imt47_percent",
  "cpa_amount",
];

/** True when some step or option list of the engine reads `key`. */
export function isKnownParameterKey(key: string): boolean {
  return SINGLE_KEYS.includes(key) || Object.values(PARAMETER_PREFIXES).some((prefix) => key.startsWith(prefix));
}

/**
 * The single keys a class must carry (class row or `'*'`) for the steps it can run. Optional keys
 * (`imt23_base`, `cpa_amount`, `legal_liability_employees_max`) are not required.
 */
export function requiredKeys(c: Capability): string[] {
  const f = c.features;
  const keys: string[] = [];
  const hasOd = c.variants.includes("comprehensive") || c.variants.includes("own_damage_only");
  const hasTp = c.variants.includes("comprehensive") || c.variants.includes("liability_only");
  if (f.accessories !== null && hasOd) keys.push("accessories_percent");
  if (f.cng_kit !== null) {
    if (hasTp) keys.push("cng_third_party");
    if (hasOd) keys.push("cng_own_damage_percent", "cng_inbuilt_own_damage_percent");
  }
  if (f.imt23 && hasOd) keys.push("imt23_percent");
  if (f.geo_extension && hasTp) {
    if (c.variants.includes("comprehensive")) keys.push("geo_extension_comprehensive");
    if (c.variants.includes("liability_only")) keys.push("geo_extension_liability");
  }
  if (f.ll_employees !== null && hasTp) keys.push("legal_liability_per_employee");
  if (f.paid_driver && hasTp) keys.push("paid_driver");
  if (f.pillion_pa && hasTp) keys.push("pillion_personal_accident");
  if (f.gvw_surcharge && hasOd) {
    keys.push("gross_vehicle_weight_surcharge_above_kg", "gross_vehicle_weight_surcharge_per_100kg");
  }
  if (f.miscd_imt && c.miscdTypes !== null) {
    const types = c.miscdTypes;
    if (hasTp && types.some((t) => t in MISCD_TP_PARTS)) keys.push("imt34_percent", "imt44_percent");
    if (hasTp && types.includes("hearse")) keys.push("imt46_hearse");
    if (hasTp && types.includes("ambulance")) keys.push("imt46_ambulance");
    if (hasOd && types.includes("construction_equipment")) keys.push("imt47_percent");
  }
  return keys;
}
