// CC-05 capability: guideline narrowing (specs/15 "## CC-05" behaviour 4; Tests: guideline narrowing).
// A guideline can switch a capability off or bound it, never add one (doc 03 §3).
import { describe, expect, it } from "vitest";
import type { VehicleClass } from "../domain/index.js";
import { CAPABILITY_KEYS, allCapabilities, effectiveCapability, getCapability, toClassSchema } from "./index.js";
import type { OptionLists, RegulatoryGuideline_Like } from "./index.js";

const LISTS: OptionLists = {
  ncbPercents: ["0", "20"],
  loadingPercents: ["10"],
  discountPercentRange: { min: "0", max: "50" },
  voluntaryDeductibles: ["0", "500"],
  passengerCoverAmounts: ["100000"],
};

/** A guideline that switches the listed `class:key` pairs off and bounds the listed maxima. */
function guideline(off: string[] = [], max: Record<string, number> = {}): RegulatoryGuideline_Like {
  return {
    isCapabilityAllowed: (cls: VehicleClass, key: string) => !off.includes(`${cls}:${key}`),
    capabilityMax: (cls: VehicleClass, key: string) => max[`${cls}:${key}`],
  };
}

describe("effectiveCapability", () => {
  it("is the code capability when the guideline allows everything", () => {
    for (const c of allCapabilities()) {
      expect(effectiveCapability(c.cls, guideline()), c.cls).toEqual(c);
    }
  });

  it("returns a new object and leaves the shared capability untouched", () => {
    const before: unknown = JSON.parse(JSON.stringify(getCapability("private-car")));
    const narrowed = effectiveCapability("private-car", guideline(["private-car:cng_kit", "private-car:imt23"]));
    expect(narrowed).not.toBe(getCapability("private-car"));
    expect(getCapability("private-car")).toEqual(before);
  });

  it("switches off a feature the guideline does not allow, for that class only", () => {
    const g = guideline(["private-car:cng_kit", "private-car:geo_extension", "private-car:zero_dep"]);
    const car = effectiveCapability("private-car", g);
    expect(car.features.cng_kit).toBeNull();
    expect(car.features.geo_extension).toBe(false);
    expect(car.features.zero_dep).toBeNull();
    expect(car.features.accessories).toEqual(getCapability("private-car").features.accessories);
    expect(effectiveCapability("pcv-taxi", g).features.cng_kit).toEqual({ fuels: ["non-ev"] });
  });

  it("removes a policy variant the guideline switches off", () => {
    const car = effectiveCapability("private-car", guideline(["private-car:variant.own_damage_only"]));
    expect(car.variants).toEqual(["comprehensive", "liability_only"]);
  });

  it("lowers the employee maximum to a bound, never raises it", () => {
    expect(effectiveCapability("pcv-bus", guideline([], { "pcv-bus:ll_employees": 3 })).features.ll_employees).toEqual({
      max: 3,
    });
    expect(effectiveCapability("pcv-bus", guideline([], { "pcv-bus:ll_employees": 9 })).features.ll_employees).toEqual({
      max: 5,
    });
    expect(effectiveCapability("pcv-bus", guideline([], { "pcv-bus:ll_employees": 0 })).features.ll_employees).toBeNull();
  });

  it("only switches off when the guideline gives no bound", () => {
    const g: RegulatoryGuideline_Like = { isCapabilityAllowed: () => true };
    expect(effectiveCapability("gcv-four-wheeler", g).features.ll_employees).toEqual({ max: 5 });
  });

  it("cannot add a capability the class does not have", () => {
    const tw = effectiveCapability("two-wheeler", guideline());
    expect(tw.features.paid_driver).toBe(false);
    expect(tw.features.ll_employees).toBeNull();
    expect(effectiveCapability("pcv-taxi", guideline()).variants).not.toContain("own_damage_only");
  });

  it("keeps the steps: each step tests its feature (CC-09)", () => {
    const car = effectiveCapability("private-car", guideline(["private-car:cng_kit"]));
    expect(car.steps).toEqual(getCapability("private-car").steps);
  });

  it("feeds the served schema: a switched-off feature has no field", () => {
    const g = guideline(["private-car:cng_kit", "private-car:variant.own_damage_only"], {
      "gcv-four-wheeler:ll_employees": 2,
    });
    const car = toClassSchema(effectiveCapability("private-car", g), LISTS);
    expect(car.fields.some((f) => f.field.startsWith("inputs.cng_lpg_kit"))).toBe(false);
    expect(car.fields.find((f) => f.field === "policy_variant")?.options).toEqual(["comprehensive", "liability_only"]);
    const gcv = toClassSchema(effectiveCapability("gcv-four-wheeler", g), LISTS);
    expect(gcv.fields.find((f) => f.field === "inputs.ll_employees")?.limits?.max).toBe("2");
  });

  it("keeps the paid-driver / employee invariant under any guideline", () => {
    for (const c of allCapabilities()) {
      const e = effectiveCapability(c.cls, guideline([], { [`${c.cls}:ll_employees`]: 1 }));
      expect(e.features.paid_driver && e.features.ll_employees !== null, c.cls).toBe(false);
    }
  });
});

describe("CAPABILITY_KEYS", () => {
  it("names every feature key and every policy variant", () => {
    expect([...CAPABILITY_KEYS].sort()).toEqual(
      [
        ...Object.keys(getCapability("two-wheeler").features),
        "variant.comprehensive",
        "variant.liability_only",
        "variant.own_damage_only",
      ].sort(),
    );
  });
});
