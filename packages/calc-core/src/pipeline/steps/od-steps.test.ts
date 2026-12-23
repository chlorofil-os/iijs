// CC-09 pipeline: unit tests of the OD-side step modules, steps 1 and 3 to 12 (specs/15 "## CC-09" Tests: one
// unit test per step module: applies true / false, formula, section, sign). Figures: test-fixture.ts.
import { describe, expect, it } from "vitest";
import { GuidelineViolationError } from "../../guideline/index.js";
import type { QuoteInputs } from "../../request/index.js";
import { MissingTariffError } from "../../tariff/index.js";
import type { Context } from "../context.js";
import type { Step } from "../step.js";
import { contextOf, lineOf, overrideCard, request, runSteps } from "../test-fixture.js";
import { accessories } from "./accessories.js";
import { addons } from "./addons.js";
import { busPassengerLoad } from "./bus_passenger_load.js";
import { cngKit } from "./cng_kit.js";
import { commercialDiscount } from "./commercial_discount.js";
import { gvwSurcharge } from "./gvw_surcharge.js";
import { imt23 } from "./imt23.js";
import { miscdImt4647 } from "./miscd_imt46_47.js";
import { ncb } from "./ncb.js";
import { odRate } from "./od_rate.js";
import { voluntaryDeductible } from "./voluntary_deductible.js";

type Variant = "comprehensive" | "liability_only" | "own_damage_only";

// Private car, zone A, non-EV, cc band 1, age 3, IDV 400,000 at 3.000% → basic OD 12,000.00.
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

// Two-wheeler, zone A, non-EV, cc band 1, age 2, at 2.000%.
const bike = (variant: Variant, insured: string, extra: Partial<QuoteInputs> = {}): Context =>
  contextOf(
    request("two-wheeler", variant, {
      zone: "A",
      fuel: "non-ev",
      cc_band: 1,
      vehicle_age: 2,
      insured_value: insured,
      ...extra,
    }),
  );

// Bus, zone A, non-EV, public, age 2, IDV 1,000,000 at 1.000% → basic OD 10,000.00.
const bus = (variant: Variant, extra: Partial<QuoteInputs> = {}): Context =>
  contextOf(
    request("pcv-bus", variant, {
      zone: "A",
      fuel: "non-ev",
      subclass: "public",
      vehicle_age: 2,
      insured_value: "1000000",
      ...extra,
    }),
  );

// Misc-D, zone A, age 2, sum insured 500,000 at 1.000% → basic OD 5,000.00.
const miscd = (variant: Variant, extra: Partial<QuoteInputs> = {}): Context =>
  contextOf(request("misc-d", variant, { zone: "A", vehicle_age: 2, insured_value: "500000", ...extra }));

// Goods four-wheeler, zone A, non-EV, public, age 2, IDV 1,000,000 at 2.000% → basic OD 20,000.00.
const goods = (variant: Variant, extra: Partial<QuoteInputs> = {}): Context =>
  contextOf(
    request("gcv-four-wheeler", variant, {
      zone: "A",
      fuel: "non-ev",
      subclass: "public",
      vehicle_age: 2,
      gvw_kg: 7000,
      insured_value: "1000000",
      ...extra,
    }),
  );

const applies = (step: Step, c: Context): boolean => step.applies(c);

describe("od_rate", () => {
  it("applies to comprehensive and own-damage-only, not to liability-only", () => {
    expect(applies(odRate, car("comprehensive"))).toBe(true);
    expect(applies(odRate, car("own_damage_only"))).toBe(true);
    expect(applies(odRate, car("liability_only"))).toBe(false);
  });

  it("basic_od = insured value × the OD cell rate / 100, a positive OD line that starts the accumulators", () => {
    const c = runSteps(car("comprehensive"), odRate);
    const line = lineOf(c, "basic_od");
    expect(line.amount.toString()).toBe("12000.00");
    expect(line.section).toBe("OD");
    expect(line.base?.toString()).toBe("400000.00");
    expect(line.rate?.toString()).toBe("3.000");
    expect(c.acc.basicOd.toString()).toBe("12000.00");
    expect(c.acc.odBeforeNcb.toString()).toBe("12000.00");
    expect(c.acc.odAfterNcb.toString()).toBe("12000.00");
    expect(c.acc.totalOd.toString()).toBe("12000.00");
    expect(c.usedOverride).toBe(false);
  });

  it("keys the cell by powertrain: an EV car is priced from its kW band and the electric row", () => {
    const c = runSteps(car("comprehensive", { fuel: "ev", cc_band: undefined, kw_band: 1 }), odRate);
    expect(lineOf(c, "basic_od").amount.toString()).toBe("10000.00");
  });

  it("takes the insurer override rate within the guideline bounds and records that it did", () => {
    const c = contextOf(
      request("private-car", "comprehensive", {
        zone: "A",
        fuel: "non-ev",
        cc_band: 1,
        vehicle_age: 3,
        insured_value: "400000",
      }),
      { override: overrideCard("2.5") },
    );
    runSteps(c, odRate);
    expect(lineOf(c, "basic_od").amount.toString()).toBe("10000.00");
    expect(c.usedOverride).toBe(true);
  });

  it("propagates GuidelineViolationError for an override outside the bounds", () => {
    const c = contextOf(
      request("private-car", "comprehensive", {
        zone: "A",
        fuel: "non-ev",
        cc_band: 1,
        vehicle_age: 3,
        insured_value: "400000",
      }),
      { override: overrideCard("5") },
    );
    expect(() => runSteps(c, odRate)).toThrow(GuidelineViolationError);
    expect(c.lines).toEqual([]);
  });

  it("throws MissingTariffError for a cell the card does not hold; never a zero", () => {
    const c = car("comprehensive", { zone: "B" });
    expect(() => runSteps(c, odRate)).toThrow(MissingTariffError);
    expect(c.lines).toEqual([]);
  });
});

describe("voluntary_deductible", () => {
  it("applies on an OD variant of a class offering it, with a value above zero", () => {
    expect(applies(voluntaryDeductible, bike("comprehensive", "40000", { voluntary_deductible: 500 }))).toBe(true);
    expect(applies(voluntaryDeductible, bike("own_damage_only", "40000", { voluntary_deductible: 500 }))).toBe(true);
    expect(applies(voluntaryDeductible, bike("comprehensive", "40000", { voluntary_deductible: 0 }))).toBe(false);
    expect(applies(voluntaryDeductible, bike("comprehensive", "40000"))).toBe(false);
    expect(applies(voluntaryDeductible, bike("liability_only", "40000", { voluntary_deductible: 500 }))).toBe(false);
    expect(applies(voluntaryDeductible, car("comprehensive", { voluntary_deductible: 500 }))).toBe(false);
  });

  it("basic_od × the deductible's percent / 100 below the cap: a negative OD line that reduces odBeforeNcb", () => {
    // Basic OD 800.00; 500 → 5% → 40.00 (cap 50).
    const c = runSteps(bike("comprehensive", "40000", { voluntary_deductible: 500 }), odRate, voluntaryDeductible);
    const line = lineOf(c, "voluntary_deductible");
    expect(line.amount.toString()).toBe("-40.00");
    expect(line.section).toBe("OD");
    expect(line.rate?.toString()).toBe("5.000");
    expect(line.base?.toString()).toBe("800.00");
    expect(c.acc.odBeforeNcb.toString()).toBe("760.00");
  });

  it("is capped at the cap of the tier", () => {
    // Basic OD 2,000.00; 1000 → 15% → 300.00, cap 125.
    const c = runSteps(bike("comprehensive", "100000", { voluntary_deductible: 1000 }), odRate, voluntaryDeductible);
    expect(lineOf(c, "voluntary_deductible").amount.toString()).toBe("-125.00");
    expect(c.acc.odBeforeNcb.toString()).toBe("1875.00");
  });
});

describe("bus_passenger_load", () => {
  it("applies to a bus on an OD variant only", () => {
    expect(applies(busPassengerLoad, bus("comprehensive", { passenger_cover: { count: 18 } }))).toBe(true);
    expect(applies(busPassengerLoad, bus("liability_only", { passenger_cover: { count: 18 } }))).toBe(false);
    expect(applies(busPassengerLoad, car("comprehensive", { passenger_cover: { count: 2 } }))).toBe(false);
  });

  for (const [seats, amount] of [
    [18, "350.00"],
    [19, "450.00"],
    [36, "450.00"],
    [37, "550.00"],
    [60, "550.00"],
    [61, "680.00"],
  ] as const) {
    it(`${seats} declared seats: a flat positive OD line of ${amount}, before NCB`, () => {
      const c = runSteps(bus("comprehensive", { passenger_cover: { count: seats } }), odRate, busPassengerLoad);
      const line = lineOf(c, "bus_passenger_load");
      expect(line.amount.toString()).toBe(amount);
      expect(line.section).toBe("OD");
      expect(c.acc.odBeforeNcb.toString()).toBe(c.acc.basicOd.plus(line.amount).toString());
    });
  }
});

describe("miscd_imt46_47", () => {
  it("applies to misc-d with an IMT selection only", () => {
    expect(applies(miscdImt4647, miscd("comprehensive", { miscd_type: "hearse", miscd_imt: { imt46: { passengers: 4 } } }))).toBe(true);
    expect(applies(miscdImt4647, miscd("comprehensive", { miscd_type: "hearse" }))).toBe(false);
    expect(applies(miscdImt4647, car("comprehensive"))).toBe(false);
  });

  it("hearse + IMT 46: passengers × p.imt46_hearse, a TP amount held for tp_items, no line yet", () => {
    const c = runSteps(miscd("comprehensive", { miscd_type: "hearse", miscd_imt: { imt46: { passengers: 4 } } }), odRate, miscdImt4647);
    expect(c.held.imt46?.amount.toString()).toBe("460.00");
    expect(c.lines.map((l) => l.code)).toEqual(["basic_od"]);
  });

  it("ambulance + IMT 46: passengers × p.imt46_ambulance, held on liability-only too", () => {
    const c = runSteps(miscd("liability_only", { miscd_type: "ambulance", miscd_imt: { imt46: { passengers: 3 } } }), miscdImt4647);
    expect(c.held.imt46?.amount.toString()).toBe("180.00");
    expect(c.lines).toEqual([]);
  });

  it("construction equipment + IMT 47 on comprehensive: insured value × p.imt47_percent / 100, OD, before NCB", () => {
    const c = runSteps(miscd("comprehensive", { miscd_type: "construction_equipment", miscd_imt: { imt47: true } }), odRate, miscdImt4647);
    const line = lineOf(c, "imt47");
    expect(line.amount.toString()).toBe("2500.00");
    expect(line.section).toBe("OD");
    expect(line.rate?.toString()).toBe("0.500");
    expect(c.acc.odBeforeNcb.toString()).toBe("7500.00");
  });

  it("IMT 47 gives no OD line on liability-only", () => {
    const c = runSteps(miscd("liability_only", { miscd_type: "construction_equipment", miscd_imt: { imt47: true } }), miscdImt4647);
    expect(c.lines).toEqual([]);
  });
});

describe("cng_kit", () => {
  it("applies to a non-EV of a class offering the kit, with a kit other than none", () => {
    expect(applies(cngKit, car("comprehensive", { cng_lpg_kit: { type: "inbuilt" } }))).toBe(true);
    expect(applies(cngKit, car("liability_only", { cng_lpg_kit: { type: "inbuilt" } }))).toBe(true);
    expect(applies(cngKit, car("comprehensive", { cng_lpg_kit: { type: "none" } }))).toBe(false);
    expect(applies(cngKit, car("comprehensive", { fuel: "ev", cng_lpg_kit: { type: "inbuilt" } }))).toBe(false);
    expect(applies(cngKit, miscd("comprehensive", { cng_lpg_kit: { type: "inbuilt" } }))).toBe(false);
  });

  it("external on comprehensive: kit value × p.cng_own_damage_percent / 100 OD before NCB, and the TP held", () => {
    const c = runSteps(car("comprehensive", { cng_lpg_kit: { type: "external", kit_value: "20000" } }), odRate, cngKit);
    const line = lineOf(c, "cng_own_damage");
    expect(line.amount.toString()).toBe("800.00");
    expect(line.section).toBe("OD");
    expect(line.base?.toString()).toBe("20000.00");
    expect(line.rate?.toString()).toBe("4.000");
    expect(c.acc.odBeforeNcb.toString()).toBe("12800.00");
    expect(c.held.cngTp?.amount.toString()).toBe("60.00");
  });

  it("inbuilt on comprehensive: basic OD × p.cng_inbuilt_own_damage_percent / 100, and the TP held", () => {
    const c = runSteps(car("comprehensive", { cng_lpg_kit: { type: "inbuilt" } }), odRate, cngKit);
    const line = lineOf(c, "cng_own_damage");
    expect(line.amount.toString()).toBe("600.00");
    expect(line.base?.toString()).toBe("12000.00");
    expect(line.rate?.toString()).toBe("5.000");
    expect(c.held.cngTp?.amount.toString()).toBe("60.00");
  });

  it("own-damage-only: the OD line and no TP", () => {
    const inbuilt = runSteps(car("own_damage_only", { cng_lpg_kit: { type: "inbuilt" } }), odRate, cngKit);
    expect(lineOf(inbuilt, "cng_own_damage").amount.toString()).toBe("600.00");
    expect(inbuilt.held.cngTp).toBeUndefined();
    const external = runSteps(car("own_damage_only", { cng_lpg_kit: { type: "external", kit_value: "20000" } }), odRate, cngKit);
    expect(lineOf(external, "cng_own_damage").amount.toString()).toBe("800.00");
    expect(external.held.cngTp).toBeUndefined();
  });

  it("liability-only: the TP held and no OD line", () => {
    for (const kit of [{ type: "inbuilt" }, { type: "external", kit_value: "20000" }] as const) {
      const c = runSteps(car("liability_only", { cng_lpg_kit: kit }), odRate, cngKit);
      expect(c.lines).toEqual([]);
      expect(c.held.cngTp?.amount.toString()).toBe("60.00");
    }
  });
});

describe("accessories", () => {
  it("applies on an OD variant with a value above zero", () => {
    expect(applies(accessories, car("comprehensive", { accessories_value: "10000" }))).toBe(true);
    expect(applies(accessories, car("comprehensive", { accessories_value: "0" }))).toBe(false);
    expect(applies(accessories, car("comprehensive"))).toBe(false);
    expect(applies(accessories, car("liability_only", { accessories_value: "10000" }))).toBe(false);
    expect(applies(accessories, miscd("comprehensive", { accessories_value: "10000" }))).toBe(false);
  });

  it("value × p.accessories_percent / 100, a positive OD line before NCB", () => {
    const c = runSteps(car("comprehensive", { accessories_value: "10000" }), odRate, accessories);
    const line = lineOf(c, "accessories");
    expect(line.amount.toString()).toBe("400.00");
    expect(line.section).toBe("OD");
    expect(line.rate?.toString()).toBe("4.000");
    expect(c.acc.odBeforeNcb.toString()).toBe("12400.00");
  });

  it("is allowed on an EV", () => {
    const c = runSteps(
      car("comprehensive", { fuel: "ev", cc_band: undefined, kw_band: 1, accessories_value: "10000" }),
      odRate,
      accessories,
    );
    expect(lineOf(c, "accessories").amount.toString()).toBe("400.00");
  });
});

describe("gvw_surcharge", () => {
  it("applies to a goods four-wheeler on an OD variant only", () => {
    expect(applies(gvwSurcharge, goods("comprehensive"))).toBe(true);
    expect(applies(gvwSurcharge, goods("liability_only"))).toBe(false);
    expect(applies(gvwSurcharge, car("comprehensive"))).toBe(false);
  });

  for (const [kg, amount] of [
    [12000, undefined],
    [12001, "27.00"],
    [15000, "810.00"],
    [15050, "837.00"],
  ] as const) {
    it(`${kg} kg: ${amount ?? "no line"} (each 100 kg or part above 12,000 × 27)`, () => {
      const c = runSteps(goods("comprehensive", { gvw_kg: kg }), odRate, gvwSurcharge);
      const line = c.lines.find((l) => l.code === "gvw_surcharge");
      if (amount === undefined) {
        expect(line).toBeUndefined();
        expect(c.acc.odBeforeNcb.toString()).toBe("20000.00");
      } else {
        expect(line?.amount.toString()).toBe(amount);
        expect(line?.section).toBe("OD");
        expect(c.acc.odBeforeNcb.toString()).toBe(c.acc.basicOd.plus(line!.amount).toString());
      }
    });
  }
});

describe("imt23", () => {
  it("applies on an OD variant of a class offering it, when selected", () => {
    expect(applies(imt23, goods("comprehensive", { imt23: true }))).toBe(true);
    expect(applies(imt23, goods("comprehensive", { imt23: false }))).toBe(false);
    expect(applies(imt23, goods("comprehensive"))).toBe(false);
    expect(applies(imt23, goods("liability_only", { imt23: true }))).toBe(false);
    expect(applies(imt23, car("comprehensive", { imt23: true }))).toBe(false);
  });

  it("basic OD × p.imt23_percent / 100 (the base is basic OD only by default), a positive OD line before NCB", () => {
    const c = runSteps(goods("comprehensive", { imt23: true, accessories_value: "10000" }), odRate, accessories, imt23);
    const line = lineOf(c, "imt23");
    expect(line.amount.toString()).toBe("3000.00");
    expect(line.section).toBe("OD");
    expect(line.base?.toString()).toBe("20000.00");
    expect(line.rate?.toString()).toBe("15.000");
    expect(c.acc.odBeforeNcb.toString()).toBe("23400.00");
  });
});

describe("ncb", () => {
  it("applies on an OD variant from age 1, or on new with an enabled transfer, with a percentage above zero", () => {
    expect(applies(ncb, car("comprehensive", { ncb_pct: 25 }))).toBe(true);
    expect(applies(ncb, car("own_damage_only", { ncb_pct: 25 }))).toBe(true);
    expect(applies(ncb, car("comprehensive", { vehicle_age: "over10", ncb_pct: 25 }))).toBe(true);
    expect(applies(ncb, car("comprehensive", { vehicle_age: "new", ncb_pct: 25 }))).toBe(false);
    expect(applies(ncb, car("comprehensive", { vehicle_age: "new", ncb_pct: 25, ncb_transfer: true }))).toBe(true);
    expect(applies(ncb, car("comprehensive", { ncb_pct: 0 }))).toBe(false);
    expect(applies(ncb, car("comprehensive"))).toBe(false);
    expect(applies(ncb, car("liability_only", { ncb_pct: 25 }))).toBe(false);
  });

  it("odBeforeNcb × ncb_pct / 100, a negative OD line that sets odAfterNcb", () => {
    const c = runSteps(car("comprehensive", { ncb_pct: 25 }), odRate, ncb);
    const line = lineOf(c, "ncb");
    expect(line.amount.toString()).toBe("-3000.00");
    expect(line.section).toBe("OD");
    expect(line.base?.toString()).toBe("12000.00");
    expect(line.rate?.toString()).toBe("25.000");
    expect(c.acc.odBeforeNcb.toString()).toBe("12000.00");
    expect(c.acc.odAfterNcb.toString()).toBe("9000.00");
  });

  it("the base is every OD line so far: accessories and kit OD are inside it", () => {
    const c = runSteps(
      car("comprehensive", { ncb_pct: 25, accessories_value: "10000", cng_lpg_kit: { type: "external", kit_value: "20000" } }),
      odRate,
      cngKit,
      accessories,
      ncb,
    );
    // 12,000 + 800 + 400 = 13,200 → 3,300.
    expect(lineOf(c, "ncb").amount.toString()).toBe("-3300.00");
    expect(c.acc.odAfterNcb.toString()).toBe("9900.00");
  });

  it("the base is net of the voluntary deductible", () => {
    // 800 − 40 = 760 → 20% = 152.
    const c = runSteps(bike("comprehensive", "40000", { voluntary_deductible: 500, ncb_pct: 20 }), odRate, voluntaryDeductible, ncb);
    expect(lineOf(c, "ncb").base?.toString()).toBe("760.00");
    expect(lineOf(c, "ncb").amount.toString()).toBe("-152.00");
  });
});

describe("commercial_discount", () => {
  it("applies on an OD variant with a discount above zero", () => {
    expect(applies(commercialDiscount, car("comprehensive", { adjustment: { type: "discount", pct: "10" } }))).toBe(true);
    expect(applies(commercialDiscount, car("comprehensive", { adjustment: { type: "discount", pct: "0" } }))).toBe(false);
    expect(applies(commercialDiscount, car("comprehensive", { adjustment: { type: "loading", pct: "10" } }))).toBe(false);
    expect(applies(commercialDiscount, car("comprehensive"))).toBe(false);
    expect(applies(commercialDiscount, car("liability_only", { adjustment: { type: "discount", pct: "10" } }))).toBe(false);
  });

  it("odAfterNcb × pct / 100, a negative OD line; it compounds with NCB", () => {
    const c = runSteps(car("comprehensive", { ncb_pct: 25, adjustment: { type: "discount", pct: "10" } }), odRate, ncb, commercialDiscount);
    const line = lineOf(c, "commercial_discount");
    expect(line.amount.toString()).toBe("-900.00");
    expect(line.section).toBe("OD");
    expect(line.base?.toString()).toBe("9000.00");
    expect(c.acc.commercialDiscount.toString()).toBe("900.00");
    expect(c.acc.odAfterNcb.toString()).toBe("9000.00");
  });

  it("without NCB the base is odBeforeNcb", () => {
    const c = runSteps(car("comprehensive", { adjustment: { type: "discount", pct: "10" } }), odRate, ncb, commercialDiscount);
    expect(lineOf(c, "commercial_discount").amount.toString()).toBe("-1200.00");
  });
});

describe("addons", () => {
  it("applies on an OD variant with an add-on selected", () => {
    expect(applies(addons, car("comprehensive", { addons: { zero_dep: { amount: "1500" } } }))).toBe(true);
    expect(applies(addons, car("comprehensive", { addons: {} }))).toBe(false);
    expect(applies(addons, car("comprehensive"))).toBe(false);
    expect(applies(addons, car("liability_only", { addons: { zero_dep: { amount: "1500" } } }))).toBe(false);
  });

  it("one positive OD line per add-on, in capability order, untouched by NCB and discount", () => {
    const c = runSteps(
      car("comprehensive", {
        ncb_pct: 25,
        adjustment: { type: "discount", pct: "10" },
        addons: { consumable: { pct_of_od: "2" }, zero_dep: { amount: "1500" }, engine_protector: { pct_of_idv: "0.1" } },
      }),
      odRate,
      ncb,
      commercialDiscount,
      addons,
    );
    expect(c.lines.map((l) => [l.code, l.amount.toString()])).toEqual([
      ["basic_od", "12000.00"],
      ["ncb", "-3000.00"],
      ["commercial_discount", "-900.00"],
      ["addon_zero_dep", "1500.00"],
      ["addon_engine_protector", "400.00"],
      ["addon_consumable", "240.00"],
    ]);
    for (const code of ["addon_zero_dep", "addon_engine_protector", "addon_consumable"]) {
      expect(lineOf(c, code).section).toBe("OD");
    }
    expect(c.acc.addons.toString()).toBe("2140.00");
    // totalOd = odAfterNcb − commercialDiscount + addons.
    expect(c.acc.totalOd.toString()).toBe("10240.00");
  });

  it("an add-on with no user value is priced from p.addons.<code>.*", () => {
    const c = runSteps(car("comprehensive", { addons: { zero_dep: {} } }), odRate, addons);
    expect(lineOf(c, "addon_zero_dep").amount.toString()).toBe("1600.00");
  });

  it("an add-on with no user value and no parameter throws MissingTariffError; never a zero", () => {
    const c = runSteps(car("comprehensive", { addons: { rti: {} } }), odRate);
    expect(() => runSteps(c, addons)).toThrow(MissingTariffError);
  });
});
