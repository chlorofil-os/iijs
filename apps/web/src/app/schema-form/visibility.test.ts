// WEB-04 schema-form tests (specs/19 "## WEB-04" Tests: "visibility ... as table-driven unit tests
// per class"): behaviour 1, 2, 4, 5, 6 against quote-flow-rules §2.1 and §2.2.
import { describe, expect, it } from "vitest";
import {
  answered,
  chainsOf,
  CLASSES,
  COMPREHENSIVE_CHAIN,
  LISTS_WITH_TRANSFER,
  LIABILITY_CHAIN,
  OWN_DAMAGE_CHAIN,
  schemaOf,
  type Step,
  withAnswers,
} from "./fixtures";
import type { FormValue } from "./value";
import { visibleFields } from "./visibility";

const startsWithAny = (id: string, prefixes: readonly string[]) =>
  prefixes.some((p) => id === p || id.startsWith(`${p}.`));

describe("visibleFields: order of disclosure (behaviour 1)", () => {
  it.each(CLASSES)("%s: an empty form shows the policy variant only", (cls) => {
    expect(visibleFields(schemaOf(cls), { vehicle_class: cls, inputs: {} })).toEqual(["policy_variant"]);
  });

  for (const cls of CLASSES) {
    for (const [variant, chain] of chainsOf(cls)) {
      it(`${cls} ${variant}: each control appears only after the ones before it are answered`, () => {
        const schema = schemaOf(cls);
        const paths = chain.map(([path]) => path);
        for (let k = 0; k < chain.length; k += 1) {
          const value = answered(cls, chain.slice(0, k));
          expect(visibleFields(schema, value), `after ${k} answers`).toEqual(paths.slice(0, k + 1));
        }
      });

      it(`${cls} ${variant}: with the chain answered the chain comes first, then the options, in schema order`, () => {
        const schema = schemaOf(cls);
        const value = answered(cls, chain);
        const shown = visibleFields(schema, value);
        expect(shown.slice(0, chain.length)).toEqual(chain.map(([path]) => path));
        expect(shown.length).toBeGreaterThan(chain.length);
        expect(new Set(shown).size).toBe(shown.length);
        const order = [...new Set(schema.fields.map((f) => f.field))];
        const positions = shown.map((id) => order.indexOf(id));
        expect(positions.every((p) => p >= 0)).toBe(true);
        expect([...positions].sort((a, b) => a - b)).toEqual(positions);
      });
    }
  }
});

describe("visibleFields: variant gating (behaviour 2)", () => {
  const LIABILITY_HIDDEN = [
    "inputs.zone",
    "inputs.insured_value",
    "inputs.ncb_pct",
    "inputs.ncb_transfer",
    "inputs.adjustment",
    "inputs.addons",
    "inputs.accessories_value",
    "inputs.cng_lpg_kit.kit_value",
  ];
  const OWN_DAMAGE_HIDDEN = [
    "inputs.cpa_amount",
    "inputs.pillion_pa",
    "inputs.paid_driver",
    "inputs.passenger_cover",
    "inputs.ll_employees",
  ];

  it.each(CLASSES)("%s liability only: no zone, insured value, NCB, adjustment, add-on, accessories or kit OD", (cls) => {
    const schema = schemaOf(cls, LISTS_WITH_TRANSFER);
    // The options that reveal more controls are answered too, so nothing hides behind them.
    const value = withAnswers(answered(cls, LIABILITY_CHAIN[cls]), [
      ["inputs.cng_lpg_kit.type", "external"],
      ["inputs.adjustment.type", "loading"],
      ["inputs.passenger_cover.count", 2],
    ]);
    const shown = visibleFields(schema, value);
    expect(shown.filter((id) => startsWithAny(id, LIABILITY_HIDDEN))).toEqual([]);
  });

  it.each(Object.keys(OWN_DAMAGE_CHAIN))("%s stand-alone own damage: no TP control", (cls) => {
    const c = cls as keyof typeof OWN_DAMAGE_CHAIN;
    const chain = OWN_DAMAGE_CHAIN[c] ?? [];
    const value = withAnswers(answered(c, chain), [["inputs.passenger_cover.count", 2]]);
    const shown = visibleFields(schemaOf(c), value);
    expect(shown.filter((id) => startsWithAny(id, OWN_DAMAGE_HIDDEN))).toEqual([]);
    // The OD options stay.
    expect(shown).toContain("inputs.ncb_pct");
  });

  it("private-car comprehensive offers both the OD and the TP options", () => {
    const shown = visibleFields(schemaOf("private-car"), answered("private-car", COMPREHENSIVE_CHAIN["private-car"]));
    expect(shown).toEqual(expect.arrayContaining(["inputs.ncb_pct", "inputs.addons.zero_dep.amount", "inputs.cpa_amount", "inputs.ll_employees"]));
  });
});

describe("visibleFields: NCB, fuel, kit and add-ons (behaviour 4)", () => {
  const car = schemaOf("private-car");
  const carWithTransfer = schemaOf("private-car", LISTS_WITH_TRANSFER);
  const chain = COMPREHENSIVE_CHAIN["private-car"];
  const atAge = (age: unknown): FormValue =>
    answered("private-car", chain.map(([p, v]): Step => (p === "inputs.vehicle_age" ? [p, age] : [p, v])));

  it("age 1 or more shows NCB; new hides it", () => {
    expect(visibleFields(car, atAge(1))).toContain("inputs.ncb_pct");
    expect(visibleFields(car, atAge("new"))).not.toContain("inputs.ncb_pct");
    expect(visibleFields(car, atAge("new"))).not.toContain("inputs.ncb_transfer");
  });

  it("new with an enabled transfer shows NCB only once the transfer is selected", () => {
    const shown = visibleFields(carWithTransfer, atAge("new"));
    expect(shown).toContain("inputs.ncb_transfer");
    expect(shown).not.toContain("inputs.ncb_pct");
    expect(visibleFields(carWithTransfer, withAnswers(atAge("new"), [["inputs.ncb_transfer", true]]))).toContain("inputs.ncb_pct");
  });

  it("EV hides the CNG/LPG kit and keeps the accessories; the band is the motor power", () => {
    const ev = answered("private-car", [
      ["policy_variant", "comprehensive"],
      ["inputs.zone", "A"],
      ["inputs.fuel", "ev"],
      ["inputs.vehicle_age", 2],
      ["inputs.kw_band", 1],
      ["inputs.insured_value", "900000"],
    ]);
    const shown = visibleFields(car, ev);
    expect(shown).toContain("inputs.kw_band");
    expect(shown).not.toContain("inputs.cc_band");
    expect(shown.filter((id) => id.startsWith("inputs.cng_lpg_kit"))).toEqual([]);
    expect(shown).toContain("inputs.accessories_value");
  });

  it("an external kit reveals the kit value; inbuilt or none does not", () => {
    const base = atAge(3);
    expect(visibleFields(car, base)).toContain("inputs.cng_lpg_kit.type");
    expect(visibleFields(car, base)).not.toContain("inputs.cng_lpg_kit.kit_value");
    expect(visibleFields(car, withAnswers(base, [["inputs.cng_lpg_kit.type", "external"]]))).toContain("inputs.cng_lpg_kit.kit_value");
    expect(visibleFields(car, withAnswers(base, [["inputs.cng_lpg_kit.type", "inbuilt"]]))).not.toContain("inputs.cng_lpg_kit.kit_value");
    expect(visibleFields(car, withAnswers(base, [["inputs.cng_lpg_kit.type", "none"]]))).not.toContain("inputs.cng_lpg_kit.kit_value");
  });

  it("an add-on given as an amount no longer offers the other amount sources", () => {
    const base = atAge(3);
    expect(visibleFields(car, base)).toEqual(
      expect.arrayContaining(["inputs.addons.zero_dep.amount", "inputs.addons.zero_dep.pct_of_idv"]),
    );
    const shown = visibleFields(car, withAnswers(base, [["inputs.addons.zero_dep.amount", "1500"]]));
    expect(shown).toContain("inputs.addons.zero_dep.amount");
    expect(shown).not.toContain("inputs.addons.zero_dep.pct_of_idv");
    expect(shown).not.toContain("inputs.addons.zero_dep.pct_of_od");
  });

  it("private-car: a passenger count above zero reveals the passenger cover amount", () => {
    const base = atAge(3);
    expect(visibleFields(car, withAnswers(base, [["inputs.passenger_cover.count", 0]]))).not.toContain(
      "inputs.passenger_cover.pa_sum_insured",
    );
    expect(visibleFields(car, withAnswers(base, [["inputs.passenger_cover.count", 2]]))).toContain(
      "inputs.passenger_cover.pa_sum_insured",
    );
  });

  it("misc-d: the IMT controls follow the equipment type", () => {
    const md = schemaOf("misc-d");
    const typed = (type: string) =>
      answered("misc-d", COMPREHENSIVE_CHAIN["misc-d"].map(([p, v]): Step => (p === "inputs.miscd_type" ? [p, type] : [p, v])));
    const tractor = visibleFields(md, typed("tractor_with_trailer"));
    expect(tractor).toEqual(expect.arrayContaining(["inputs.miscd_imt.imt34", "inputs.miscd_imt.imt44"]));
    expect(tractor).not.toContain("inputs.miscd_imt.imt46.passengers");
    const hearse = visibleFields(md, typed("hearse"));
    expect(hearse).toContain("inputs.miscd_imt.imt46.passengers");
    expect(hearse).not.toContain("inputs.miscd_imt.imt34");
    // IMT 34 and IMT 44 exclude each other.
    expect(visibleFields(md, withAnswers(typed("tractor_with_trailer"), [["inputs.miscd_imt.imt34", "od"]]))).not.toContain(
      "inputs.miscd_imt.imt44",
    );
  });
});

describe("visibleFields: paid driver and employee liability (behaviour 5)", () => {
  for (const cls of CLASSES) {
    for (const [variant, chain] of chainsOf(cls)) {
      it(`${cls} ${variant}: never both`, () => {
        const shown = visibleFields(schemaOf(cls), answered(cls, chain));
        expect(shown.includes("inputs.paid_driver") && shown.includes("inputs.ll_employees")).toBe(false);
      });
    }
  }

  it("two-wheeler-pcv offers the paid driver, private-car the employee liability", () => {
    expect(visibleFields(schemaOf("two-wheeler-pcv"), answered("two-wheeler-pcv", COMPREHENSIVE_CHAIN["two-wheeler-pcv"]))).toContain(
      "inputs.paid_driver",
    );
    expect(visibleFields(schemaOf("private-car"), answered("private-car", COMPREHENSIVE_CHAIN["private-car"]))).toContain(
      "inputs.ll_employees",
    );
  });
});

describe("visibleFields: malformed values (Errors)", () => {
  it.each(CLASSES)("%s: a malformed value never throws", (cls) => {
    const junk = {
      vehicle_class: cls,
      policy_variant: 42,
      inputs: { zone: { x: 1 }, vehicle_age: [], insured_value: Number.NaN, addons: "zero_dep" },
    } as unknown as FormValue;
    expect(() => visibleFields(schemaOf(cls), junk)).not.toThrow();
    expect(visibleFields(schemaOf(cls), junk)[0]).toBe("policy_variant");
  });

  it("is pure: the value is not changed", () => {
    const value = Object.freeze(answered("private-car", COMPREHENSIVE_CHAIN["private-car"]));
    const copy = JSON.stringify(value);
    visibleFields(schemaOf("private-car"), value);
    expect(JSON.stringify(value)).toBe(copy);
  });
});
