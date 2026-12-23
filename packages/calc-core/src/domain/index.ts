// CC-01 domain: public interface (specs/15 "## CC-01" HLD). Other units import only from this file.
export { Money } from "./money.js";
export { Percent } from "./percent.js";
export type {
  Fuel,
  PolicyVariant,
  Powertrain,
  RoundingPolicyCode,
  Section,
  VehicleAge,
  VehicleClass,
  Zone,
} from "./enums.js";
export { ageToYears, fuelToPowertrain, isRoundingPolicy, ROUNDING_POLICIES } from "./enums.js";
export type { IsoDate } from "./date.js";
export { compareIsoDate, parseIsoDate } from "./date.js";
