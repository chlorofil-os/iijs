// CC-01 domain: the closed vocabularies (specs/15 "## CC-01"; doc 05 §0 "Vocabulary"; doc 03 §2).

export type VehicleClass =
  | "two-wheeler"
  | "two-wheeler-pcv"
  | "private-car"
  | "pcv-taxi"
  | "pcv-three-wheeler"
  | "pcv-bus"
  | "gcv-three-wheeler"
  | "gcv-four-wheeler"
  | "misc-d";

export type PolicyVariant = "comprehensive" | "liability_only" | "own_damage_only";

export type Zone = "A" | "B" | "C";

/** Request vocabulary. */
export type Fuel = "non-ev" | "ev" | "bio-fuel";

/** Tariff vocabulary; "-" where the tariff has no fuel split. */
export type Powertrain = "electric" | "non_electric" | "bio_fuel" | "-";

/** Age rounded up to whole years (doc 03 §2); "new" = not yet registered. */
export type VehicleAge = "new" | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | "over10";

export type Section = "OD" | "TP" | "OTHER";

export const ROUNDING_POLICIES = ["LINE_HALF_UP", "END_HALF_UP", "WHOLE_RUPEE_HALF_UP"] as const;
export type RoundingPolicyCode = (typeof ROUNDING_POLICIES)[number];
export function isRoundingPolicy(value: unknown): value is RoundingPolicyCode {
  return ROUNDING_POLICIES.some(code => code === value);
}

/**
 * Maps the request fuel to the tariff powertrain. Booking fuels (petrol, diesel, cng_lpg, electric)
 * are mapped by the caller, not here. Throws RangeError on a value outside the vocabulary.
 */
export function fuelToPowertrain(fuel: Fuel): Powertrain {
  switch (fuel) {
    case "ev":
      return "electric";
    case "non-ev":
      return "non_electric";
    case "bio-fuel":
      return "bio_fuel";
    default:
      throw new RangeError(`fuelToPowertrain: not a request fuel: ${JSON.stringify(fuel)}`);
  }
}

/** new → 0, n → n, over10 → 11. Throws RangeError on a value outside the vocabulary. */
export function ageToYears(age: VehicleAge): number {
  if (age === "new") return 0;
  if (age === "over10") return 11;
  if (typeof age === "number" && Number.isInteger(age) && age >= 1 && age <= 10) return age;
  throw new RangeError(`ageToYears: not a vehicle age: ${JSON.stringify(age)}`);
}
