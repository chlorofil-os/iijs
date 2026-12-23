// CC-11 tariff-validate: diffRateCards, the `diff_previous` report (specs/15 "## CC-11" rate-card rule
// `diff_previous`; doc 03 §10 item 5: "diff against previous card with % change report for human sign-off").
import { describe, expect, it } from "vitest";
import { Money, Percent } from "../domain/index.js";
import type { RateCard } from "../tariff/index.js";
import { diffRateCards } from "./index.js";

const A: RateCard = Object.freeze<RateCard>({
  rateCardCode: "T-A",
  validFrom: "2022-06-01",
  checksum: "-",
  bands: [{ vehicleClass: "private-car", bandKind: "age", bandCode: "upto5", lower: "0.000", upper: "6.000" }],
  ownDamageRates: [
    { vehicleClass: "private-car", zone: "A", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "1", rate: Percent.of("3.127"), isReviewRequired: false },
    { vehicleClass: "private-car", zone: "B", powertrain: "-", subclass: "-", ageSlab: "upto5", bandCode: "1", rate: Percent.of("3.039"), isReviewRequired: false },
  ],
  thirdPartyAmounts: [
    { vehicleClass: "private-car", component: "basic", powertrain: "non_electric", subclass: "-", bandCode: "1", tenureYears: 1, amount: Money.of("2072.00"), isReviewRequired: false },
  ],
  parameters: [{ vehicleClass: "*", parameterKey: "accessories_percent", value: "4.000", unit: "percent" }],
  taxRules: [{ vehicleClass: "*", premiumLineCode: "*", taxGroupCode: "STD", rate: Percent.of("18.000") }],
});

describe("CC-11 diffRateCards", () => {
  it("a card against itself has no difference", () => {
    expect(diffRateCards(A, A)).toEqual([]);
  });

  it("a changed cell carries from, to and the percentage change at 3 dp", () => {
    const b: RateCard = {
      ...A,
      ownDamageRates: A.ownDamageRates.map((r) => (r.zone === "A" ? { ...r, rate: Percent.of("6.254") } : r)),
      thirdPartyAmounts: A.thirdPartyAmounts.map((r) => ({ ...r, amount: Money.of("2000.00") })),
    };
    expect(diffRateCards(A, b)).toEqual([
      { table: "own_damage_rates", key: "private-car/A/-/-/upto5/1", from: "3.127", to: "6.254", changePercent: "100.000" },
      // (2000 − 2072) / 2072 × 100 = −3.4749…
      { table: "third_party_amounts", key: "private-car/basic/non_electric/-/1/1", from: "2072.00", to: "2000.00", changePercent: "-3.475" },
    ]);
  });

  it("a removed row has no `to`, an added row has no `from`, and neither has a percentage", () => {
    const b: RateCard = {
      ...A,
      ownDamageRates: A.ownDamageRates.filter((r) => r.zone === "A"),
      parameters: [...A.parameters, { vehicleClass: "*", parameterKey: "imt23_percent", value: "15.000", unit: "percent" }],
    };
    expect(diffRateCards(A, b)).toEqual([
      { table: "own_damage_rates", key: "private-car/B/-/-/upto5/1", from: "3.039" },
      { table: "parameters", key: "*/imt23_percent", to: "15.000" },
    ]);
  });

  it("a change from zero has no percentage", () => {
    const zero: RateCard = { ...A, parameters: [{ ...A.parameters[0]!, value: "0.000" }] };
    expect(diffRateCards(zero, A)).toEqual([{ table: "parameters", key: "*/accessories_percent", from: "0.000", to: "4.000" }]);
  });

  it("tables are listed in a fixed order: bands, OD, TP, parameters, tax rules", () => {
    const b: RateCard = {
      ...A,
      taxRules: A.taxRules.map((r) => ({ ...r, rate: Percent.of("12.000") })),
      parameters: A.parameters.map((p) => ({ ...p, value: "5.000" })),
      bands: A.bands.map((x) => ({ ...x, upper: "5.000" })),
    };
    expect(diffRateCards(A, b).map((d) => d.table)).toEqual(["bands", "parameters", "tax_rules"]);
  });
});
