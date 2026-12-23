// CC-07 tax: the tests of the LLD "Tests" list (specs/15 "## CC-07"; doc 03 §5; OQ-03, OQ-36).
// (confirm) The file lives in test/, not src/tax/, because it reads the seeded cards through test/fixtures,
// which needs the node types that only tsconfig.test.json carries.
import { describe, expect, it } from "vitest";
import { Money, Percent } from "../src/domain/index.js";
import type { VehicleClass } from "../src/domain/index.js";
import { getRoundingPolicy } from "../src/rounding/index.js";
import { MissingTariffError, TariffFormatError } from "../src/tariff/index.js";
import type { RateCard, TaxRule } from "../src/tariff/index.js";
import { computeTax, resolveTaxRule } from "../src/tax/index.js";
import type { TaxableLine } from "../src/tax/index.js";
import { rateCard } from "./fixtures/tariff.js";

const BASE = rateCard("RC-2022-23");

function rule(vehicleClass: VehicleClass | "*", premiumLineCode: string, taxGroupCode: string, rate: string): TaxRule {
  return { vehicleClass, premiumLineCode, taxGroupCode, rate: Percent.of(rate) };
}

function cardWith(taxRules: readonly TaxRule[]): RateCard {
  return { ...BASE, rateCardCode: "RC-TEST", taxRules };
}

function line(amount: string, tax_group?: string, rate?: string): TaxableLine {
  return rate === undefined ? { amount: Money.of(amount), tax_group } : { amount: Money.of(amount), tax_group, tax_rate: Percent.of(rate) };
}

const plain = (r: { group: string; rate: Percent }) => ({ group: r.group, rate: r.rate.toString() });

describe("resolveTaxRule: the resolution order (OQ-36)", () => {
  const all = [
    rule("private-car", "cpa", "CLASS_LINE", "1"),
    rule("private-car", "*", "CLASS_ANY", "2"),
    rule("*", "cpa", "ANY_LINE", "3"),
    rule("*", "*", "ANY_ANY", "4"),
  ];

  it("takes (class, line) first", () => {
    expect(plain(resolveTaxRule(cardWith(all), "private-car", "cpa"))).toEqual({ group: "CLASS_LINE", rate: "1.000" });
  });

  it("falls back to (class, '*')", () => {
    expect(plain(resolveTaxRule(cardWith(all.slice(1)), "private-car", "cpa"))).toEqual({ group: "CLASS_ANY", rate: "2.000" });
    // Another line of the same class misses (class, line) even on the full card.
    expect(plain(resolveTaxRule(cardWith(all), "private-car", "basic_od"))).toEqual({ group: "CLASS_ANY", rate: "2.000" });
  });

  it("falls back to ('*', line)", () => {
    expect(plain(resolveTaxRule(cardWith(all.slice(2)), "private-car", "cpa"))).toEqual({ group: "ANY_LINE", rate: "3.000" });
    // Another class misses both class-specific rules even on the full card.
    expect(plain(resolveTaxRule(cardWith(all), "two-wheeler", "cpa"))).toEqual({ group: "ANY_LINE", rate: "3.000" });
  });

  it("falls back to ('*', '*')", () => {
    expect(plain(resolveTaxRule(cardWith(all.slice(3)), "private-car", "cpa"))).toEqual({ group: "ANY_ANY", rate: "4.000" });
    expect(plain(resolveTaxRule(cardWith(all), "two-wheeler", "basic_od"))).toEqual({ group: "ANY_ANY", rate: "4.000" });
  });

  it("throws MissingTariffError (tariff_missing) on a complete miss, never a silent 0%", () => {
    const card = cardWith([rule("private-car", "cpa", "STD", "18"), rule("*", "basic_od", "STD", "18")]);
    expect(() => resolveTaxRule(card, "two-wheeler", "cpa")).toThrow(MissingTariffError);
    try {
      resolveTaxRule(cardWith([]), "private-car", "basic_od");
      expect.unreachable("a card without tax rules resolved a rule");
    } catch (error) {
      expect(error).toBeInstanceOf(MissingTariffError);
      expect((error as MissingTariffError).code).toBe("tariff_missing");
    }
  });
});

describe("resolveTaxRule on the seeded cards (OQ-03, doc 03 §5)", () => {
  const goods: VehicleClass[] = ["gcv-three-wheeler", "gcv-four-wheeler"];

  it.each(goods)("%s basic TP lands in GOODS_TP: 12%% on RC-2022-23 and RC-2024-01, 5%% on RC-2025-09", (cls) => {
    expect(plain(resolveTaxRule(BASE, cls, "basic_third_party"))).toEqual({ group: "GOODS_TP", rate: "12.000" });
    expect(plain(resolveTaxRule(rateCard("RC-2024-01"), cls, "basic_third_party"))).toEqual({ group: "GOODS_TP", rate: "12.000" });
    expect(plain(resolveTaxRule(rateCard("RC-2025-09"), cls, "basic_third_party"))).toEqual({ group: "GOODS_TP", rate: "5.000" });
  });

  it.each(goods)("%s CNG TP, CPA and employee liability stay in STD at 18%%", (cls) => {
    for (const code of ["cng_third_party", "cpa", "legal_liability_employees", "basic_od"]) {
      for (const card of [BASE, rateCard("RC-2025-09")]) {
        expect(plain(resolveTaxRule(card, cls, code))).toEqual({ group: "STD", rate: "18.000" });
      }
    }
  });

  it("passenger three-wheeler: every line in STD at 18%", () => {
    for (const code of ["basic_od", "basic_third_party", "cng_third_party", "cpa", "passenger_cover", "paid_driver",
      "legal_liability_employees", "loading"]) {
      for (const card of [BASE, rateCard("RC-2024-01"), rateCard("RC-2025-09")]) {
        expect(plain(resolveTaxRule(card, "pcv-three-wheeler", code))).toEqual({ group: "STD", rate: "18.000" });
      }
    }
  });
});

describe("computeTax", () => {
  const lineHalfUp = getRoundingPolicy("LINE_HALF_UP");

  it("rounds once per group, not per line", () => {
    // Per line 0.03 × 18% = 0.0054 would round to 0.01 three times (0.03); per group 0.09 × 18% = 0.0162 → 0.02.
    const lines = [line("0.03", "STD", "18"), line("0.03", "STD", "18"), line("0.03", "STD", "18")];
    const { groups, total } = computeTax(lines, lineHalfUp);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.base.toString()).toBe("0.09");
    expect(groups[0]?.amount.toString()).toBe("0.02");
    expect(total.toString()).toBe("0.02");
  });

  it("applies the policy's tax rounding to the group amount (END_HALF_UP keeps full precision)", () => {
    const lines = [line("0.03", "STD", "18"), line("0.06", "STD", "18")];
    const { groups, total } = computeTax(lines, getRoundingPolicy("END_HALF_UP"));
    const exact = Money.of("0.09").times(Percent.of("18"));
    expect(groups[0]?.amount.cmp(exact)).toBe(0);
    expect(total.cmp(exact)).toBe(0);
  });

  it("sums each group, lets negative lines reduce the base, orders groups by code and skips the round_off line", () => {
    const lines = [
      line("100.00", "STD", "18"),
      line("10969.00", "GOODS_TP", "12"),
      line("-27.50", "STD", "18"),
      line("0.40"), // the round_off line: no tax group
    ];
    const { groups, total } = computeTax(lines, lineHalfUp);
    expect(groups.map((g) => ({ group: g.group, base: g.base.toString(), rate: g.rate.toString(), amount: g.amount.toString() })))
      .toEqual([
        { group: "GOODS_TP", base: "10969.00", rate: "12.000", amount: "1316.28" },
        { group: "STD", base: "72.50", rate: "18.000", amount: "13.05" },
      ]);
    expect(total.toString()).toBe("1329.33");
  });

  it("returns no groups and a zero total when no line carries a group", () => {
    const { groups, total } = computeTax([line("0.40")], lineHalfUp);
    expect(groups).toEqual([]);
    expect(total.isZero()).toBe(true);
  });

  it("rejects a group whose lines carry different rates with TariffFormatError", () => {
    const lines = [line("100.00", "STD", "18"), line("50.00", "STD", "12")];
    expect(() => computeTax(lines, lineHalfUp)).toThrow(TariffFormatError);
  });

  it("resolves and taxes a goods four-wheeler basic TP and CPA in their own groups", () => {
    const resolved = (code: string, amount: string): TaxableLine => {
      const r = resolveTaxRule(BASE, "gcv-four-wheeler", code);
      return { amount: Money.of(amount), tax_group: r.group, tax_rate: r.rate };
    };
    const { groups, total } = computeTax([resolved("basic_third_party", "10969.00"), resolved("cpa", "275.00")], lineHalfUp);
    expect(groups.map((g) => [g.group, g.amount.toString()])).toEqual([["GOODS_TP", "1316.28"], ["STD", "49.50"]]);
    expect(total.toString()).toBe("1365.78");
  });
});
