// CC-12 helpers: the unit tests of the LLD "Tests" list (specs/15 "## CC-12"): precedence order, percentage bases,
// the not-configured and beyond-schedule outcomes. The quote equality (helper output equals the same quote with
// the value typed by hand) needs the seed cards and the engine, so it is in test/helpers.test.ts.
// The cards here are made by hand; every percentage and amount below is test data, not a tariff value.
import { describe, expect, it } from "vitest";
import { Money, Percent, parseIsoDate } from "../domain/index.js";
import type { VehicleAge } from "../domain/index.js";
import { MissingTariffError, buildParamBag } from "../tariff/index.js";
import type { Parameter, RateCard } from "../tariff/index.js";
import { priceAddon, suggestIdv } from "./index.js";

function param(parameterKey: string, value: string, unit: Parameter["unit"], vehicleClass: Parameter["vehicleClass"] = "*"): Parameter {
  return { vehicleClass, parameterKey, value, unit };
}

function card(parameters: Parameter[]): RateCard {
  return {
    rateCardCode: "RC-TEST",
    validFrom: parseIsoDate("2024-01-01"),
    checksum: "test",
    bands: [],
    ownDamageRates: [],
    thirdPartyAmounts: [],
    parameters,
    taxRules: [],
  };
}

const SCHEDULE: ReadonlyArray<[VehicleAge, string, string]> = [
  // age, depreciation percent, IDV of an ex-showroom price of 100000
  ["new", "5", "95000.00"],
  [1, "15", "85000.00"],
  [2, "20", "80000.00"],
  [3, "30", "70000.00"],
  [4, "40", "60000.00"],
  [5, "50", "50000.00"],
];

const SCHEDULED = card(SCHEDULE.map(([age, pct]) => param(`idv_depreciation_percent.${String(age)}`, pct, "percent")));

describe("CC-12 suggestIdv", () => {
  it("idv = ex-showroom × (100 − depreciation) / 100, the depreciation read by age from the card", () => {
    for (const [age, pct, idv] of SCHEDULE) {
      const out = suggestIdv(Money.of("100000"), age, SCHEDULED, "private-car");
      expect(out.ok).toBe(true);
      if (!out.ok) continue;
      expect(out.idv.toString()).toBe(idv);
      expect(out.depreciationPercent.toString()).toBe(Percent.of(pct).toString());
    }
  });

  it("the IDV is rounded to 2 dp, a half away from zero", () => {
    // 100000.01 × 85 / 100 = 85000.0085
    const half = suggestIdv(Money.of("100000.01"), 1, SCHEDULED, "private-car");
    expect(half.ok && half.idv.toString()).toBe("85000.01");
    expect(half.ok && half.idv.cmp(Money.of("85000.01"))).toBe(0);
    // 123456.78 × 95 / 100 = 117283.941
    const down = suggestIdv(Money.of("123456.78"), "new", SCHEDULED, "private-car");
    expect(down.ok && down.idv.cmp(Money.of("117283.94"))).toBe(0);
  });

  it("a depreciation with 3 dp is applied exactly", () => {
    // 999.99 × 87.655 / 100 = 876.5412345
    const c = card([param("idv_depreciation_percent.2", "12.345", "percent")]);
    const out = suggestIdv(Money.of("999.99"), 2, c, "private-car");
    expect(out.ok && out.idv.cmp(Money.of("876.54"))).toBe(0);
    expect(out.ok && out.depreciationPercent.toString()).toBe("12.345");
  });

  it("the schedule stops at five years: an older vehicle is age_beyond_schedule, even with a parameter for it", () => {
    const withSix = card([...SCHEDULED.parameters, param("idv_depreciation_percent.6", "55", "percent")]);
    const older: VehicleAge[] = [6, 7, 8, 9, 10, "over10"];
    for (const age of older) {
      expect(suggestIdv(Money.of("100000"), age, withSix, "private-car")).toEqual({ ok: false, reason: "age_beyond_schedule" });
      expect(suggestIdv(Money.of("100000"), age, card([]), "private-car")).toEqual({ ok: false, reason: "age_beyond_schedule" });
    }
  });

  it("no parameter for the age is helper_not_configured (the form keeps manual entry)", () => {
    for (const [age] of SCHEDULE) {
      expect(suggestIdv(Money.of("100000"), age, card([]), "private-car")).toEqual({ ok: false, reason: "helper_not_configured" });
    }
    const onlyThree = card([param("idv_depreciation_percent.3", "30", "percent")]);
    expect(suggestIdv(Money.of("100000"), 2, onlyThree, "private-car")).toEqual({ ok: false, reason: "helper_not_configured" });
  });

  it("the schedule is per class: the class row wins over the '*' row, another class's row is not read", () => {
    const c = card([
      param("idv_depreciation_percent.1", "15", "percent"),
      param("idv_depreciation_percent.1", "10", "percent", "two-wheeler"),
      param("idv_depreciation_percent.2", "20", "percent", "two-wheeler"),
    ]);
    const twoWheeler = suggestIdv(Money.of("100000"), 1, c, "two-wheeler");
    expect(twoWheeler.ok && twoWheeler.idv.toString()).toBe("90000.00");
    const car = suggestIdv(Money.of("100000"), 1, c, "private-car");
    expect(car.ok && car.idv.toString()).toBe("85000.00");
    expect(suggestIdv(Money.of("100000"), 2, c, "private-car")).toEqual({ ok: false, reason: "helper_not_configured" });
  });

  it("a malformed declared parameter throws MissingTariffError through ParamBag", () => {
    const c = card([param("idv_depreciation_percent.1", "15", "rupees")]);
    expect(() => suggestIdv(Money.of("100000"), 1, c, "private-car")).toThrow(MissingTariffError);
  });
});

describe("CC-12 priceAddon", () => {
  const ALL = card([
    param("addons.zero_dep.amount", "750", "rupees"),
    param("addons.zero_dep.pct_of_idv", "9", "percent"),
    param("addons.zero_dep.pct_of_od", "11", "percent"),
    param("addons.rti.pct_of_idv", "0.5", "percent"),
    param("addons.rti.pct_of_od", "11", "percent"),
    param("addons.consumable.pct_of_od", "15", "percent"),
  ]);
  const ctx = { insuredValue: Money.of("500000"), basicOd: Money.of("10000"), params: buildParamBag(ALL, "private-car") };
  const userAll = { amount: Money.of("12"), pctOfIdv: Percent.of("1.5"), pctOfOd: Percent.of("10") };

  it("precedence: user amount, then user pct_of_idv, then user pct_of_od, then the parameter", () => {
    const amount = priceAddon("zero_dep", userAll, ctx);
    expect(amount?.source).toBe("user");
    expect(amount?.amount.toString()).toBe("12.00");
    expect(amount?.base).toBeUndefined();
    expect(amount?.rate).toBeUndefined();

    const idv = priceAddon("zero_dep", { pctOfIdv: userAll.pctOfIdv, pctOfOd: userAll.pctOfOd }, ctx);
    expect([idv?.source, idv?.amount.toString(), idv?.rate?.toString()]).toEqual(["user", "7500.00", "1.500"]);

    const od = priceAddon("zero_dep", { pctOfOd: userAll.pctOfOd }, ctx);
    expect([od?.source, od?.amount.toString(), od?.rate?.toString()]).toEqual(["user", "1000.00", "10.000"]);
  });

  it("any user value wins over every parameter of the add-on", () => {
    // zero_dep has all three parameters; each user source still decides.
    expect(priceAddon("zero_dep", { amount: Money.of("0") }, ctx)?.amount.isZero()).toBe(true);
    expect(priceAddon("zero_dep", { pctOfOd: Percent.of("1") }, ctx)?.amount.toString()).toBe("100.00");
  });

  it("among the parameters: amount, then pct_of_idv, then pct_of_od", () => {
    const fixed = priceAddon("zero_dep", {}, ctx);
    expect([fixed?.source, fixed?.amount.toString(), fixed?.base, fixed?.rate]).toEqual(["parameter", "750.00", undefined, undefined]);
    const idv = priceAddon("rti", {}, ctx);
    expect([idv?.source, idv?.amount.toString(), idv?.rate?.toString()]).toEqual(["parameter", "2500.00", "0.500"]);
    const od = priceAddon("consumable", {}, ctx);
    expect([od?.source, od?.amount.toString(), od?.rate?.toString()]).toEqual(["parameter", "1500.00", "15.000"]);
  });

  it("no value available: the add-on is not priced", () => {
    expect(priceAddon("towing_rsa", {}, ctx)).toBeNull();
    // A parameter of another add-on is never borrowed.
    expect(priceAddon("engine_protector", {}, ctx)).toBeNull();
  });

  it("percentage bases: pct_of_idv on the insured value, pct_of_od on basic OD, the base reported", () => {
    const c = { insuredValue: Money.of("320000"), basicOd: Money.of("8000"), params: buildParamBag(card([]), "private-car") };
    const idv = priceAddon("rti", { pctOfIdv: Percent.of("2") }, c);
    expect([idv?.amount.toString(), idv?.base?.toString()]).toEqual(["6400.00", "320000.00"]);
    const od = priceAddon("rti", { pctOfOd: Percent.of("2") }, c);
    expect([od?.amount.toString(), od?.base?.toString()]).toEqual(["160.00", "8000.00"]);

    const p = { ...c, params: buildParamBag(ALL, "private-car") };
    expect(priceAddon("rti", {}, p)?.base?.toString()).toBe("320000.00");
    expect(priceAddon("consumable", {}, p)?.base?.toString()).toBe("8000.00");
  });

  it("the amount is left at full precision; the line policy rounds it when CC-09 creates the line", () => {
    // 100.01 × 1.5 / 100 = 1.50015
    const c = { insuredValue: Money.of("100.01"), basicOd: Money.of("0"), params: buildParamBag(card([]), "private-car") };
    const out = priceAddon("rti", { pctOfIdv: Percent.of("1.5") }, c);
    expect(out?.amount.cmp(Money.of("1.50"))).toBe(1);
    expect(out?.amount.cmp(Money.of("1.51"))).toBe(-1);
  });

  it("the parameter is read after the insurer merge: an override replaces the card value", () => {
    const merged = buildParamBag(ALL, "private-car", [param("addons.zero_dep.amount", "900", "rupees")]);
    expect(priceAddon("zero_dep", {}, { ...ctx, params: merged })?.amount.toString()).toBe("900.00");
  });

  it("a malformed declared parameter throws MissingTariffError through ParamBag", () => {
    const bad = buildParamBag(card([param("addons.rti.amount", "10", "percent")]), "private-car");
    expect(() => priceAddon("rti", {}, { ...ctx, params: bad })).toThrow(MissingTariffError);
  });
});
