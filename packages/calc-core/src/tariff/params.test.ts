// CC-03 tariff: ParamBag (specs/15 "## CC-03" behaviour 5 and LLD Tests: class then '*' parameter order; a missing
// key throws, never returns zero). Values are rows of the 2022-23 tariff seed (specs/reference/tariff-2022-23-seed.json).
import { describe, expect, it } from "vitest";
import { MissingTariffError, buildParamBag, parseRateCard } from "./index.js";
import type { Parameter } from "./index.js";

const card = parseRateCard({
  rateCardCode: "RC-TEST",
  validFrom: "2022-06-01",
  checksum: "-",
  bands: [],
  ownDamageRates: [],
  thirdPartyAmounts: [],
  parameters: [
    { vehicleClass: "*", parameterKey: "legal_liability_per_employee", value: "50.000", unit: "rupees" },
    { vehicleClass: "*", parameterKey: "accessories_percent", value: "4.000", unit: "percent" },
    { vehicleClass: "*", parameterKey: "imt23_percent", value: "15.000", unit: "percent" },
    { vehicleClass: "misc-d", parameterKey: "imt47_percent", value: "0.500", unit: "percent" },
    { vehicleClass: "gcv-four-wheeler", parameterKey: "legal_liability_employees_max", value: "5.000", unit: "count" },
    { vehicleClass: "private-car", parameterKey: "legal_liability_employees_max", value: "1.000", unit: "count" },
    { vehicleClass: "gcv-four-wheeler", parameterKey: "gross_vehicle_weight_surcharge_above_kg", value: "12000.000", unit: "kg" },
    { vehicleClass: "gcv-four-wheeler", parameterKey: "gross_vehicle_weight_surcharge_per_100kg", value: "27.000", unit: "rupees" },
    // A class row and a '*' row of the same key: the class row wins for that class only (test data).
    { vehicleClass: "*", parameterKey: "paid_driver", value: "50.000", unit: "rupees" },
    { vehicleClass: "two-wheeler-pcv", parameterKey: "paid_driver", value: "75.000", unit: "rupees" },
  ],
  taxRules: [],
});

describe("buildParamBag: class row, then '*' row", () => {
  it("reads a '*' row for any class", () => {
    expect(buildParamBag(card, "private-car").money("legal_liability_per_employee").toString()).toBe("50.00");
    expect(buildParamBag(card, "misc-d").percent("accessories_percent").toString()).toBe("4.000");
  });

  it("takes the class row before the '*' row", () => {
    expect(buildParamBag(card, "two-wheeler-pcv").money("paid_driver").toString()).toBe("75.00");
    expect(buildParamBag(card, "pcv-taxi").money("paid_driver").toString()).toBe("50.00");
  });

  it("reads a class row only for its class", () => {
    expect(buildParamBag(card, "gcv-four-wheeler").int("legal_liability_employees_max")).toBe(5);
    expect(buildParamBag(card, "private-car").int("legal_liability_employees_max")).toBe(1);
    expect(buildParamBag(card, "misc-d").percent("imt47_percent").toString()).toBe("0.500");
    expect(buildParamBag(card, "private-car").has("imt47_percent")).toBe(false);
  });

  it("types the read: money 2 dp, percent 3 dp, int a whole number", () => {
    const bag = buildParamBag(card, "gcv-four-wheeler");
    expect(bag.int("gross_vehicle_weight_surcharge_above_kg")).toBe(12000);
    expect(bag.money("gross_vehicle_weight_surcharge_per_100kg").toString()).toBe("27.00");
    expect(bag.percent("imt23_percent").toString()).toBe("15.000");
  });
});

describe("buildParamBag: overrides replace the base value", () => {
  const overrides: Parameter[] = [
    { vehicleClass: "private-car", parameterKey: "imt23_percent", value: "10.000", unit: "percent" },
  ];

  it("an override of a key wins over the base rows", () => {
    expect(buildParamBag(card, "private-car", overrides).percent("imt23_percent").toString()).toBe("10.000");
  });

  it("an override of another class leaves the base value", () => {
    expect(buildParamBag(card, "pcv-taxi", overrides).percent("imt23_percent").toString()).toBe("15.000");
  });
});

describe("buildParamBag: no default value in code", () => {
  const bag = buildParamBag(card, "private-car");

  it("has() is false and every read throws MissingTariffError for a missing key, never a zero", () => {
    expect(bag.has("pillion_personal_accident")).toBe(false);
    expect(() => bag.money("pillion_personal_accident")).toThrow(MissingTariffError);
    expect(() => bag.percent("pillion_personal_accident")).toThrow(MissingTariffError);
    expect(() => bag.int("pillion_personal_accident")).toThrow(MissingTariffError);
  });

  it("the error carries the code tariff_missing", () => {
    try {
      bag.money("pillion_personal_accident");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(MissingTariffError);
      expect((error as MissingTariffError).code).toBe("tariff_missing");
    }
  });
});
