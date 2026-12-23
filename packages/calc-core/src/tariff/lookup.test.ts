// CC-03 tariff: band, age-slab, own-damage and third-party lookups (specs/15 "## CC-03" LLD Tests; doc 03 §7,
// specs/11 §3 M-4, specs/reference/reference-lists.md, specs/reference/calc-rules.md §3).
//
// The card is written here from the band wording of doc 03 §7 ("exceeding the lower edge, not exceeding the upper
// edge") and the age slabs of the tariff seed (whole years, `[lower, upper)`); the rates and amounts are cells of
// the 2022-23 seed. It is built in the test, not read from the seed file, so that src/ stays free of node I/O.
// The same edges on the seeded cards themselves are checked in test/seed-bands.test.ts.
import { describe, expect, it } from "vitest";
import type { VehicleAge, VehicleClass } from "../domain/index.js";
import {
  MissingTariffError,
  lookupOwnDamageRate,
  lookupThirdPartyAmount,
  parseRateCard,
  resolveAgeSlab,
  resolveBand,
} from "./index.js";

type BandRow = { vehicleClass: VehicleClass; bandKind: string; bandCode: string; lower: string; upper: string | null };

function bandsOf(vehicleClass: VehicleClass, bandKind: string, edges: string[], codes: string[]): BandRow[] {
  return codes.map((bandCode, i) => ({
    vehicleClass,
    bandKind,
    bandCode,
    lower: edges[i] as string,
    upper: edges[i + 1] ?? null,
  }));
}

const WHOLE_LIFE_AGE = ["upto5", "5to10", "above10"];
const COMMERCIAL_AGE = ["upto5", "5to7", "above7"];

const document = {
  rateCardCode: "RC-TEST",
  validFrom: "2022-06-01",
  checksum: "-",
  bands: [
    // Age slabs: two-wheeler and private car up to 5, 5 to 10, above 10; commercial classes up to 5, 5 to 7, above 7.
    ...bandsOf("two-wheeler", "age", ["0.000", "6.000", "11.000"], WHOLE_LIFE_AGE),
    ...bandsOf("private-car", "age", ["0.000", "6.000", "11.000"], WHOLE_LIFE_AGE),
    ...bandsOf("pcv-taxi", "age", ["0.000", "6.000", "8.000"], COMMERCIAL_AGE),
    ...bandsOf("gcv-four-wheeler", "age", ["0.000", "6.000", "8.000"], COMMERCIAL_AGE),
    // Engine, power and weight: lower < value <= upper.
    ...bandsOf("two-wheeler", "engine_capacity", ["0.000", "75.000", "150.000", "350.000"], ["1", "2", "3", "4"]),
    ...bandsOf("two-wheeler", "power_output", ["0.000", "3.000", "7.000", "16.000"], ["1", "2", "3", "4"]),
    ...bandsOf("private-car", "engine_capacity", ["0.000", "1000.000", "1500.000"], ["1", "2", "3"]),
    ...bandsOf("private-car", "power_output", ["0.000", "30.000", "65.000"], ["1", "2", "3"]),
    ...bandsOf(
      "gcv-four-wheeler",
      "gross_vehicle_weight",
      ["0.000", "7500.000", "12000.000", "20000.000", "40000.000"],
      ["0", "1", "2", "3", "4"],
    ),
    // Seats: whole numbers, lower <= value < upper (M-4).
    ...bandsOf("pcv-bus", "seating_capacity", ["0.000", "19.000", "37.000", "61.000"], ["upto18", "19to36", "37to60", "over60"]),
  ],
  ownDamageRates: [
    // No own-damage cell is split by fuel: one '-' row serves every powertrain.
    { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "2", rate: "3.280", isReviewRequired: false },
    { vehicleClass: "pcv-three-wheeler", zone: "C", powertrain: "-", subclass: "upto6", ageSlab: "upto5", bandCode: "-", rate: "1.260", isReviewRequired: false },
    // An exact-powertrain row next to a '-' row of the same cell: the exact row wins (the electric row is test
    // data only; the seed has none).
    { vehicleClass: "two-wheeler", zone: "A", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "1", rate: "1.708", isReviewRequired: false },
    { vehicleClass: "two-wheeler", zone: "A", powertrain: "electric", subclass: "-", ageSlab: "upto5", bandCode: "1", rate: "1.500", isReviewRequired: true },
  ],
  thirdPartyAmounts: [
    // Split by fuel.
    { vehicleClass: "private-car", component: "basic_third_party", powertrain: "non_electric", subclass: "-", bandCode: "2", tenureYears: 1, amount: "3221.00", isReviewRequired: false },
    { vehicleClass: "private-car", component: "basic_third_party", powertrain: "electric", subclass: "-", bandCode: "2", tenureYears: 1, amount: "2904.00", isReviewRequired: false },
    // Not split by fuel (misc-d).
    { vehicleClass: "misc-d", component: "basic_third_party", powertrain: "-", subclass: "ambulance", bandCode: "-", tenureYears: 1, amount: "7267.00", isReviewRequired: false },
  ],
  parameters: [],
  taxRules: [],
};

const card = parseRateCard(document);

describe("resolveBand: engine, power and weight bands are lower < value <= upper", () => {
  const cases: Array<[VehicleClass, "engine_capacity" | "power_output" | "gross_vehicle_weight", string, string]> = [
    ["two-wheeler", "engine_capacity", "75", "1"],
    ["two-wheeler", "engine_capacity", "76", "2"],
    ["two-wheeler", "engine_capacity", "150", "2"],
    ["two-wheeler", "engine_capacity", "151", "3"],
    ["two-wheeler", "engine_capacity", "350", "3"],
    ["two-wheeler", "engine_capacity", "351", "4"],
    ["private-car", "engine_capacity", "1000", "1"],
    ["private-car", "engine_capacity", "1001", "2"],
    ["private-car", "engine_capacity", "1500", "2"],
    ["private-car", "engine_capacity", "1501", "3"],
    ["two-wheeler", "power_output", "3", "1"],
    ["two-wheeler", "power_output", "3.001", "2"],
    ["two-wheeler", "power_output", "3.5", "2"],
    ["private-car", "power_output", "30", "1"],
    ["private-car", "power_output", "30.001", "2"],
    ["private-car", "power_output", "31", "2"],
    ["gcv-four-wheeler", "gross_vehicle_weight", "7500", "0"],
    ["gcv-four-wheeler", "gross_vehicle_weight", "7501", "1"],
    ["gcv-four-wheeler", "gross_vehicle_weight", "12000", "1"],
    ["gcv-four-wheeler", "gross_vehicle_weight", "12001", "2"],
    ["gcv-four-wheeler", "gross_vehicle_weight", "15000", "2"],
    ["gcv-four-wheeler", "gross_vehicle_weight", "40001", "4"],
  ];
  for (const [cls, kind, value, band] of cases) {
    it(`${cls} ${kind} ${value} is band ${band}`, () => {
      expect(resolveBand(card, cls, kind, value)).toBe(band);
    });
  }

  it("an open-ended last band holds any value above its lower edge", () => {
    expect(resolveBand(card, "two-wheeler", "engine_capacity", "1800")).toBe("4");
    expect(resolveBand(card, "private-car", "engine_capacity", "4999")).toBe("3");
  });

  it("a value at the lower edge of the first band is in no band (it does not exceed it)", () => {
    expect(() => resolveBand(card, "two-wheeler", "engine_capacity", "0")).toThrow(MissingTariffError);
  });
});

describe("resolveBand: seating bands are whole-number lower <= value < upper", () => {
  it("18 seats is upto18, 19 is 19to36, 60 is 37to60, 61 is over60", () => {
    expect(resolveBand(card, "pcv-bus", "seating_capacity", "18")).toBe("upto18");
    expect(resolveBand(card, "pcv-bus", "seating_capacity", "19")).toBe("19to36");
    expect(resolveBand(card, "pcv-bus", "seating_capacity", "60")).toBe("37to60");
    expect(resolveBand(card, "pcv-bus", "seating_capacity", "61")).toBe("over60");
  });
});

describe("resolveAgeSlab: whole years after rounding up, new in the first slab, over10 in the last", () => {
  const cases: Array<[VehicleClass, VehicleAge, string]> = [
    // Two-wheeler and private car.
    ["two-wheeler", "new", "upto5"],
    ["two-wheeler", 5, "upto5"],
    ["two-wheeler", 6, "5to10"],
    ["two-wheeler", 7, "5to10"],
    ["two-wheeler", 8, "5to10"],
    ["two-wheeler", 10, "5to10"],
    ["two-wheeler", "over10", "above10"],
    ["private-car", 1, "upto5"],
    ["private-car", 5, "upto5"],
    ["private-car", 6, "5to10"],
    ["private-car", "over10", "above10"],
    // Commercial classes.
    ["pcv-taxi", "new", "upto5"],
    ["pcv-taxi", 5, "upto5"],
    ["pcv-taxi", 6, "5to7"],
    ["pcv-taxi", 7, "5to7"],
    ["pcv-taxi", 8, "above7"],
    ["pcv-taxi", "over10", "above7"],
    ["gcv-four-wheeler", 5, "upto5"],
    ["gcv-four-wheeler", 6, "5to7"],
    ["gcv-four-wheeler", 7, "5to7"],
    ["gcv-four-wheeler", 8, "above7"],
  ];
  for (const [cls, age, slab] of cases) {
    it(`${cls} age ${String(age)} is ${slab}`, () => {
      expect(resolveAgeSlab(card, cls, age)).toBe(slab);
    });
  }

  it("a class with no age bands throws MissingTariffError", () => {
    expect(() => resolveAgeSlab(card, "misc-d", 3)).toThrow(MissingTariffError);
  });
});

describe("lookupOwnDamageRate", () => {
  it("returns the rate and review flag of the cell", () => {
    const found = lookupOwnDamageRate(card, {
      cls: "private-car", zone: "A", powertrain: "non_electric", subclass: "-", ageSlab: "upto5", band: "2",
    });
    expect(found.rate.toString()).toBe("3.280");
    expect(found.isReviewRequired).toBe(false);
  });

  it("falls back from the exact powertrain to '-' (no row is duplicated per fuel)", () => {
    for (const powertrain of ["electric", "non_electric", "bio_fuel", "-"] as const) {
      const found = lookupOwnDamageRate(card, {
        cls: "pcv-three-wheeler", zone: "C", powertrain, subclass: "upto6", ageSlab: "upto5", band: "-",
      });
      expect(found.rate.toString()).toBe("1.260");
    }
  });

  it("takes the exact powertrain before '-'", () => {
    const key = { cls: "two-wheeler", zone: "A", subclass: "-", ageSlab: "upto5", band: "1" } as const;
    expect(lookupOwnDamageRate(card, { ...key, powertrain: "electric" }).rate.toString()).toBe("1.500");
    expect(lookupOwnDamageRate(card, { ...key, powertrain: "electric" }).isReviewRequired).toBe(true);
    expect(lookupOwnDamageRate(card, { ...key, powertrain: "non_electric" }).rate.toString()).toBe("1.708");
  });

  it("throws MissingTariffError for a missing cell, never a zero", () => {
    const missing = () =>
      lookupOwnDamageRate(card, {
        cls: "private-car", zone: "B", powertrain: "non_electric", subclass: "-", ageSlab: "upto5", band: "2",
      });
    expect(missing).toThrow(MissingTariffError);
    try {
      missing();
    } catch (error) {
      expect((error as MissingTariffError).code).toBe("tariff_missing");
    }
  });
});

describe("lookupThirdPartyAmount", () => {
  it("returns the amount of the exact powertrain", () => {
    const key = { cls: "private-car", component: "basic_third_party", subclass: "-", band: "2", tenureYears: 1 } as const;
    expect(lookupThirdPartyAmount(card, { ...key, powertrain: "non_electric" }).amount.toString()).toBe("3221.00");
    expect(lookupThirdPartyAmount(card, { ...key, powertrain: "electric" }).amount.toString()).toBe("2904.00");
  });

  it("falls back to '-' for a cell not split by fuel", () => {
    const found = lookupThirdPartyAmount(card, {
      cls: "misc-d", component: "basic_third_party", powertrain: "non_electric", subclass: "ambulance", band: "-", tenureYears: 1,
    });
    expect(found.amount.toString()).toBe("7267.00");
    expect(found.isReviewRequired).toBe(false);
  });

  it("does not fall back from one fuel to another", () => {
    expect(() =>
      lookupThirdPartyAmount(card, {
        cls: "private-car", component: "basic_third_party", powertrain: "bio_fuel", subclass: "-", band: "2", tenureYears: 1,
      }),
    ).toThrow(MissingTariffError);
  });

  it("throws MissingTariffError for a missing tenure, never a zero", () => {
    expect(() =>
      lookupThirdPartyAmount(card, {
        cls: "private-car", component: "basic_third_party", powertrain: "non_electric", subclass: "-", band: "2", tenureYears: 3,
      }),
    ).toThrow(MissingTariffError);
  });
});

describe("missing bands", () => {
  it("a class or kind with no bands throws MissingTariffError", () => {
    expect(() => resolveBand(card, "misc-d", "engine_capacity", "100")).toThrow(MissingTariffError);
    expect(() => resolveBand(card, "private-car", "gross_vehicle_weight", "100")).toThrow(MissingTariffError);
  });
});
