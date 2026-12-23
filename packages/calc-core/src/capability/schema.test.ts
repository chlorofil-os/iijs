// CC-05 capability: the served schema (specs/15 "## CC-05" behaviour 5; Tests: schema snapshot per class).
// The field lists follow the disclosure order of reference/quote-flow-rules.md §2.1, the class matrix of
// reference/calc-rules.md §3 and the gating of quote-flow-rules §2.2. Option lists that are tariff data come
// from the anonymised fixture below, never from the capability.
import { describe, expect, it } from "vitest";
import type { VehicleClass } from "../domain/index.js";
import { allCapabilities, getCapability, toClassSchema } from "./index.js";
import type { FieldCondition, FieldSchema, OptionLists } from "./index.js";

const LISTS: OptionLists = {
  ncbPercents: ["0", "20", "25", "35", "45", "50"],
  loadingPercents: ["10", "25", "50"],
  discountPercentRange: { min: "0", max: "60" },
  voluntaryDeductibles: ["0", "500", "1000"],
  passengerCoverAmounts: ["100000", "200000"],
};

// The whole served field list per class, every property of every field (type, options, limits,
// availableWhen, requiredWhen, default), written out from calc-rules §3 / §7 and quote-flow-rules §2
// rather than derived from schema.ts. Only the large groups every class repeats (add-ons, adjustment,
// accessories and kit) are built by the helpers below, from the variant and fuel lists of the class.

const C = "comprehensive";
const L = "liability_only";
const O = "own_damage_only";
const AGES = ["new", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "over10"];
const ADDONS = ["zero_dep", "engine_protector", "consumable", "rti", "towing_rsa", "ncb_protect", "ev_battery_protect"];

const variantIn = (variants: string[]): FieldCondition => ({ field: "policy_variant", op: "in", values: variants });
const fuelIn = (fuels: string[]): FieldCondition => ({ field: "inputs.fuel", op: "in", values: fuels });
const unset = (field: string): FieldCondition => ({ field, op: "unset" });

/** Money: positive, 2 decimals (insured value, kit value). */
const POSITIVE_MONEY = { min: "0", minExclusive: true, maxDecimals: 2 };
const MONEY = { min: "0", maxDecimals: 2 };
const PERCENT = { min: "0", maxDecimals: 3 };

function variantField(variants: string[]): FieldSchema {
  return { field: "policy_variant", type: "enum", options: variants, availableWhen: [], requiredWhen: [] };
}
function zoneField(zones: string[], od: string[]): FieldSchema {
  return { field: "inputs.zone", type: "enum", options: zones, availableWhen: [variantIn(od)], requiredWhen: [] };
}
function fuelField(fuels: string[]): FieldSchema {
  return { field: "inputs.fuel", type: "enum", options: fuels, availableWhen: [], requiredWhen: [] };
}
function subclassField(options: string[]): FieldSchema {
  return { field: "inputs.subclass", type: "enum", options, availableWhen: [], requiredWhen: [] };
}
const AGE_FIELD: FieldSchema = {
  field: "inputs.vehicle_age",
  type: "enum",
  options: AGES,
  availableWhen: [],
  requiredWhen: [],
};
function bandFields(max: string): FieldSchema[] {
  return [
    {
      field: "inputs.cc_band",
      type: "integer",
      limits: { min: "1", max },
      availableWhen: [fuelIn(["non-ev"])],
      requiredWhen: [],
    },
    { field: "inputs.kw_band", type: "integer", limits: { min: "1", max }, availableWhen: [fuelIn(["ev"])], requiredWhen: [] },
  ];
}
function insuredValueField(od: string[]): FieldSchema {
  return {
    field: "inputs.insured_value",
    type: "decimal",
    limits: POSITIVE_MONEY,
    availableWhen: [variantIn(od)],
    requiredWhen: [],
  };
}
function ncbField(od: string[]): FieldSchema {
  return {
    field: "inputs.ncb_pct",
    type: "enum",
    options: LISTS.ncbPercents,
    availableWhen: [variantIn(od), { field: "inputs.vehicle_age", op: "not_in", values: ["new"] }],
    requiredWhen: null,
  };
}
function adjustmentFields(od: string[]): FieldSchema[] {
  return [
    {
      field: "inputs.adjustment.type",
      type: "enum",
      options: ["loading", "discount"],
      availableWhen: [variantIn(od)],
      requiredWhen: null,
    },
    {
      field: "inputs.adjustment.pct",
      type: "enum",
      options: LISTS.loadingPercents,
      availableWhen: [variantIn(od), { field: "inputs.adjustment.type", op: "in", values: ["loading"] }],
      requiredWhen: [],
    },
    {
      field: "inputs.adjustment.pct",
      type: "decimal",
      limits: { min: "0", max: "60", maxDecimals: 3 },
      availableWhen: [variantIn(od), { field: "inputs.adjustment.type", op: "in", values: ["discount"] }],
      requiredWhen: [],
    },
  ];
}
function addonFields(od: string[]): FieldSchema[] {
  return ADDONS.flatMap((code): FieldSchema[] => {
    const p = `inputs.addons.${code}`;
    return [
      {
        field: `${p}.amount`,
        type: "decimal",
        limits: MONEY,
        availableWhen: [variantIn(od), unset(`${p}.pct_of_idv`), unset(`${p}.pct_of_od`)],
        requiredWhen: null,
      },
      {
        field: `${p}.pct_of_idv`,
        type: "decimal",
        limits: PERCENT,
        availableWhen: [variantIn(od), unset(`${p}.amount`), unset(`${p}.pct_of_od`)],
        requiredWhen: null,
      },
      {
        field: `${p}.pct_of_od`,
        type: "decimal",
        limits: PERCENT,
        availableWhen: [variantIn(od), unset(`${p}.amount`), unset(`${p}.pct_of_idv`)],
        requiredWhen: null,
      },
    ];
  });
}
function kitFields(od: string[], accessoryFuels: string[]): FieldSchema[] {
  return [
    {
      field: "inputs.accessories_value",
      type: "decimal",
      limits: MONEY,
      availableWhen: [variantIn(od), fuelIn(accessoryFuels)],
      requiredWhen: null,
    },
    {
      field: "inputs.cng_lpg_kit.type",
      type: "enum",
      options: ["none", "inbuilt", "external"],
      availableWhen: [fuelIn(["non-ev"])],
      requiredWhen: null,
      default: "none",
    },
    {
      field: "inputs.cng_lpg_kit.kit_value",
      type: "decimal",
      limits: POSITIVE_MONEY,
      availableWhen: [fuelIn(["non-ev"]), { field: "inputs.cng_lpg_kit.type", op: "in", values: ["external"] }, variantIn(od)],
      requiredWhen: [],
    },
  ];
}
function imt23Field(od: string[]): FieldSchema {
  return { field: "inputs.imt23", type: "boolean", availableWhen: [variantIn(od)], requiredWhen: null, default: false };
}
function cpaField(tp: string[]): FieldSchema {
  return { field: "inputs.cpa_amount", type: "decimal", limits: MONEY, availableWhen: [variantIn(tp)], requiredWhen: null };
}
function tpFlag(field: string, tp: string[]): FieldSchema {
  return { field, type: "boolean", availableWhen: [variantIn(tp)], requiredWhen: null, default: false };
}
function passengerCountField(tp: string[], requiredWhen: FieldCondition[] | null): FieldSchema {
  return {
    field: "inputs.passenger_cover.count",
    type: "integer",
    limits: { min: "1" },
    availableWhen: [variantIn(tp)],
    requiredWhen,
  };
}
function llEmployeesField(tp: string[], max: string): FieldSchema {
  return {
    field: "inputs.ll_employees",
    type: "integer",
    limits: { min: "0", max },
    availableWhen: [variantIn(tp)],
    requiredWhen: null,
    default: 0,
  };
}
const GVW_FIELD: FieldSchema = {
  field: "inputs.gvw_kg",
  type: "integer",
  limits: { min: "1" },
  availableWhen: [],
  requiredWhen: [],
};

// Variant groups: OD-pricing and TP-pricing variants of a class.
const OD3 = [C, O];
const TP3 = [C, L];
const OD2 = [C];
const TP2 = [C, L];
const ZONES_AB = ["A", "B"];
const ZONES_ABC = ["A", "B", "C"];
const NON_EV_EV = ["non-ev", "ev"];

/** The expected served schema per class, in disclosure order. */
const EXPECTED: Record<VehicleClass, FieldSchema[]> = {
  "two-wheeler": [
    variantField([C, L, O]),
    zoneField(ZONES_AB, OD3),
    fuelField(NON_EV_EV),
    AGE_FIELD,
    ...bandFields("4"),
    insuredValueField(OD3),
    ncbField(OD3),
    ...adjustmentFields(OD3),
    {
      field: "inputs.voluntary_deductible",
      type: "enum",
      options: LISTS.voluntaryDeductibles,
      availableWhen: [variantIn(OD3)],
      requiredWhen: null,
    },
    ...addonFields(OD3),
    cpaField(TP3),
    tpFlag("inputs.pillion_pa", TP3),
  ],
  "two-wheeler-pcv": [
    variantField([C, L]),
    zoneField(ZONES_AB, OD2),
    fuelField(NON_EV_EV),
    AGE_FIELD,
    ...bandFields("4"),
    insuredValueField(OD2),
    ncbField(OD2),
    ...adjustmentFields(OD2),
    ...addonFields(OD2),
    cpaField(TP2),
    tpFlag("inputs.paid_driver", TP2),
    tpFlag("inputs.passenger_cover.required", TP2),
  ],
  "private-car": [
    variantField([C, L, O]),
    zoneField(ZONES_AB, OD3),
    fuelField(NON_EV_EV),
    AGE_FIELD,
    ...bandFields("3"),
    insuredValueField(OD3),
    ncbField(OD3),
    ...adjustmentFields(OD3),
    ...addonFields(OD3),
    ...kitFields(OD3, NON_EV_EV),
    cpaField(TP3),
    {
      field: "inputs.passenger_cover.count",
      type: "integer",
      limits: { min: "0" },
      availableWhen: [variantIn(TP3)],
      requiredWhen: null,
    },
    {
      field: "inputs.passenger_cover.pa_sum_insured",
      type: "enum",
      options: LISTS.passengerCoverAmounts,
      availableWhen: [variantIn(TP3), { field: "inputs.passenger_cover.count", op: "gt", value: 0 }],
      requiredWhen: [],
    },
    llEmployeesField(TP3, "1"),
    tpFlag("inputs.geo_extension", TP3),
  ],
  "pcv-taxi": [
    variantField([C, L]),
    zoneField(ZONES_AB, OD2),
    fuelField(NON_EV_EV),
    AGE_FIELD,
    ...bandFields("3"),
    insuredValueField(OD2),
    ncbField(OD2),
    ...adjustmentFields(OD2),
    ...addonFields(OD2),
    ...kitFields(OD2, NON_EV_EV),
    cpaField(TP2),
    passengerCountField(TP2, null),
    llEmployeesField(TP2, "1"),
    tpFlag("inputs.geo_extension", TP2),
  ],
  "pcv-three-wheeler": [
    variantField([C, L]),
    zoneField(ZONES_ABC, OD2),
    fuelField(NON_EV_EV),
    subclassField(["upto6", "6to17", "gt17"]),
    AGE_FIELD,
    insuredValueField(OD2),
    ncbField(OD2),
    ...adjustmentFields(OD2),
    ...addonFields(OD2),
    ...kitFields(OD2, NON_EV_EV),
    imt23Field(OD2),
    cpaField(TP2),
    passengerCountField(TP2, null),
    llEmployeesField(TP2, "5"),
    tpFlag("inputs.geo_extension", TP2),
  ],
  "pcv-bus": [
    variantField([C, L]),
    zoneField(ZONES_ABC, OD2),
    fuelField(NON_EV_EV),
    subclassField(["public", "school"]),
    AGE_FIELD,
    insuredValueField(OD2),
    ncbField(OD2),
    ...adjustmentFields(OD2),
    ...addonFields(OD2),
    ...kitFields(OD2, NON_EV_EV),
    imt23Field(OD2),
    cpaField(TP2),
    // The bus OD passenger loading needs the seat count on comprehensive (schema.ts, confirm).
    passengerCountField(TP2, [variantIn([C])]),
    llEmployeesField(TP2, "5"),
    tpFlag("inputs.geo_extension", TP2),
  ],
  "gcv-three-wheeler": [
    variantField([C, L]),
    zoneField(ZONES_ABC, OD2),
    fuelField(NON_EV_EV),
    subclassField(["private", "public"]),
    AGE_FIELD,
    insuredValueField(OD2),
    ncbField(OD2),
    ...adjustmentFields(OD2),
    ...addonFields(OD2),
    ...kitFields(OD2, NON_EV_EV),
    imt23Field(OD2),
    cpaField(TP2),
    llEmployeesField(TP2, "2"),
    tpFlag("inputs.geo_extension", TP2),
  ],
  "gcv-four-wheeler": [
    variantField([C, L]),
    zoneField(ZONES_ABC, OD2),
    fuelField(["non-ev", "ev", "bio-fuel"]),
    subclassField(["private", "public"]),
    AGE_FIELD,
    insuredValueField(OD2),
    GVW_FIELD,
    ncbField(OD2),
    ...adjustmentFields(OD2),
    ...addonFields(OD2),
    ...kitFields(OD2, ["non-ev", "ev", "bio-fuel"]),
    imt23Field(OD2),
    cpaField(TP2),
    llEmployeesField(TP2, "5"),
    tpFlag("inputs.geo_extension", TP2),
  ],
  "misc-d": [
    variantField([C, L]),
    zoneField(ZONES_ABC, OD2),
    AGE_FIELD,
    {
      field: "inputs.miscd_type",
      type: "enum",
      options: ["tractor_with_trailer", "tractor_without_trailer", "hearse", "ambulance", "construction_equipment"],
      availableWhen: [],
      requiredWhen: [],
    },
    insuredValueField(OD2),
    ncbField(OD2),
    ...adjustmentFields(OD2),
    ...addonFields(OD2),
    imt23Field(OD2),
    cpaField(TP2),
    llEmployeesField(TP2, "5"),
    tpFlag("inputs.geo_extension", TP2),
    {
      field: "inputs.miscd_imt.imt34",
      type: "enum",
      options: ["od", "net", "tp"],
      availableWhen: [
        variantIn(TP2),
        { field: "inputs.miscd_type", op: "in", values: ["tractor_with_trailer"] },
        { field: "inputs.miscd_imt.imt44", op: "not_in", values: [true] },
      ],
      requiredWhen: null,
    },
    {
      field: "inputs.miscd_imt.imt34",
      type: "enum",
      options: ["od", "net"],
      availableWhen: [
        variantIn(TP2),
        { field: "inputs.miscd_type", op: "in", values: ["tractor_without_trailer"] },
        { field: "inputs.miscd_imt.imt44", op: "not_in", values: [true] },
      ],
      requiredWhen: null,
    },
    {
      field: "inputs.miscd_imt.imt44",
      type: "boolean",
      availableWhen: [
        variantIn(TP2),
        { field: "inputs.miscd_type", op: "in", values: ["tractor_with_trailer", "tractor_without_trailer"] },
        unset("inputs.miscd_imt.imt34"),
      ],
      requiredWhen: null,
      default: false,
    },
    {
      field: "inputs.miscd_imt.imt46.passengers",
      type: "integer",
      limits: { min: "1" },
      availableWhen: [variantIn(TP2), { field: "inputs.miscd_type", op: "in", values: ["hearse", "ambulance"] }],
      requiredWhen: null,
    },
    {
      field: "inputs.miscd_imt.imt47",
      type: "boolean",
      availableWhen: [variantIn(OD2), { field: "inputs.miscd_type", op: "in", values: ["construction_equipment"] }],
      requiredWhen: null,
      default: false,
    },
  ],
};

function fieldOf(cls: VehicleClass, path: string, lists: OptionLists = LISTS): FieldSchema[] {
  return toClassSchema(getCapability(cls), lists).fields.filter((f) => f.field === path);
}

function one(cls: VehicleClass, path: string, lists: OptionLists = LISTS): FieldSchema {
  const found = fieldOf(cls, path, lists);
  expect(found, `${cls}: ${path}`).toHaveLength(1);
  return found[0]!;
}

describe("schema snapshot per class", () => {
  for (const c of allCapabilities()) {
    it(c.cls, () => {
      const schema = toClassSchema(c, LISTS);
      // Field by field first, so a failure names the path; then the whole list (order and count).
      const expected = EXPECTED[c.cls];
      schema.fields.forEach((f, i) => expect(f, `${c.cls} #${i} ${f.field}`).toEqual(expected[i]));
      expect(schema.fields).toEqual(expected);
      expect(schema.capability).toEqual(c);
    });
  }

  it("the fields that price the quote are required wherever they are offered (calc-rules §7)", () => {
    const always = [
      "policy_variant",
      "inputs.zone",
      "inputs.fuel",
      "inputs.subclass",
      "inputs.vehicle_age",
      "inputs.miscd_type",
      "inputs.cc_band",
      "inputs.kw_band",
      "inputs.insured_value",
      "inputs.gvw_kg",
    ];
    for (const c of allCapabilities()) {
      for (const f of toClassSchema(c, LISTS).fields.filter((x) => always.includes(x.field))) {
        expect(f.requiredWhen, `${c.cls}: ${f.field}`).toEqual([]);
      }
    }
    // Every OD class asks for the insured value; the GVW class for the weight.
    for (const c of allCapabilities()) {
      expect(one(c.cls, "inputs.insured_value").requiredWhen, c.cls).toEqual([]);
    }
    expect(one("gcv-four-wheeler", "inputs.gvw_kg").requiredWhen).toEqual([]);
    expect(one("pcv-bus", "inputs.passenger_cover.count").requiredWhen).toEqual([variantIn(["comprehensive"])]);
  });

  it("serves a copy of the capability, not the shared object", () => {
    const c = getCapability("pcv-bus");
    const schema = toClassSchema(c, LISTS);
    expect(schema.capability).not.toBe(c);
    expect(Object.isFrozen(schema.capability)).toBe(false);
  });
});

describe("structural option lists come from the capability", () => {
  it("policy variants, zones, fuels, subclass and equipment types", () => {
    expect(one("private-car", "policy_variant").options).toEqual(["comprehensive", "liability_only", "own_damage_only"]);
    expect(one("pcv-taxi", "policy_variant").options).toEqual(["comprehensive", "liability_only"]);
    expect(one("private-car", "inputs.zone").options).toEqual(["A", "B"]);
    expect(one("pcv-bus", "inputs.zone").options).toEqual(["A", "B", "C"]);
    expect(one("gcv-four-wheeler", "inputs.fuel").options).toEqual(["non-ev", "ev", "bio-fuel"]);
    expect(one("pcv-bus", "inputs.subclass").options).toEqual(["public", "school"]);
    expect(one("misc-d", "inputs.miscd_type").options).toEqual([
      "tractor_with_trailer",
      "tractor_without_trailer",
      "hearse",
      "ambulance",
      "construction_equipment",
    ]);
  });

  it("vehicle age offers new, 1 to 10 and over10", () => {
    expect(one("two-wheeler", "inputs.vehicle_age").options).toEqual(["new", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "over10"]);
  });

  it("the band runs 1 to the class band count; cc for non-EV, kW for EV", () => {
    const cc = one("two-wheeler", "inputs.cc_band");
    expect(cc.limits).toMatchObject({ min: "1", max: "4" });
    expect(cc.availableWhen).toEqual([{ field: "inputs.fuel", op: "in", values: ["non-ev"] }]);
    const kw = one("private-car", "inputs.kw_band");
    expect(kw.limits).toMatchObject({ min: "1", max: "3" });
    expect(kw.availableWhen).toEqual([{ field: "inputs.fuel", op: "in", values: ["ev"] }]);
  });

  it("the employee maximum is the capability limit", () => {
    const max: Record<string, string> = {
      "private-car": "1",
      "pcv-taxi": "1",
      "gcv-three-wheeler": "2",
      "gcv-four-wheeler": "5",
      "pcv-three-wheeler": "5",
      "pcv-bus": "5",
      "misc-d": "5",
    };
    for (const [cls, value] of Object.entries(max)) {
      expect(one(cls as VehicleClass, "inputs.ll_employees").limits, cls).toMatchObject({ min: "0", max: value });
    }
  });
});

describe("tariff option lists come from the caller", () => {
  it("NCB, loading, discount range, voluntary deductible and car passenger cover amounts", () => {
    expect(one("two-wheeler", "inputs.ncb_pct").options).toEqual(LISTS.ncbPercents);
    const pct = fieldOf("private-car", "inputs.adjustment.pct");
    expect(pct[0]!.options).toEqual(LISTS.loadingPercents);
    expect(pct[1]!.limits).toMatchObject({ min: "0", max: "60", maxDecimals: 3 });
    expect(one("two-wheeler", "inputs.voluntary_deductible").options).toEqual(LISTS.voluntaryDeductibles);
    expect(one("private-car", "inputs.passenger_cover.pa_sum_insured").options).toEqual(LISTS.passengerCoverAmounts);
  });

  it("other lists give other options without a change to the capability", () => {
    const other: OptionLists = { ...LISTS, ncbPercents: ["0", "20"], loadingPercents: ["15"] };
    expect(one("pcv-bus", "inputs.ncb_pct", other).options).toEqual(["0", "20"]);
    expect(fieldOf("pcv-bus", "inputs.adjustment.pct", other)[0]!.options).toEqual(["15"]);
  });

  it("an enabled NCB transfer adds the transfer choice on a new vehicle (OQ-48)", () => {
    const lists: OptionLists = { ...LISTS, ncbTransferEnabled: true };
    const fields = toClassSchema(getCapability("private-car"), lists).fields;
    const transfer = fields.find((f) => f.field === "inputs.ncb_transfer");
    expect(transfer?.type).toBe("boolean");
    expect(transfer?.availableWhen).toContainEqual({ field: "inputs.vehicle_age", op: "in", values: ["new"] });
    const ncb = fields.filter((f) => f.field === "inputs.ncb_pct");
    expect(ncb).toHaveLength(2);
    expect(ncb[0]!.availableWhen).toContainEqual({ field: "inputs.ncb_transfer", op: "in", values: [true] });
    expect(ncb[1]!.availableWhen).toContainEqual({ field: "inputs.vehicle_age", op: "not_in", values: ["new"] });
  });
});

describe("dependencies and defaults (quote-flow-rules §2.1, §2.2)", () => {
  const ODV = ["comprehensive", "own_damage_only"];
  const TPV = ["comprehensive", "liability_only"];

  it("zone, insured value and NCB are OD-variant fields; NCB is hidden on a new vehicle", () => {
    expect(one("private-car", "inputs.zone").availableWhen).toEqual([variantIn(ODV)]);
    expect(one("private-car", "inputs.insured_value").availableWhen).toEqual([variantIn(ODV)]);
    expect(one("pcv-taxi", "inputs.zone").availableWhen).toEqual([variantIn(["comprehensive"])]);
    expect(one("private-car", "inputs.ncb_pct").availableWhen).toEqual([
      variantIn(ODV),
      { field: "inputs.vehicle_age", op: "not_in", values: ["new"] },
    ]);
  });

  it("the insured value is a positive amount with at most 2 decimals", () => {
    expect(one("private-car", "inputs.insured_value").limits).toEqual({ min: "0", minExclusive: true, maxDecimals: 2 });
  });

  it("TP controls are hidden on stand-alone own damage", () => {
    for (const path of ["inputs.cpa_amount", "inputs.passenger_cover.count", "inputs.ll_employees", "inputs.geo_extension"]) {
      expect(one("private-car", path).availableWhen[0], path).toEqual(variantIn(TPV));
    }
    expect(one("two-wheeler", "inputs.pillion_pa").availableWhen).toEqual([variantIn(TPV)]);
  });

  it("the kit is non-EV only; its value is asked for an external kit on an OD variant", () => {
    const kit = one("private-car", "inputs.cng_lpg_kit.type");
    expect(kit.options).toEqual(["none", "inbuilt", "external"]);
    expect(kit.default).toBe("none");
    expect(kit.availableWhen).toEqual([{ field: "inputs.fuel", op: "in", values: ["non-ev"] }]);
    const value = one("private-car", "inputs.cng_lpg_kit.kit_value");
    expect(value.availableWhen).toEqual([
      { field: "inputs.fuel", op: "in", values: ["non-ev"] },
      { field: "inputs.cng_lpg_kit.type", op: "in", values: ["external"] },
      variantIn(ODV),
    ]);
    expect(value.requiredWhen).toEqual([]);
  });

  it("accessories stay available for EV", () => {
    expect(one("pcv-taxi", "inputs.accessories_value").availableWhen).toEqual([
      variantIn(["comprehensive"]),
      { field: "inputs.fuel", op: "in", values: ["non-ev", "ev"] },
    ]);
  });

  it("each add-on takes exactly one of amount, pct_of_idv, pct_of_od", () => {
    const amount = one("private-car", "inputs.addons.zero_dep.amount");
    expect(amount.availableWhen).toEqual([
      variantIn(ODV),
      { field: "inputs.addons.zero_dep.pct_of_idv", op: "unset" },
      { field: "inputs.addons.zero_dep.pct_of_od", op: "unset" },
    ]);
    expect(amount.limits).toEqual({ min: "0", maxDecimals: 2 });
    expect(one("private-car", "inputs.addons.rti.pct_of_idv").limits).toEqual({ min: "0", maxDecimals: 3 });
  });

  it("the adjustment shows loading percentages or a discount field, never both", () => {
    const pct = fieldOf("private-car", "inputs.adjustment.pct");
    expect(pct[0]!.availableWhen).toContainEqual({ field: "inputs.adjustment.type", op: "in", values: ["loading"] });
    expect(pct[1]!.availableWhen).toContainEqual({ field: "inputs.adjustment.type", op: "in", values: ["discount"] });
    expect(one("private-car", "inputs.adjustment.type").options).toEqual(["loading", "discount"]);
  });

  it("a car passenger count above zero requires the cover amount", () => {
    const amount = one("private-car", "inputs.passenger_cover.pa_sum_insured");
    expect(amount.availableWhen).toContainEqual({ field: "inputs.passenger_cover.count", op: "gt", value: 0 });
    expect(amount.requiredWhen).toEqual([]);
  });

  it("the two-wheeler-pcv passenger cover is one yes/no, not a count", () => {
    expect(fieldOf("two-wheeler-pcv", "inputs.passenger_cover.count")).toHaveLength(0);
    expect(one("two-wheeler-pcv", "inputs.passenger_cover.required").default).toBe(false);
  });

  it("unchecked and cleared controls have their defaults", () => {
    expect(one("pcv-bus", "inputs.imt23").default).toBe(false);
    expect(one("pcv-bus", "inputs.ll_employees").default).toBe(0);
    expect(one("pcv-bus", "inputs.geo_extension").default).toBe(false);
    expect(one("two-wheeler-pcv", "inputs.paid_driver").default).toBe(false);
  });

  it("misc-d: IMT 34 and 44 are exclusive and tractor-only; the tp base only with a trailer", () => {
    const imt34 = fieldOf("misc-d", "inputs.miscd_imt.imt34");
    expect(imt34[0]!.options).toEqual(["od", "net", "tp"]);
    expect(imt34[0]!.availableWhen).toContainEqual({ field: "inputs.miscd_type", op: "in", values: ["tractor_with_trailer"] });
    expect(imt34[1]!.options).toEqual(["od", "net"]);
    expect(imt34[1]!.availableWhen).toContainEqual({
      field: "inputs.miscd_type",
      op: "in",
      values: ["tractor_without_trailer"],
    });
    for (const f of imt34) {
      expect(f.availableWhen).toContainEqual({ field: "inputs.miscd_imt.imt44", op: "not_in", values: [true] });
    }
    const imt44 = one("misc-d", "inputs.miscd_imt.imt44");
    expect(imt44.availableWhen).toContainEqual({ field: "inputs.miscd_imt.imt34", op: "unset" });
    expect(imt44.availableWhen).toContainEqual({
      field: "inputs.miscd_type",
      op: "in",
      values: ["tractor_with_trailer", "tractor_without_trailer"],
    });
  });

  it("misc-d: IMT 46 passengers for hearse and ambulance, IMT 47 for construction equipment on comprehensive", () => {
    expect(one("misc-d", "inputs.miscd_imt.imt46.passengers").availableWhen).toEqual([
      variantIn(TPV),
      { field: "inputs.miscd_type", op: "in", values: ["hearse", "ambulance"] },
    ]);
    expect(one("misc-d", "inputs.miscd_imt.imt47").availableWhen).toEqual([
      variantIn(["comprehensive"]),
      { field: "inputs.miscd_type", op: "in", values: ["construction_equipment"] },
    ]);
  });

  it("every class requires the policy variant and the vehicle age", () => {
    for (const c of allCapabilities()) {
      expect(one(c.cls, "policy_variant").requiredWhen, c.cls).toEqual([]);
      expect(one(c.cls, "inputs.vehicle_age").requiredWhen, c.cls).toEqual([]);
    }
  });
});
