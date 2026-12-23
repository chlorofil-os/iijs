// WEB-04 schema-form tests (specs/19 "## WEB-04" Tests: "visibility and reset as table-driven unit
// tests per class; no hidden value in the submitted request"): behaviour 3 and 4 against
// quote-flow-rules §2.2.
import { getCapability, validateRequest, type VehicleClass } from "@calc-v2/calc-core";
import { describe, expect, it } from "vitest";
import {
  answered,
  chainsOf,
  CLASSES,
  COMPREHENSIVE_CHAIN,
  LISTS,
  LISTS_WITH_TRANSFER,
  LIABILITY_CHAIN,
  schemaOf,
  type Step,
  withAnswers,
} from "./fixtures";
import { resetDependents, toRequest } from "./reset";
import { type FormValue, getPath, leafPaths, setPath } from "./value";
import { visibleFields } from "./visibility";

/** The comprehensive chain of a class plus two options every class offers: NCB and an add-on. */
function filled(cls: VehicleClass): FormValue {
  return withAnswers(answered(cls, COMPREHENSIVE_CHAIN[cls]), [
    ["inputs.ncb_pct", 20],
    ["inputs.addons.zero_dep.amount", "500"],
  ]);
}

/** The answers of `steps` that come before `path` in the chain. */
function before(steps: readonly Step[], path: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [p, v] of steps) {
    if (p === path) break;
    if (p.startsWith("inputs.")) out[p.slice("inputs.".length)] = v;
  }
  return out;
}

/** `prev` with one control changed, through `resetDependents`. */
function change(cls: VehicleClass, prev: FormValue, path: string, next: unknown, lists = LISTS): FormValue {
  return resetDependents(schemaOf(cls, lists), prev, setPath(prev, path, next));
}

/** Another value for the fuel and age triggers (quote-flow-rules §2.2), and for each class's subclass. */
const OTHER: Readonly<Record<string, unknown>> = {
  "inputs.fuel": "ev",
  "inputs.vehicle_age": 5,
};
const SUBCLASS_OTHER: Readonly<Partial<Record<VehicleClass, string>>> = {
  "pcv-three-wheeler": "6to17",
  "pcv-bus": "public",
  "gcv-three-wheeler": "private",
  "gcv-four-wheeler": "private",
};

describe("resetDependents: a changed trigger clears every later control (behaviour 3)", () => {
  it.each(CLASSES)("%s: changing the variant clears every input", (cls) => {
    const out = change(cls, filled(cls), "policy_variant", "liability_only");
    expect(out.policy_variant).toBe("liability_only");
    expect(out.vehicle_class).toBe(cls);
    expect(out.inputs).toEqual({});
  });

  for (const cls of CLASSES) {
    const chain = COMPREHENSIVE_CHAIN[cls];
    for (const [path] of chain) {
      if (!["inputs.fuel", "inputs.subclass", "inputs.vehicle_age"].includes(path)) continue;
      const other = path === "inputs.subclass" ? SUBCLASS_OTHER[cls] : OTHER[path];
      it(`${cls}: changing ${path} keeps the earlier answers and clears the later ones`, () => {
        const out = change(cls, filled(cls), path, other);
        expect(out.policy_variant).toBe("comprehensive");
        expect(out.inputs).toEqual({ ...before(chain, path), [path.slice("inputs.".length)]: other });
      });
    }
  }

  it.each(CLASSES)("%s: another class clears every input", (cls) => {
    const prev = filled(cls);
    const otherClass: VehicleClass = cls === "private-car" ? "pcv-taxi" : "private-car";
    const out = resetDependents(schemaOf(otherClass), prev, { ...prev, vehicle_class: otherClass });
    expect(out.vehicle_class).toBe(otherClass);
    expect(out.policy_variant).toBeUndefined();
    expect(out.inputs).toEqual({});
  });

  it.each(CLASSES)("%s: a control that is not a trigger (zone, insured value) clears nothing", (cls) => {
    const prev = filled(cls);
    const zone = change(cls, prev, "inputs.zone", "B" === getPath(prev, "inputs.zone") ? "A" : "B");
    expect(zone.inputs).toEqual({ ...prev.inputs, zone: zone.inputs.zone });
    const idv = change(cls, prev, "inputs.insured_value", "123456.50");
    expect(idv.inputs).toEqual({ ...prev.inputs, insured_value: "123456.50" });
  });
});

describe("resetDependents: options whose visibility depended on the change (behaviour 3, 4)", () => {
  const car = (): FormValue => filled("private-car");

  it("new age drops the NCB", () => {
    const out = change("private-car", car(), "inputs.vehicle_age", "new");
    expect(out.inputs.ncb_pct).toBeUndefined();
  });

  it("unselecting an enabled transfer on a new vehicle clears the NCB again", () => {
    const prev = withAnswers(answered("private-car", COMPREHENSIVE_CHAIN["private-car"]), [
      ["inputs.vehicle_age", "new"],
      ["inputs.ncb_transfer", true],
      ["inputs.ncb_pct", 25],
    ]);
    const kept = resetDependents(schemaOf("private-car", LISTS_WITH_TRANSFER), prev, prev);
    expect(kept.inputs.ncb_pct).toBe(25);
    const out = change("private-car", prev, "inputs.ncb_transfer", undefined, LISTS_WITH_TRANSFER);
    expect(out.inputs.ncb_transfer).toBeUndefined();
    expect(out.inputs.ncb_pct).toBeUndefined();
  });

  it("EV clears the CNG/LPG kit", () => {
    const prev = withAnswers(car(), [
      ["inputs.cng_lpg_kit.type", "external"],
      ["inputs.cng_lpg_kit.kit_value", "25000"],
    ]);
    const out = change("private-car", prev, "inputs.fuel", "ev");
    expect(out.inputs.cng_lpg_kit).toBeUndefined();
  });

  it("a kit other than external clears the kit value", () => {
    const prev = withAnswers(car(), [
      ["inputs.cng_lpg_kit.type", "external"],
      ["inputs.cng_lpg_kit.kit_value", "25000"],
    ]);
    expect(change("private-car", prev, "inputs.cng_lpg_kit.type", "inbuilt").inputs.cng_lpg_kit).toEqual({ type: "inbuilt" });
    expect(change("private-car", prev, "inputs.cng_lpg_kit.type", "none").inputs.cng_lpg_kit).toEqual({ type: "none" });
  });

  it("unticking an add-on clears its amount; the other add-ons stay", () => {
    const prev = withAnswers(car(), [["inputs.addons.rti.pct_of_idv", "1.5"]]);
    const out = change("private-car", prev, "inputs.addons.zero_dep", undefined);
    expect(out.inputs.addons).toEqual({ rti: { pct_of_idv: "1.5" } });
  });

  it("a ticked add-on with no amount stays ticked", () => {
    const out = change("private-car", car(), "inputs.addons.consumable", {});
    expect(out.inputs.addons?.consumable).toEqual({});
  });

  it("private-car: a passenger count of zero clears the passenger cover amount", () => {
    const prev = withAnswers(car(), [
      ["inputs.passenger_cover.count", 2],
      ["inputs.passenger_cover.pa_sum_insured", 100000],
    ]);
    expect(change("private-car", prev, "inputs.passenger_cover.count", 0).inputs.passenger_cover).toEqual({ count: 0 });
  });

  it("switching the adjustment between loading and discount clears the other's percentage", () => {
    const loading = withAnswers(car(), [
      ["inputs.adjustment.type", "loading"],
      ["inputs.adjustment.pct", "10"],
    ]);
    expect(change("private-car", loading, "inputs.adjustment.type", "discount").inputs.adjustment).toEqual({ type: "discount" });
    const discount = withAnswers(car(), [
      ["inputs.adjustment.type", "discount"],
      ["inputs.adjustment.pct", "12.5"],
    ]);
    expect(change("private-car", discount, "inputs.adjustment.type", "loading").inputs.adjustment).toEqual({ type: "loading" });
  });

  it("misc-d: another equipment type clears the IMT choice that depended on it", () => {
    const prev = withAnswers(answered("misc-d", COMPREHENSIVE_CHAIN["misc-d"]), [
      ["inputs.miscd_type", "tractor_with_trailer"],
      ["inputs.miscd_imt.imt34", "tp"],
    ]);
    const out = change("misc-d", prev, "inputs.miscd_type", "tractor_without_trailer");
    expect(out.inputs.miscd_type).toBe("tractor_without_trailer");
    expect(out.inputs.miscd_imt).toBeUndefined();
  });

  it("is pure: neither argument is changed", () => {
    const prev = car();
    const next = setPath(prev, "inputs.vehicle_age", 6);
    const copies = [JSON.stringify(prev), JSON.stringify(next)];
    resetDependents(schemaOf("private-car"), prev, next);
    expect([JSON.stringify(prev), JSON.stringify(next)]).toEqual(copies);
  });
});

describe("toRequest: no hidden value in the submitted request (behaviour 3)", () => {
  /** Values for controls that a liability-only or own-damage form hides. */
  const STALE: readonly Step[] = [
    ["inputs.zone", "A"],
    ["inputs.insured_value", "100000"],
    ["inputs.ncb_pct", 20],
    ["inputs.addons.zero_dep.amount", "500"],
    ["inputs.cpa_amount", "15"],
    ["inputs.ll_employees", 1],
    ["inputs.paid_driver", true],
    ["inputs.pillion_pa", true],
  ];

  for (const cls of CLASSES) {
    for (const [variant, chain] of chainsOf(cls)) {
      it(`${cls} ${variant}: every submitted input is shown, and the request passes validateRequest`, () => {
        const schema = schemaOf(cls);
        const value = withAnswers(answered(cls, chain), STALE.filter(([p]) => !chain.some(([q]) => q === p)));
        const request = toRequest(schema, value);
        const shown = new Set(visibleFields(schema, value));
        const sent = leafPaths(request).filter((p) => p.startsWith("inputs."));
        // An add-on tick `{}` is sent as its entry; its amount fields are what the form shows.
        expect(sent.filter((p) => !shown.has(p))).toEqual([]);
        const result = validateRequest(request, getCapability(cls), LISTS);
        const offeredErrors = result.ok ? [] : result.errors.filter((e) => e.code === "not_offered" || e.code === "unknown_field");
        expect(offeredErrors).toEqual([]);
      });
    }
  }

  it.each(CLASSES)("%s liability only: zone and insured value are not sent", (cls) => {
    const value = withAnswers(answered(cls, LIABILITY_CHAIN[cls]), STALE);
    const request = toRequest(schemaOf(cls), value);
    expect(request.inputs.zone).toBeUndefined();
    expect(request.inputs.insured_value).toBeUndefined();
    expect(request.inputs.ncb_pct).toBeUndefined();
    expect(request.inputs.addons).toBeUndefined();
  });

  it("private-car own damage: no TP input is sent", () => {
    const own: readonly Step[] = COMPREHENSIVE_CHAIN["private-car"].map(([p, v]): Step => (p === "policy_variant" ? [p, "own_damage_only"] : [p, v]));
    const request = toRequest(schemaOf("private-car"), withAnswers(answered("private-car", own), STALE));
    expect(request.inputs.cpa_amount).toBeUndefined();
    expect(request.inputs.ll_employees).toBeUndefined();
    expect(request.inputs.paid_driver).toBeUndefined();
    expect(request.inputs.passenger_cover).toBeUndefined();
  });

  it.each(CLASSES)("%s: options held back by an unanswered chain control are not sent", (cls) => {
    const value = setPath(filled(cls), "inputs.insured_value", undefined);
    const request = toRequest(schemaOf(cls), value);
    expect(request.inputs.ncb_pct).toBeUndefined();
    expect(request.inputs.addons).toBeUndefined();
    expect(request.inputs.gvw_kg).toBeUndefined();
    // The form keeps them, so they come back once the insured value is entered again.
    expect(value.inputs.ncb_pct).toBe(20);
  });

  it("a filled comprehensive form is a valid request for every class", () => {
    for (const cls of CLASSES) {
      const extra: readonly Step[] = cls === "pcv-bus" ? [["inputs.passenger_cover.count", 30]] : [];
      const request = toRequest(schemaOf(cls), withAnswers(filled(cls), extra));
      const result = validateRequest(request, getCapability(cls), LISTS);
      expect(result.ok ? [] : result.errors, cls).toEqual([]);
    }
  });
});
