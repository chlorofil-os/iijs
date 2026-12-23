// CC-05 capability: the nine capability objects (specs/15 "## CC-05" Tests: matrix snapshot per class against
// reference/calc-rules.md §3; the paid-driver/employee invariant; SAOD only on the two classes).
// The expected values below are transcribed from calc-rules §3 and the CC-05 table, not from the class files.
import { describe, expect, it } from "vitest";
import type { Fuel, PolicyVariant, VehicleClass, Zone } from "../domain/index.js";
import { allCapabilities, getCapability } from "./index.js";
import type { Capability, PassengerCoverKind, StepCode } from "./index.js";

const CLASSES: VehicleClass[] = [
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

const ADDONS = ["zero_dep", "engine_protector", "consumable", "rti", "towing_rsa", "ncb_protect", "ev_battery_protect"];

/** One row of calc-rules §3 per class, in the shape the capability carries it. */
interface MatrixRow {
  insuredValueBasis: "idv" | "sum_insured";
  zones: Zone[];
  fuels: Fuel[];
  bandCount: number | null;
  subclass: string[] | null;
  gvw: boolean;
  miscdTypes: string[] | null;
  variants: PolicyVariant[];
  newTpTenureYears: number;
  voluntaryDeductible: boolean;
  pillionPa: boolean;
  paidDriver: boolean;
  passengerCover: PassengerCoverKind | null;
  llEmployeesMax: number | null;
  geoExtension: boolean;
  imt23: boolean;
  cngKit: boolean;
  accessories: boolean;
  gvwSurcharge: boolean;
  miscdImt: boolean;
  busPassengerLoad: boolean;
}

const COMP_LO: PolicyVariant[] = ["comprehensive", "liability_only"];
const COMP_LO_SAOD: PolicyVariant[] = ["comprehensive", "liability_only", "own_damage_only"];
const EV_NON_EV: Fuel[] = ["non-ev", "ev"];

const MATRIX: Record<VehicleClass, MatrixRow> = {
  "two-wheeler": {
    insuredValueBasis: "idv", zones: ["A", "B"], fuels: EV_NON_EV, bandCount: 4, subclass: null, gvw: false,
    miscdTypes: null, variants: COMP_LO_SAOD, newTpTenureYears: 5, voluntaryDeductible: true, pillionPa: true,
    paidDriver: false, passengerCover: null, llEmployeesMax: null, geoExtension: false, imt23: false,
    cngKit: false, accessories: false, gvwSurcharge: false, miscdImt: false, busPassengerLoad: false,
  },
  "two-wheeler-pcv": {
    insuredValueBasis: "idv", zones: ["A", "B"], fuels: EV_NON_EV, bandCount: 4, subclass: null, gvw: false,
    miscdTypes: null, variants: COMP_LO, newTpTenureYears: 1, voluntaryDeductible: false, pillionPa: false,
    paidDriver: true, passengerCover: "required", llEmployeesMax: null, geoExtension: false, imt23: false,
    cngKit: false, accessories: false, gvwSurcharge: false, miscdImt: false, busPassengerLoad: false,
  },
  "private-car": {
    insuredValueBasis: "idv", zones: ["A", "B"], fuels: EV_NON_EV, bandCount: 3, subclass: null, gvw: false,
    miscdTypes: null, variants: COMP_LO_SAOD, newTpTenureYears: 3, voluntaryDeductible: false, pillionPa: false,
    paidDriver: false, passengerCover: "count_with_pa_sum_insured", llEmployeesMax: 1, geoExtension: true,
    imt23: false, cngKit: true, accessories: true, gvwSurcharge: false, miscdImt: false, busPassengerLoad: false,
  },
  "pcv-taxi": {
    insuredValueBasis: "idv", zones: ["A", "B"], fuels: EV_NON_EV, bandCount: 3, subclass: null, gvw: false,
    miscdTypes: null, variants: COMP_LO, newTpTenureYears: 1, voluntaryDeductible: false, pillionPa: false,
    paidDriver: false, passengerCover: "count", llEmployeesMax: 1, geoExtension: true, imt23: false,
    cngKit: true, accessories: true, gvwSurcharge: false, miscdImt: false, busPassengerLoad: false,
  },
  "pcv-three-wheeler": {
    insuredValueBasis: "sum_insured", zones: ["A", "B", "C"], fuels: EV_NON_EV, bandCount: null,
    subclass: ["upto6", "6to17", "gt17"], gvw: false, miscdTypes: null, variants: COMP_LO, newTpTenureYears: 1,
    voluntaryDeductible: false, pillionPa: false, paidDriver: false, passengerCover: "count", llEmployeesMax: 5,
    geoExtension: true, imt23: true, cngKit: true, accessories: true, gvwSurcharge: false, miscdImt: false,
    busPassengerLoad: false,
  },
  "pcv-bus": {
    insuredValueBasis: "sum_insured", zones: ["A", "B", "C"], fuels: EV_NON_EV, bandCount: null,
    subclass: ["public", "school"], gvw: false, miscdTypes: null, variants: COMP_LO, newTpTenureYears: 1,
    voluntaryDeductible: false, pillionPa: false, paidDriver: false, passengerCover: "count", llEmployeesMax: 5,
    geoExtension: true, imt23: true, cngKit: true, accessories: true, gvwSurcharge: false, miscdImt: false,
    busPassengerLoad: true,
  },
  "gcv-three-wheeler": {
    insuredValueBasis: "sum_insured", zones: ["A", "B", "C"], fuels: EV_NON_EV, bandCount: null,
    subclass: ["private", "public"], gvw: false, miscdTypes: null, variants: COMP_LO, newTpTenureYears: 1,
    voluntaryDeductible: false, pillionPa: false, paidDriver: false, passengerCover: null, llEmployeesMax: 2,
    geoExtension: true, imt23: true, cngKit: true, accessories: true, gvwSurcharge: false, miscdImt: false,
    busPassengerLoad: false,
  },
  "gcv-four-wheeler": {
    insuredValueBasis: "sum_insured", zones: ["A", "B", "C"], fuels: ["non-ev", "ev", "bio-fuel"], bandCount: null,
    subclass: ["private", "public"], gvw: true, miscdTypes: null, variants: COMP_LO, newTpTenureYears: 1,
    voluntaryDeductible: false, pillionPa: false, paidDriver: false, passengerCover: null, llEmployeesMax: 5,
    geoExtension: true, imt23: true, cngKit: true, accessories: true, gvwSurcharge: true, miscdImt: false,
    busPassengerLoad: false,
  },
  "misc-d": {
    insuredValueBasis: "sum_insured", zones: ["A", "B", "C"], fuels: [], bandCount: null, subclass: null, gvw: false,
    miscdTypes: ["tractor_with_trailer", "tractor_without_trailer", "hearse", "ambulance", "construction_equipment"],
    variants: COMP_LO, newTpTenureYears: 1, voluntaryDeductible: false, pillionPa: false, paidDriver: false,
    passengerCover: null, llEmployeesMax: 5, geoExtension: true, imt23: true, cngKit: false, accessories: false,
    gvwSurcharge: false, miscdImt: true, busPassengerLoad: false,
  },
};

/** The step order of specs/15 "## CC-09" (the step table). */
const CC09_ORDER: StepCode[] = [
  "od_rate",
  "tp_rate",
  "voluntary_deductible",
  "bus_passenger_load",
  "miscd_imt46_47",
  "cng_kit",
  "accessories",
  "gvw_surcharge",
  "imt23",
  "ncb",
  "commercial_discount",
  "addons",
  "miscd_imt34_44",
  "tp_items",
  "net_before_loading",
  "loading",
  "gst",
  "final",
];

function rowOf(c: Capability): MatrixRow {
  const f = c.features;
  return {
    insuredValueBasis: c.insuredValueBasis,
    zones: c.zones,
    fuels: c.fuels,
    bandCount: c.band === null ? null : c.band.count,
    subclass: c.subclass === null ? null : c.subclass.options,
    gvw: c.gvw,
    miscdTypes: c.miscdTypes,
    variants: c.variants,
    newTpTenureYears: c.newTpTenureYears,
    voluntaryDeductible: f.voluntary_deductible,
    pillionPa: f.pillion_pa,
    paidDriver: f.paid_driver,
    passengerCover: f.passenger_cover === null ? null : f.passenger_cover.kind,
    llEmployeesMax: f.ll_employees === null ? null : f.ll_employees.max,
    geoExtension: f.geo_extension,
    imt23: f.imt23,
    cngKit: f.cng_kit !== null,
    accessories: f.accessories !== null,
    gvwSurcharge: f.gvw_surcharge,
    miscdImt: f.miscd_imt,
    busPassengerLoad: f.bus_passenger_load,
  };
}

describe("the nine capabilities", () => {
  it("exist, one per class, in the class order", () => {
    expect(allCapabilities().map((c) => c.cls)).toEqual(CLASSES);
    for (const cls of CLASSES) expect(getCapability(cls).cls).toBe(cls);
  });

  it("refuse a slug that is not a vehicle class", () => {
    // @ts-expect-error not a vehicle class
    expect(() => getCapability("tractor")).toThrow(RangeError);
  });

  it("are read-only and shared", () => {
    const c = getCapability("private-car");
    expect(getCapability("private-car")).toBe(c);
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.features)).toBe(true);
    expect(Object.isFrozen(c.zones)).toBe(true);
  });
});

describe("matrix per class against calc-rules §3", () => {
  for (const cls of CLASSES) {
    it(cls, () => {
      expect(rowOf(getCapability(cls))).toEqual(MATRIX[cls]);
    });
  }

  it("NCB, loading or discount and the zero-dep group are offered on every class", () => {
    for (const c of allCapabilities()) {
      expect(c.features.ncb, c.cls).toBe(true);
      expect(c.features.adjustment, c.cls).toBe(true);
      expect(c.features.cpa, c.cls).toBe(true);
      expect(c.features.zero_dep?.addons, c.cls).toEqual(ADDONS);
    }
  });

  it("the CNG/LPG kit is offered for non-EV only; accessories for EV too", () => {
    for (const c of allCapabilities()) {
      if (c.features.cng_kit !== null) {
        expect(c.features.cng_kit.fuels, c.cls).toEqual(["non-ev"]);
      }
      if (c.features.accessories !== null) {
        expect(c.features.accessories.fuels, c.cls).toContain("ev");
        expect(c.features.accessories.fuels, c.cls).toEqual(c.fuels);
      }
    }
  });

  it("two-wheeler, two-wheeler-pcv and private-car use the private age slabs (calc-rules §4), every other class the commercial ones", () => {
    for (const c of allCapabilities()) {
      const expected = ["two-wheeler", "two-wheeler-pcv", "private-car"].includes(c.cls) ? "private" : "commercial";
      expect(c.ageSlabGroup, c.cls).toBe(expected);
    }
  });

  it("a band is engine capacity for non-EV and motor power for EV", () => {
    for (const c of allCapabilities()) {
      if (c.band !== null) {
        expect(c.band.nonEv, c.cls).toBe("engine_capacity");
        expect(c.band.ev, c.cls).toBe("power_output");
      }
    }
  });
});

describe("invariants", () => {
  it("no class offers both paid driver and employee liability (doc 03 §9)", () => {
    for (const c of allCapabilities()) {
      expect(c.features.paid_driver && c.features.ll_employees !== null, c.cls).toBe(false);
    }
  });

  it("paid driver is offered on two-wheeler-pcv only", () => {
    expect(allCapabilities().filter((c) => c.features.paid_driver).map((c) => c.cls)).toEqual(["two-wheeler-pcv"]);
  });

  it("stand-alone own damage (SAOD) is offered on two-wheeler and private-car only", () => {
    expect(allCapabilities().filter((c) => c.variants.includes("own_damage_only")).map((c) => c.cls)).toEqual([
      "two-wheeler",
      "private-car",
    ]);
  });

  it("every class offers comprehensive and liability only", () => {
    for (const c of allCapabilities()) {
      expect(c.variants, c.cls).toContain("comprehensive");
      expect(c.variants, c.cls).toContain("liability_only");
    }
  });
});

describe("steps", () => {
  it("are an ordered subset of the CC-09 step list without repeats", () => {
    for (const c of allCapabilities()) {
      const positions = c.steps.map((s) => CC09_ORDER.indexOf(s));
      expect(positions, c.cls).not.toContain(-1);
      for (let i = 1; i < positions.length; i++) {
        expect(positions[i]! > positions[i - 1]!, `${c.cls}: ${c.steps[i]}`).toBe(true);
      }
    }
  });

  it("hold every common step and each feature step exactly when the feature is offered", () => {
    const common: StepCode[] = [
      "od_rate",
      "tp_rate",
      "ncb",
      "commercial_discount",
      "addons",
      "tp_items",
      "net_before_loading",
      "loading",
      "gst",
      "final",
    ];
    for (const c of allCapabilities()) {
      const f = c.features;
      for (const s of common) expect(c.steps, `${c.cls}: ${s}`).toContain(s);
      const featureSteps: [StepCode, boolean][] = [
        ["voluntary_deductible", f.voluntary_deductible],
        ["bus_passenger_load", f.bus_passenger_load],
        ["miscd_imt46_47", f.miscd_imt],
        ["cng_kit", f.cng_kit !== null],
        ["accessories", f.accessories !== null],
        ["gvw_surcharge", f.gvw_surcharge],
        ["imt23", f.imt23],
        ["miscd_imt34_44", f.miscd_imt],
      ];
      for (const [step, offered] of featureSteps) {
        expect(c.steps.includes(step), `${c.cls}: ${step}`).toBe(offered);
      }
    }
  });
});
