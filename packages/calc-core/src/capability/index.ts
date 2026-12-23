// CC-05 capability: public interface (specs/15 "## CC-05" HLD). Other units import only from this file.
import type { PolicyVariant, VehicleClass } from "../domain/index.js";
import { gcvFourWheeler } from "./classes/gcv-four-wheeler.js";
import { gcvThreeWheeler } from "./classes/gcv-three-wheeler.js";
import { miscD } from "./classes/misc-d.js";
import { pcvBus } from "./classes/pcv-bus.js";
import { pcvTaxi } from "./classes/pcv-taxi.js";
import { pcvThreeWheeler } from "./classes/pcv-three-wheeler.js";
import { privateCar } from "./classes/private-car.js";
import { twoWheelerPcv } from "./classes/two-wheeler-pcv.js";
import { twoWheeler } from "./classes/two-wheeler.js";
import { copyCapability } from "./schema.js";
import type { Capability, FeatureKey, FeatureSet, RegulatoryGuideline_Like } from "./types.js";

export type {
  Capability,
  ClassSchema,
  FeatureKey,
  FeatureSet,
  FieldCondition,
  FieldLimits,
  FieldSchema,
  FieldValue,
  OptionLists,
  PassengerCoverKind,
  RegulatoryGuideline_Like,
  StepCode,
} from "./types.js";
export { toClassSchema } from "./schema.js";

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

/**
 * The nine capability objects. The mapped type is the compile-time check that every vehicle class
 * has one and that each sits under its own slug. Frozen: a capability is read-only at run time.
 */
const CAPABILITIES: { readonly [K in VehicleClass]: Capability & { cls: K } } = deepFreeze({
  "two-wheeler": twoWheeler,
  "two-wheeler-pcv": twoWheelerPcv,
  "private-car": privateCar,
  "pcv-taxi": pcvTaxi,
  "pcv-three-wheeler": pcvThreeWheeler,
  "pcv-bus": pcvBus,
  "gcv-three-wheeler": gcvThreeWheeler,
  "gcv-four-wheeler": gcvFourWheeler,
  "misc-d": miscD,
});

/** The feature keys, listed once; the mapped type makes a missing or unknown key a compile error. */
const FEATURE_KEY_SET: { readonly [K in FeatureKey]: true } = {
  ncb: true,
  adjustment: true,
  zero_dep: true,
  voluntary_deductible: true,
  accessories: true,
  cng_kit: true,
  imt23: true,
  geo_extension: true,
  cpa: true,
  pillion_pa: true,
  paid_driver: true,
  ll_employees: true,
  passenger_cover: true,
  gvw_surcharge: true,
  miscd_imt: true,
  bus_passenger_load: true,
};
const FEATURE_KEYS = Object.keys(FEATURE_KEY_SET) as FeatureKey[];

const VARIANT_KEY_PREFIX = "variant.";

/**
 * Every capability key a guideline rule (`target_kind = 'capability'`) may name: the keys of
 * `FeatureSet`, and `variant.<policy variant>` for a policy variant (doc 02 §7: variants are switched
 * by guideline capability rules). CC-11 checks guideline rules against this list.
 * (confirm: the specs do not give the key vocabulary; the `variant.` prefix is this unit's choice.)
 */
export const CAPABILITY_KEYS: readonly string[] = Object.freeze([
  ...FEATURE_KEYS,
  ...(["comprehensive", "liability_only", "own_damage_only"] satisfies PolicyVariant[]).map(
    (v) => `${VARIANT_KEY_PREFIX}${v}`,
  ),
]);

/** The capability of a class as the code defines it. The object is frozen and shared. */
export function getCapability(cls: VehicleClass): Capability {
  const capability: Capability | undefined = CAPABILITIES[cls];
  if (capability === undefined) {
    throw new RangeError(`getCapability: not a vehicle class: ${JSON.stringify(cls)}`);
  }
  return capability;
}

/** The nine capabilities in the class order of doc 05 (the order of `VehicleClass`). */
export function allCapabilities(): Capability[] {
  return Object.values(CAPABILITIES);
}

function switchOff(f: FeatureSet, key: FeatureKey): void {
  switch (key) {
    case "zero_dep":
      f.zero_dep = null;
      break;
    case "accessories":
      f.accessories = null;
      break;
    case "cng_kit":
      f.cng_kit = null;
      break;
    case "ll_employees":
      f.ll_employees = null;
      break;
    case "passenger_cover":
      f.passenger_cover = null;
      break;
    default:
      f[key] = false;
  }
}

/**
 * The capability of a class for the period of a guideline: a new object in which the features and
 * variants the guideline switches off are removed and the employee maximum it bounds is lowered.
 * A guideline can only narrow what the code defines; it cannot add a capability (doc 03 §3).
 * `steps` is not changed: every step tests its feature and its inputs in `applies` (CC-09).
 */
export function effectiveCapability(cls: VehicleClass, g: RegulatoryGuideline_Like): Capability {
  const result = copyCapability(getCapability(cls));
  const features = result.features;

  for (const key of FEATURE_KEYS) {
    const offered = features[key] !== null && features[key] !== false;
    if (offered && !g.isCapabilityAllowed(cls, key)) switchOff(features, key);
  }

  // A bound on the employee maximum only lowers it; a bound of zero or less removes the feature.
  if (features.ll_employees !== null && g.capabilityMax !== undefined) {
    const bound = g.capabilityMax(cls, "ll_employees");
    if (bound !== undefined && Number.isFinite(bound)) {
      const max = Math.min(features.ll_employees.max, Math.floor(bound));
      features.ll_employees = max > 0 ? { max } : null;
    }
  }

  result.variants = result.variants.filter((v) => g.isCapabilityAllowed(cls, `${VARIANT_KEY_PREFIX}${v}`));
  return result;
}
