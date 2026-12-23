// CC-01 domain: closed vocabularies and their two mappings (specs/15 "## CC-01" behaviour 3 and 4).
import { describe, expect, it } from "vitest";
import { ageToYears, fuelToPowertrain } from "./index.js";
import type {
  Fuel,
  PolicyVariant,
  Powertrain,
  RoundingPolicyCode,
  Section,
  VehicleAge,
  VehicleClass,
  Zone,
} from "./index.js";

describe("fuelToPowertrain", () => {
  it("maps the request fuel to the tariff powertrain", () => {
    expect(fuelToPowertrain("ev")).toBe("electric");
    expect(fuelToPowertrain("non-ev")).toBe("non_electric");
    expect(fuelToPowertrain("bio-fuel")).toBe("bio_fuel");
  });

  it("does not map booking fuels (the caller does)", () => {
    for (const fuel of ["petrol", "diesel", "cng_lpg", "electric", ""]) {
      // @ts-expect-error not a request fuel
      expect(() => fuelToPowertrain(fuel), fuel).toThrow(RangeError);
    }
  });
});

describe("ageToYears", () => {
  it("maps new to 0, n to n and over10 to 11", () => {
    expect(ageToYears("new")).toBe(0);
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const) {
      expect(ageToYears(n)).toBe(n);
    }
    expect(ageToYears("over10")).toBe(11);
  });

  it("rejects anything outside the vocabulary", () => {
    for (const age of [0, 11, -1, 1.5, NaN, "1", "old"]) {
      // @ts-expect-error not a vehicle age
      expect(() => ageToYears(age), String(age)).toThrow(RangeError);
    }
  });
});

// The vocabularies are types only, so there is nothing to assert at run time: vitest strips types and
// would pass whatever enums.ts contains. These lines are checked by `tsc --noEmit`, which runs before
// vitest in this package's `check` script and therefore in the root `npm run check`.
// Exact<A, B> is `true` only when A and B have the same members, so both an added member ("truck")
// and a removed one ("over10") make the assignment below a compile error.
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

const vehicleClassIsExact: Exact<
  VehicleClass,
  | "two-wheeler"
  | "two-wheeler-pcv"
  | "private-car"
  | "pcv-taxi"
  | "pcv-three-wheeler"
  | "pcv-bus"
  | "gcv-three-wheeler"
  | "gcv-four-wheeler"
  | "misc-d"
> = true;
const policyVariantIsExact: Exact<PolicyVariant, "comprehensive" | "liability_only" | "own_damage_only"> = true;
const zoneIsExact: Exact<Zone, "A" | "B" | "C"> = true;
const fuelIsExact: Exact<Fuel, "non-ev" | "ev" | "bio-fuel"> = true;
const powertrainIsExact: Exact<Powertrain, "electric" | "non_electric" | "bio_fuel" | "-"> = true;
const vehicleAgeIsExact: Exact<VehicleAge, "new" | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | "over10"> = true;
const sectionIsExact: Exact<Section, "OD" | "TP" | "OTHER"> = true;
const roundingPolicyIsExact: Exact<
  RoundingPolicyCode,
  "LINE_HALF_UP" | "END_HALF_UP" | "WHOLE_RUPEE_HALF_UP"
> = true;

// Exact itself must be able to fail, or the lines above prove nothing.
// @ts-expect-error a wider type is not exact
const widerIsNotExact: Exact<Zone | "D", "A" | "B" | "C"> = true;
// @ts-expect-error a narrower type is not exact
const narrowerIsNotExact: Exact<"A" | "B", "A" | "B" | "C"> = true;

void [
  vehicleClassIsExact,
  policyVariantIsExact,
  zoneIsExact,
  fuelIsExact,
  powertrainIsExact,
  vehicleAgeIsExact,
  sectionIsExact,
  roundingPolicyIsExact,
  widerIsNotExact,
  narrowerIsNotExact,
];
