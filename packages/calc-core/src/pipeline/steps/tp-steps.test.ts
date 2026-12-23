// CC-09 pipeline: unit tests of the TP and closing step modules, steps 2 and 13 to 18 (specs/15 "## CC-09" Tests:
// one unit test per step module: applies true / false, formula, section, sign). Figures: test-fixture.ts.
import { describe, expect, it } from "vitest";
import type { QuoteInputs } from "../../request/index.js";
import { MissingTariffError } from "../../tariff/index.js";
import type { Context } from "../context.js";
import type { Step } from "../step.js";
import { amounts, contextOf, lineOf, request, runSteps } from "../test-fixture.js";
import { addons } from "./addons.js";
import { cngKit } from "./cng_kit.js";
import { commercialDiscount } from "./commercial_discount.js";
import { final } from "./final.js";
import { gst } from "./gst.js";
import { gvwSurcharge } from "./gvw_surcharge.js";
import { loading } from "./loading.js";
import { miscdImt3444 } from "./miscd_imt34_44.js";
import { miscdImt4647 } from "./miscd_imt46_47.js";
import { ncb } from "./ncb.js";
import { netBeforeLoading } from "./net_before_loading.js";
import { odRate } from "./od_rate.js";
import { tpItems } from "./tp_items.js";
import { tpRate } from "./tp_rate.js";

type Variant = "comprehensive" | "liability_only" | "own_damage_only";

// Private car, zone A, non-EV, cc band 1, age 3, IDV 400,000 → basic OD 12,000.00, basic TP 2,094.00 (1 year).
const car = (variant: Variant, extra: Partial<QuoteInputs> = {}): Context =>
  contextOf(
    request("private-car", variant, {
      zone: "A",
      fuel: "non-ev",
      cc_band: 1,
      vehicle_age: 3,
      insured_value: "400000",
      ...extra,
    }),
  );

const bike = (variant: Variant, extra: Partial<QuoteInputs> = {}): Context =>
  contextOf(request("two-wheeler", variant, { zone: "A", fuel: "non-ev", cc_band: 1, vehicle_age: 2, insured_value: "40000", ...extra }));

// Misc-D, zone A, age 2, sum insured 500,000 → basic OD 5,000.00; tractor 910.00, trailer 2,485.00.
const miscd = (variant: Variant, extra: Partial<QuoteInputs> = {}): Context =>
  contextOf(request("misc-d", variant, { zone: "A", vehicle_age: 2, insured_value: "500000", ...extra }));

const goods = (variant: Variant, gvw: number): Context =>
  contextOf(
    request("gcv-four-wheeler", variant, {
      zone: "A",
      fuel: "non-ev",
      subclass: "public",
      vehicle_age: 2,
      gvw_kg: gvw,
      insured_value: "1000000",
    }),
  );

const tpLines = (c: Context): Array<[string, string]> => amounts(c.lines.filter((l) => l.section === "TP"));
const applies = (step: Step, c: Context): boolean => step.applies(c);

describe("tp_rate", () => {
  it("applies to comprehensive and liability-only, not to own-damage-only", () => {
    expect(applies(tpRate, car("comprehensive"))).toBe(true);
    expect(applies(tpRate, car("liability_only"))).toBe(true);
    expect(applies(tpRate, car("own_damage_only"))).toBe(false);
  });

  it("holds the basic TP of the class key for tp_items and emits no line", () => {
    const c = runSteps(car("comprehensive"), tpRate);
    expect(c.acc.basicTp.toString()).toBe("2094.00");
    expect(c.held.basicTp?.amount.toString()).toBe("2094.00");
    expect(c.lines).toEqual([]);
  });

  it("a new vehicle takes the capability's TP tenure; an older one a 1-year TP", () => {
    expect(runSteps(car("liability_only", { vehicle_age: "new" }), tpRate).acc.basicTp.toString()).toBe("6521.00");
    expect(runSteps(bike("liability_only", { vehicle_age: "new" }), tpRate).acc.basicTp.toString()).toBe("1366.00");
    expect(runSteps(bike("liability_only"), tpRate).acc.basicTp.toString()).toBe("538.00");
    const taxi = contextOf(request("pcv-taxi", "liability_only", { zone: "A", fuel: "non-ev", cc_band: 1, vehicle_age: "new" }));
    expect(runSteps(taxi, tpRate).acc.basicTp.toString()).toBe("6040.00");
  });

  it("misc-d tractor with trailer = tractor + trailer amounts, and keeps the tractor part", () => {
    const c = runSteps(miscd("liability_only", { miscd_type: "tractor_with_trailer" }), tpRate);
    expect(c.acc.basicTp.toString()).toBe("3395.00");
    expect(c.acc.tractorTp.toString()).toBe("910.00");
    const without = runSteps(miscd("liability_only", { miscd_type: "tractor_without_trailer" }), tpRate);
    expect(without.acc.basicTp.toString()).toBe("910.00");
    const hearse = runSteps(miscd("liability_only", { miscd_type: "hearse" }), tpRate);
    expect(hearse.acc.basicTp.toString()).toBe("1500.00");
  });

  it("goods four-wheeler TP is keyed by the GVW band (exceeding … not exceeding)", () => {
    expect(runSteps(goods("liability_only", 12000), tpRate).acc.basicTp.toString()).toBe("16049.00");
    expect(runSteps(goods("liability_only", 12001), tpRate).acc.basicTp.toString()).toBe("27186.00");
  });

  it("throws MissingTariffError for a key the card does not hold; never a zero", () => {
    expect(() => runSteps(bike("liability_only", { cc_band: 2 }), tpRate)).toThrow(MissingTariffError);
  });
});

describe("miscd_imt34_44", () => {
  const tractor = (variant: Variant, extra: Partial<QuoteInputs>): Context =>
    miscd(variant, { miscd_type: "tractor_with_trailer", ...extra });

  it("applies to a misc-d tractor type with IMT 34 or 44 selected", () => {
    expect(applies(miscdImt3444, tractor("comprehensive", { miscd_imt: { imt34: "od" } }))).toBe(true);
    expect(applies(miscdImt3444, tractor("liability_only", { miscd_imt: { imt44: true } }))).toBe(true);
    expect(applies(miscdImt3444, tractor("comprehensive", { miscd_imt: {} }))).toBe(false);
    expect(applies(miscdImt3444, tractor("comprehensive", {}))).toBe(false);
    expect(applies(miscdImt3444, miscd("comprehensive", { miscd_type: "hearse", miscd_imt: { imt34: "od" } }))).toBe(false);
    expect(applies(miscdImt3444, car("comprehensive"))).toBe(false);
  });

  it("IMT 34 base od: OD after NCB, before the commercial discount, × p.imt34_percent / 100; a TP amount held", () => {
    const c = runSteps(
      tractor("comprehensive", { ncb_pct: 20, adjustment: { type: "discount", pct: "10" }, miscd_imt: { imt34: "od" } }),
      odRate,
      tpRate,
      ncb,
      commercialDiscount,
      miscdImt3444,
    );
    // 5,000 − 1,000 NCB = 4,000 → 25% = 1,000 (the 400 discount is not in the base).
    expect(c.held.imt34?.amount.toString()).toBe("1000.00");
    expect(c.held.imt34?.base?.toString()).toBe("4000.00");
    expect(c.lines.some((l) => l.section === "TP")).toBe(false);
  });

  it("IMT 34 base net: (total OD + basic TP) × p.imt34_percent / 100", () => {
    const c = runSteps(tractor("comprehensive", { miscd_imt: { imt34: "net" } }), odRate, tpRate, miscdImt3444);
    expect(c.held.imt34?.amount.toString()).toBe("2098.75");
  });

  it("IMT 34 base tp: (tractor TP + total OD) × p.imt34_percent / 100", () => {
    const c = runSteps(tractor("comprehensive", { miscd_imt: { imt34: "tp" } }), odRate, tpRate, miscdImt3444);
    expect(c.held.imt34?.amount.toString()).toBe("1477.50");
  });

  it("IMT 44: (total OD + basic TP) × p.imt44_percent / 100", () => {
    const c = runSteps(tractor("comprehensive", { miscd_imt: { imt44: true } }), odRate, tpRate, miscdImt3444);
    expect(c.held.imt44?.amount.toString()).toBe("2098.75");
    expect(c.held.imt34).toBeUndefined();
  });
});

describe("tp_items", () => {
  it("applies to comprehensive and liability-only, not to own-damage-only", () => {
    expect(applies(tpItems, car("comprehensive"))).toBe(true);
    expect(applies(tpItems, car("liability_only"))).toBe(true);
    expect(applies(tpItems, car("own_damage_only"))).toBe(false);
  });

  it("emits the TP lines in the fixed order, all positive TP lines, and sets totalTp", () => {
    const c = runSteps(
      car("comprehensive", {
        cng_lpg_kit: { type: "inbuilt" },
        cpa_amount: "375",
        passenger_cover: { count: 2, pa_sum_insured: 100000 },
        ll_employees: 1,
        geo_extension: true,
      }),
      odRate,
      tpRate,
      cngKit,
      tpItems,
    );
    expect(tpLines(c)).toEqual([
      ["basic_third_party", "2094.00"],
      ["cng_third_party", "60.00"],
      ["cpa", "375.00"],
      ["passenger_cover", "100.00"],
      ["legal_liability_employees", "50.00"],
      ["geo_extension", "500.00"],
    ]);
    expect(c.acc.totalTp.toString()).toBe("3179.00");
  });

  it("geo extension is p.geo_lo on liability-only; no CPA line without an amount or a seeded default", () => {
    const c = runSteps(car("liability_only", { geo_extension: true }), tpRate, tpItems);
    expect(tpLines(c)).toEqual([
      ["basic_third_party", "2094.00"],
      ["geo_extension", "100.00"],
    ]);
  });

  it("IMT 46 comes after the basic TP", () => {
    const c = runSteps(miscd("liability_only", { miscd_type: "hearse", miscd_imt: { imt46: { passengers: 4 } } }), tpRate, miscdImt4647, tpItems);
    expect(tpLines(c)).toEqual([
      ["basic_third_party", "1500.00"],
      ["imt46", "460.00"],
    ]);
  });

  it("IMT 34 / 44 come after the basic TP", () => {
    const c = runSteps(
      miscd("comprehensive", { miscd_type: "tractor_with_trailer", miscd_imt: { imt34: "net" } }),
      odRate,
      tpRate,
      miscdImt3444,
      tpItems,
    );
    expect(tpLines(c)).toEqual([
      ["basic_third_party", "3395.00"],
      ["imt34", "2098.75"],
    ]);
  });

  it("two-wheeler pillion PA = p.pillion_personal_accident", () => {
    const c = runSteps(bike("liability_only", { pillion_pa: true }), tpRate, tpItems);
    expect(tpLines(c)).toEqual([
      ["basic_third_party", "538.00"],
      ["pillion_personal_accident", "70.00"],
    ]);
  });

  it("two-wheeler-pcv: the single passenger_required amount, not multiplied, and the paid driver", () => {
    const c = runSteps(
      contextOf(
        request("two-wheeler-pcv", "liability_only", {
          zone: "A",
          fuel: "non-ev",
          cc_band: 1,
          vehicle_age: 2,
          passenger_cover: { required: true, count: 2 },
          paid_driver: true,
        }),
      ),
      tpRate,
      tpItems,
    );
    expect(tpLines(c)).toEqual([
      ["basic_third_party", "714.00"],
      ["passenger_cover", "580.00"],
      ["paid_driver", "50.00"],
    ]);
  });

  it("bus passenger cover = count × the per-passenger TP of the card, flagged when the cell is", () => {
    const c = runSteps(
      contextOf(
        request("pcv-bus", "liability_only", {
          zone: "A",
          fuel: "non-ev",
          subclass: "public",
          vehicle_age: 2,
          passenger_cover: { count: 3 },
        }),
      ),
      tpRate,
      tpItems,
    );
    const line = lineOf(c, "passenger_cover");
    expect(line.amount.toString()).toBe("3402.00");
    expect(line.base?.toString()).toBe("1134.00");
    expect(line.is_review_required).toBe(true);
    expect(c.warnings.length).toBe(1);
  });
});

describe("net_before_loading", () => {
  it("always applies; net = total OD + total TP, with no line", () => {
    const c = runSteps(car("comprehensive", { ncb_pct: 25 }), odRate, tpRate, ncb, tpItems);
    expect(applies(netBeforeLoading, c)).toBe(true);
    const before = c.lines.length;
    runSteps(c, netBeforeLoading);
    expect(c.acc.net.toString()).toBe("11094.00");
    expect(c.lines.length).toBe(before);
  });
});

describe("loading", () => {
  it("applies on an OD variant with a loading above zero", () => {
    expect(applies(loading, car("comprehensive", { adjustment: { type: "loading", pct: "10" } }))).toBe(true);
    expect(applies(loading, car("comprehensive", { adjustment: { type: "loading", pct: "0" } }))).toBe(false);
    expect(applies(loading, car("comprehensive", { adjustment: { type: "discount", pct: "10" } }))).toBe(false);
    expect(applies(loading, car("liability_only", { adjustment: { type: "loading", pct: "10" } }))).toBe(false);
  });

  it("total OD (add-ons included) × pct / 100, a positive line of section OTHER added to net", () => {
    const c = runSteps(
      car("comprehensive", { ncb_pct: 25, adjustment: { type: "loading", pct: "10" }, addons: { zero_dep: { amount: "1500" } } }),
      odRate,
      tpRate,
      ncb,
      addons,
      tpItems,
      netBeforeLoading,
      loading,
    );
    const line = lineOf(c, "loading");
    // 12,000 − 3,000 + 1,500 = 10,500 → 1,050.
    expect(line.amount.toString()).toBe("1050.00");
    expect(line.section).toBe("OTHER");
    expect(line.base?.toString()).toBe("10500.00");
    expect(c.acc.loading.toString()).toBe("1050.00");
    expect(c.acc.net.toString()).toBe("13644.00");
  });
});

describe("gst", () => {
  it("always applies; gives each line its tax group and the group totals", () => {
    const c = runSteps(car("comprehensive"), odRate, tpRate, tpItems);
    expect(applies(gst, c)).toBe(true);
    runSteps(c, gst);
    expect(c.lines.map((l) => l.tax_group)).toEqual(["STD", "STD"]);
    expect(c.tax?.groups.map((g) => [g.group, g.base.toString(), g.amount.toString()])).toEqual([["STD", "14094.00", "2536.92"]]);
    expect(c.tax?.total.toString()).toBe("2536.92");
  });

  it("goods basic TP is in its own group", () => {
    const c = runSteps(goods("comprehensive", 15000), odRate, tpRate, gvwSurcharge, tpItems, gst);
    expect(lineOf(c, "basic_third_party").tax_group).toBe("GOODS_TP");
    expect(c.tax?.groups.map((g) => [g.group, g.base.toString(), g.amount.toString()])).toEqual([
      ["GOODS_TP", "27186.00", "3262.32"],
      ["STD", "20810.00", "3745.80"],
    ]);
  });
});

describe("final", () => {
  it("always applies; builds the totals", () => {
    const c = runSteps(car("comprehensive"), odRate, tpRate, tpItems, netBeforeLoading, gst);
    expect(applies(final, c)).toBe(true);
    runSteps(c, final);
    expect(c.totals?.total_od.toString()).toBe("12000.00");
    expect(c.totals?.total_tp.toString()).toBe("2094.00");
    expect(c.totals?.net_premium.toString()).toBe("14094.00");
    expect(c.totals?.gst_total.toString()).toBe("2536.92");
    expect(c.totals?.final_premium.toString()).toBe("16630.92");
    expect(c.lines.some((l) => l.code === "round_off")).toBe(false);
  });

  it("adds the round_off line the policy gives", () => {
    const c = contextOf(
      request("private-car", "comprehensive", { zone: "A", fuel: "non-ev", cc_band: 1, vehicle_age: 3, insured_value: "400000" }),
      { rounding: "WHOLE_RUPEE_HALF_UP" },
    );
    runSteps(c, odRate, tpRate, tpItems, netBeforeLoading, gst, final);
    expect(lineOf(c, "round_off").amount.toString()).toBe("0.08");
    expect(c.totals?.final_premium.toString()).toBe("16631.00");
  });

  it("refuses to run before gst", () => {
    const c = runSteps(car("comprehensive"), odRate);
    expect(() => final.run(c)).toThrow(/before gst/);
  });
});
