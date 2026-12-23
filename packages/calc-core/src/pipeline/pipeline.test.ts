// CC-09 pipeline: whole-pipeline cases of specs/15 "## CC-09" Tests (GVW edges; inbuilt vs external kit on each
// variant; NCB base net of the voluntary deductible; add-ons untouched by NCB and discount but inside the loading
// base; own-damage-only has no TP line and liability-only no OD line). Figures: test-fixture.ts.
import { describe, expect, it } from "vitest";
import type { QuoteInputs } from "../request/index.js";
import { amounts, price, request } from "./test-fixture.js";

type Variant = "comprehensive" | "liability_only" | "own_damage_only";

const car = (variant: Variant, extra: Partial<QuoteInputs> = {}) =>
  price(
    request("private-car", variant, {
      zone: "A",
      fuel: "non-ev",
      cc_band: 1,
      vehicle_age: 3,
      insured_value: "400000",
      ...extra,
    }),
  );

describe("GVW surcharge, each 100 kg or part above 12,000 kg", () => {
  for (const [kg, lines] of [
    [12000, [["basic_od", "20000.00"], ["basic_third_party", "16049.00"]]],
    [12001, [["basic_od", "20000.00"], ["gvw_surcharge", "27.00"], ["basic_third_party", "27186.00"]]],
    [15000, [["basic_od", "20000.00"], ["gvw_surcharge", "810.00"], ["basic_third_party", "27186.00"]]],
    [15050, [["basic_od", "20000.00"], ["gvw_surcharge", "837.00"], ["basic_third_party", "27186.00"]]],
  ] as const) {
    it(`${kg} kg`, () => {
      const c = price(
        request("gcv-four-wheeler", "comprehensive", {
          zone: "A",
          fuel: "non-ev",
          subclass: "public",
          vehicle_age: 2,
          gvw_kg: kg,
          insured_value: "1000000",
        }),
      );
      expect(amounts(c.lines)).toEqual(lines);
    });
  }
});

describe("CNG/LPG kit by variant", () => {
  const inbuilt = { cng_lpg_kit: { type: "inbuilt" } } as const;
  const external = { cng_lpg_kit: { type: "external", kit_value: "20000" } } as const;

  it("inbuilt on comprehensive: 5% of basic OD, plus the 60 TP", () => {
    expect(amounts(car("comprehensive", inbuilt).lines)).toEqual([
      ["basic_od", "12000.00"],
      ["cng_own_damage", "600.00"],
      ["basic_third_party", "2094.00"],
      ["cng_third_party", "60.00"],
    ]);
  });

  it("external on comprehensive: 4% of the kit value, plus the 60 TP", () => {
    expect(amounts(car("comprehensive", external).lines)).toEqual([
      ["basic_od", "12000.00"],
      ["cng_own_damage", "800.00"],
      ["basic_third_party", "2094.00"],
      ["cng_third_party", "60.00"],
    ]);
  });

  it("own-damage-only: the kit OD only", () => {
    expect(amounts(car("own_damage_only", inbuilt).lines)).toEqual([
      ["basic_od", "12000.00"],
      ["cng_own_damage", "600.00"],
    ]);
    expect(amounts(car("own_damage_only", external).lines)).toEqual([
      ["basic_od", "12000.00"],
      ["cng_own_damage", "800.00"],
    ]);
  });

  it("liability-only: the 60 TP only, inbuilt or external", () => {
    for (const kit of [inbuilt, external]) {
      expect(amounts(car("liability_only", kit).lines)).toEqual([
        ["basic_third_party", "2094.00"],
        ["cng_third_party", "60.00"],
      ]);
    }
  });
});

describe("NCB base", () => {
  it("is net of the voluntary deductible", () => {
    const c = price(
      request("two-wheeler", "comprehensive", {
        zone: "A",
        fuel: "non-ev",
        cc_band: 1,
        vehicle_age: 2,
        insured_value: "40000",
        voluntary_deductible: 500,
        ncb_pct: 20,
      }),
    );
    // 800 − 40 = 760; 20% = 152; total OD 608.
    expect(amounts(c.lines)).toEqual([
      ["basic_od", "800.00"],
      ["voluntary_deductible", "-40.00"],
      ["ncb", "-152.00"],
      ["basic_third_party", "538.00"],
    ]);
    expect(c.totals?.total_od.toString()).toBe("608.00");
  });
});

describe("add-ons", () => {
  it("are untouched by NCB and the commercial discount", () => {
    const c = car("comprehensive", {
      ncb_pct: 25,
      adjustment: { type: "discount", pct: "10" },
      addons: { zero_dep: { amount: "1500" } },
    });
    expect(amounts(c.lines)).toEqual([
      ["basic_od", "12000.00"],
      ["ncb", "-3000.00"],
      ["commercial_discount", "-900.00"],
      ["addon_zero_dep", "1500.00"],
      ["basic_third_party", "2094.00"],
    ]);
    expect(c.totals?.total_od.toString()).toBe("9600.00");
  });

  it("are inside the loading base", () => {
    const c = car("comprehensive", {
      ncb_pct: 25,
      adjustment: { type: "loading", pct: "10" },
      addons: { zero_dep: { amount: "1500" } },
    });
    // Total OD 12,000 − 3,000 + 1,500 = 10,500 → loading 1,050; net 10,500 + 2,094 + 1,050.
    expect(amounts(c.lines)).toEqual([
      ["basic_od", "12000.00"],
      ["ncb", "-3000.00"],
      ["addon_zero_dep", "1500.00"],
      ["basic_third_party", "2094.00"],
      ["loading", "1050.00"],
    ]);
    expect(c.totals?.net_premium.toString()).toBe("13644.00");
  });
});

describe("variants", () => {
  it("own_damage_only emits no TP line", () => {
    const c = car("own_damage_only", {
      cpa_amount: "375",
      geo_extension: true,
      ll_employees: 1,
      cng_lpg_kit: { type: "inbuilt" },
    });
    expect(c.lines.filter((l) => l.section === "TP")).toEqual([]);
    expect(c.totals?.total_tp.toString()).toBe("0.00");
  });

  it("liability_only emits no OD line", () => {
    const c = car("liability_only", { cng_lpg_kit: { type: "inbuilt" }, geo_extension: true });
    expect(c.lines.filter((l) => l.section === "OD")).toEqual([]);
    expect(c.totals?.total_od.toString()).toBe("0.00");
  });
});
