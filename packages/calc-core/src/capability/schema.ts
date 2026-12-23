// CC-05 capability: the served schema derived from a capability (specs/15 "## CC-05" behaviour 5;
// doc 03 §2; reference/calc-rules.md §7; reference/quote-flow-rules.md §2).
import type { PolicyVariant, VehicleAge } from "../domain/index.js";
import type {
  Capability,
  ClassSchema,
  FieldCondition,
  FieldSchema,
  FieldValue,
  OptionLists,
} from "./types.js";

const VARIANT = "policy_variant";
const FUEL = "inputs.fuel";
const AGE = "inputs.vehicle_age";
const MISCD_TYPE = "inputs.miscd_type";
const ADJUSTMENT_TYPE = "inputs.adjustment.type";
const KIT_TYPE = "inputs.cng_lpg_kit.type";
const PASSENGER_COUNT = "inputs.passenger_cover.count";
const IMT34 = "inputs.miscd_imt.imt34";
const IMT44 = "inputs.miscd_imt.imt44";

/** Variants that price own damage ("comp" in doc 03 §4) and variants that price third party. */
const OD_VARIANTS: readonly PolicyVariant[] = ["comprehensive", "own_damage_only"];
const TP_VARIANTS: readonly PolicyVariant[] = ["comprehensive", "liability_only"];

const AGE_OPTIONS: readonly VehicleAge[] = ["new", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "over10"];

/** Decimal places of a money amount and of a percentage (CONTRIBUTING.md "Editing rules"). */
const MONEY_DECIMALS = 2;
const PERCENT_DECIMALS = 3;

// Misc-D equipment types the IMT rules name (calc-rules §6); each is used only when the capability lists it.
const TRACTOR_WITH_TRAILER = "tractor_with_trailer";
const TRACTOR_WITHOUT_TRAILER = "tractor_without_trailer";
const IMT46_TYPES: readonly string[] = ["hearse", "ambulance"];
const IMT47_TYPES: readonly string[] = ["construction_equipment"];

const ADDON_INPUTS: readonly { key: "amount" | "pct_of_idv" | "pct_of_od"; decimals: number }[] = [
  { key: "amount", decimals: MONEY_DECIMALS },
  { key: "pct_of_idv", decimals: PERCENT_DECIMALS },
  { key: "pct_of_od", decimals: PERCENT_DECIMALS },
];

function isIn(field: string, values: readonly FieldValue[]): FieldCondition {
  return { field, op: "in", values: [...values] };
}

/** A deep, unfrozen copy. Internal to the unit: not re-exported by `index.ts`. */
export function copyCapability(c: Capability): Capability {
  const f = c.features;
  return {
    ...c,
    zones: [...c.zones],
    fuels: [...c.fuels],
    band: c.band === null ? null : { ...c.band },
    subclass: c.subclass === null ? null : { options: [...c.subclass.options] },
    miscdTypes: c.miscdTypes === null ? null : [...c.miscdTypes],
    variants: [...c.variants],
    features: {
      ...f,
      zero_dep: f.zero_dep === null ? null : { addons: [...f.zero_dep.addons] },
      accessories: f.accessories === null ? null : { fuels: [...f.accessories.fuels] },
      cng_kit: f.cng_kit === null ? null : { fuels: [...f.cng_kit.fuels] },
      ll_employees: f.ll_employees === null ? null : { ...f.ll_employees },
      passenger_cover: f.passenger_cover === null ? null : { ...f.passenger_cover },
    },
    steps: [...c.steps],
  };
}

/**
 * Turns a capability into the served schema: the field list with type, option lists, limits,
 * dependencies (`availableWhen`), required-when conditions and defaults. The option lists that are
 * tariff data come from the rate card through `lists`; the structural ones come from the capability.
 * Pass the capability of `effectiveCapability` to get the schema as narrowed by a guideline.
 */
export function toClassSchema(c: Capability, lists: OptionLists): ClassSchema {
  const f = c.features;
  const odVariants = c.variants.filter((v) => OD_VARIANTS.includes(v));
  const tpVariants = c.variants.filter((v) => TP_VARIANTS.includes(v));
  const hasOd = odVariants.length > 0;
  const hasTp = tpVariants.length > 0;
  const onOd = isIn(VARIANT, odVariants);
  const onTp = isIn(VARIANT, tpVariants);
  const fields: FieldSchema[] = [];

  // 1. Policy variant.
  fields.push({ field: VARIANT, type: "enum", options: [...c.variants], availableWhen: [], requiredWhen: [] });

  // 2. Zone: OD variants only; not accepted for liability only.
  if (hasOd) {
    fields.push({ field: "inputs.zone", type: "enum", options: [...c.zones], availableWhen: [onOd], requiredWhen: [] });
  }

  // 3. Fuel, where the class lists fuels.
  if (c.fuels.length > 0) {
    fields.push({ field: FUEL, type: "enum", options: [...c.fuels], availableWhen: [], requiredWhen: [] });
  }

  // 4. Subclass.
  if (c.subclass !== null) {
    fields.push({
      field: "inputs.subclass",
      type: "enum",
      options: [...c.subclass.options],
      availableWhen: [],
      requiredWhen: [],
    });
  }

  // 5. Vehicle age.
  fields.push({ field: AGE, type: "enum", options: [...AGE_OPTIONS], availableWhen: [], requiredWhen: [] });

  // 6. Equipment type (misc-d).
  if (c.miscdTypes !== null) {
    fields.push({ field: MISCD_TYPE, type: "enum", options: [...c.miscdTypes], availableWhen: [], requiredWhen: [] });
  }

  // 7. Band: engine capacity for a non-EV fuel, motor power for EV; the other must be absent.
  if (c.band !== null) {
    const limits = { min: "1", max: String(c.band.count) };
    const nonEvFuels = c.fuels.filter((fuel) => fuel !== "ev");
    if (nonEvFuels.length > 0) {
      fields.push({
        field: "inputs.cc_band",
        type: "integer",
        limits,
        availableWhen: [isIn(FUEL, nonEvFuels)],
        requiredWhen: [],
      });
    }
    if (c.fuels.includes("ev")) {
      fields.push({
        field: "inputs.kw_band",
        type: "integer",
        limits,
        availableWhen: [isIn(FUEL, ["ev"])],
        requiredWhen: [],
      });
    }
  }

  // 8. Insured value (IDV or sum insured, see capability.insuredValueBasis) and gross vehicle weight.
  if (hasOd) {
    fields.push({
      field: "inputs.insured_value",
      type: "decimal",
      limits: { min: "0", minExclusive: true, maxDecimals: MONEY_DECIMALS },
      availableWhen: [onOd],
      requiredWhen: [],
    });
  }
  if (c.gvw) {
    fields.push({ field: "inputs.gvw_kg", type: "integer", limits: { min: "1" }, availableWhen: [], requiredWhen: [] });
  }

  // 9. NCB: OD variants, age 1 or more; explicit transfer on new vehicles only (OQ-48).
  if (f.ncb && hasOd) {
    if (lists.ncbTransferEnabled === true) {
      const onNew = isIn(AGE, ["new"]);
      fields.push({
        field: "inputs.ncb_transfer", type: "boolean", requiredWhen: null,
        availableWhen: [onOd, onNew],
      }, {
        field: "inputs.ncb_pct", type: "enum", options: [...lists.ncbPercents], requiredWhen: null,
        availableWhen: [onOd, onNew, isIn("inputs.ncb_transfer", [true])],
      });
    }
    fields.push({
      field: "inputs.ncb_pct",
      type: "enum",
      options: [...lists.ncbPercents],
      availableWhen: [onOd, { field: AGE, op: "not_in", values: ["new"] }],
      requiredWhen: null,
    });
  }

  // 10. Additional options.

  // Adjustment: one of loading (from the card's list) or commercial discount (within the card's range).
  if (f.adjustment && hasOd) {
    fields.push({
      field: ADJUSTMENT_TYPE,
      type: "enum",
      options: ["loading", "discount"],
      availableWhen: [onOd],
      requiredWhen: null,
    });
    fields.push({
      field: "inputs.adjustment.pct",
      type: "enum",
      options: [...lists.loadingPercents],
      availableWhen: [onOd, isIn(ADJUSTMENT_TYPE, ["loading"])],
      requiredWhen: [],
    });
    fields.push({
      field: "inputs.adjustment.pct",
      type: "decimal",
      limits: {
        min: lists.discountPercentRange.min,
        max: lists.discountPercentRange.max,
        maxDecimals: PERCENT_DECIMALS,
      },
      availableWhen: [onOd, isIn(ADJUSTMENT_TYPE, ["discount"])],
      requiredWhen: [],
    });
  }

  if (f.voluntary_deductible && hasOd) {
    fields.push({
      field: "inputs.voluntary_deductible",
      type: "enum",
      options: [...lists.voluntaryDeductibles],
      availableWhen: [onOd],
      requiredWhen: null,
    });
  }

  // Add-ons: each add-on carries exactly one of amount, pct_of_idv, pct_of_od.
  if (f.zero_dep !== null && hasOd) {
    for (const code of f.zero_dep.addons) {
      for (const input of ADDON_INPUTS) {
        const others = ADDON_INPUTS.filter((o) => o.key !== input.key);
        fields.push({
          field: `inputs.addons.${code}.${input.key}`,
          type: "decimal",
          limits: { min: "0", maxDecimals: input.decimals },
          availableWhen: [
            onOd,
            ...others.map((o): FieldCondition => ({ field: `inputs.addons.${code}.${o.key}`, op: "unset" })),
          ],
          requiredWhen: null,
        });
      }
    }
  }

  if (f.accessories !== null && hasOd) {
    const fuels = f.accessories.fuels.filter((fuel) => c.fuels.includes(fuel));
    fields.push({
      field: "inputs.accessories_value",
      type: "decimal",
      limits: { min: "0", maxDecimals: MONEY_DECIMALS },
      availableWhen: [onOd, isIn(FUEL, fuels)],
      requiredWhen: null,
    });
  }

  // CNG/LPG kit: the kit TP applies to comprehensive and liability only, the kit OD to OD variants.
  if (f.cng_kit !== null) {
    const kitFuel = isIn(
      FUEL,
      f.cng_kit.fuels.filter((fuel) => c.fuels.includes(fuel)),
    );
    fields.push({
      field: KIT_TYPE,
      type: "enum",
      options: ["none", "inbuilt", "external"],
      availableWhen: [kitFuel],
      requiredWhen: null,
      default: "none",
    });
    // The kit value prices the kit OD only, so it is an OD-only field (confirm: specs/15 CC-06 rule 11
    // requires it for `external` without naming the variant; quote-flow-rules §2.1 hides kit OD on
    // liability only).
    if (hasOd) {
      fields.push({
        field: "inputs.cng_lpg_kit.kit_value",
        type: "decimal",
        limits: { min: "0", minExclusive: true, maxDecimals: MONEY_DECIMALS },
        availableWhen: [kitFuel, isIn(KIT_TYPE, ["external"]), onOd],
        requiredWhen: [],
      });
    }
  }

  if (f.imt23 && hasOd) {
    fields.push({ field: "inputs.imt23", type: "boolean", availableWhen: [onOd], requiredWhen: null, default: false });
  }

  if (hasTp) {
    // Optional: with no default configured on the card the engine requires it once CPA is selected
    // (calc-rules §6); that depends on a card parameter, not on the capability.
    if (f.cpa) {
      fields.push({
        field: "inputs.cpa_amount",
        type: "decimal",
        limits: { min: "0", maxDecimals: MONEY_DECIMALS },
        availableWhen: [onTp],
        requiredWhen: null,
      });
    }
    if (f.pillion_pa) {
      fields.push({
        field: "inputs.pillion_pa",
        type: "boolean",
        availableWhen: [onTp],
        requiredWhen: null,
        default: false,
      });
    }
    if (f.paid_driver) {
      fields.push({
        field: "inputs.paid_driver",
        type: "boolean",
        availableWhen: [onTp],
        requiredWhen: null,
        default: false,
      });
    }
    if (f.passenger_cover !== null) {
      switch (f.passenger_cover.kind) {
        case "required":
          fields.push({
            field: "inputs.passenger_cover.required",
            type: "boolean",
            availableWhen: [onTp],
            requiredWhen: null,
            default: false,
          });
          break;
        case "count_with_pa_sum_insured":
          fields.push({
            field: PASSENGER_COUNT,
            type: "integer",
            limits: { min: "0" },
            availableWhen: [onTp],
            requiredWhen: null,
          });
          fields.push({
            field: "inputs.passenger_cover.pa_sum_insured",
            type: "enum",
            options: [...lists.passengerCoverAmounts],
            availableWhen: [onTp, { field: PASSENGER_COUNT, op: "gt", value: 0 }],
            requiredWhen: [],
          });
          break;
        case "count":
          fields.push({
            field: PASSENGER_COUNT,
            type: "integer",
            limits: { min: "1" },
            availableWhen: [onTp],
            // The bus OD passenger loading is chosen by the declared passenger seats, so a
            // comprehensive bus quote needs the count (confirm: no spec states the field as required).
            requiredWhen:
              f.bus_passenger_load && c.variants.includes("comprehensive")
                ? [isIn(VARIANT, ["comprehensive"])]
                : null,
          });
          break;
      }
    }
    if (f.ll_employees !== null) {
      fields.push({
        field: "inputs.ll_employees",
        type: "integer",
        limits: { min: "0", max: String(f.ll_employees.max) },
        availableWhen: [onTp],
        requiredWhen: null,
        default: 0,
      });
    }
    if (f.geo_extension) {
      fields.push({
        field: "inputs.geo_extension",
        type: "boolean",
        availableWhen: [onTp],
        requiredWhen: null,
        default: false,
      });
    }
  }

  // Misc-D IMT 34 / 44 / 46 / 47 (calc-rules §6). IMT 34, 44 and 46 give TP lines, IMT 47 an OD line.
  if (f.miscd_imt && c.miscdTypes !== null) {
    const types = c.miscdTypes;
    const withTrailer = types.includes(TRACTOR_WITH_TRAILER);
    const withoutTrailer = types.includes(TRACTOR_WITHOUT_TRAILER);
    const tractorTypes = [
      ...(withTrailer ? [TRACTOR_WITH_TRAILER] : []),
      ...(withoutTrailer ? [TRACTOR_WITHOUT_TRAILER] : []),
    ];
    const imt46Types = IMT46_TYPES.filter((t) => types.includes(t));
    const imt47Types = IMT47_TYPES.filter((t) => types.includes(t));
    const imt44Off: FieldCondition = { field: IMT44, op: "not_in", values: [true] };

    if (hasTp) {
      // IMT 34 and IMT 44 are alternatives for tractors; the `tp` base only with a trailer.
      if (withTrailer) {
        fields.push({
          field: IMT34,
          type: "enum",
          options: ["od", "net", "tp"],
          availableWhen: [onTp, isIn(MISCD_TYPE, [TRACTOR_WITH_TRAILER]), imt44Off],
          requiredWhen: null,
        });
      }
      if (withoutTrailer) {
        fields.push({
          field: IMT34,
          type: "enum",
          options: ["od", "net"],
          availableWhen: [onTp, isIn(MISCD_TYPE, [TRACTOR_WITHOUT_TRAILER]), imt44Off],
          requiredWhen: null,
        });
      }
      if (tractorTypes.length > 0) {
        fields.push({
          field: IMT44,
          type: "boolean",
          availableWhen: [onTp, isIn(MISCD_TYPE, tractorTypes), { field: IMT34, op: "unset" }],
          requiredWhen: null,
          default: false,
        });
      }
      // Answering the passenger count selects IMT 46.
      if (imt46Types.length > 0) {
        fields.push({
          field: "inputs.miscd_imt.imt46.passengers",
          type: "integer",
          limits: { min: "1" },
          availableWhen: [onTp, isIn(MISCD_TYPE, imt46Types)],
          requiredWhen: null,
        });
      }
    }
    if (hasOd && imt47Types.length > 0) {
      fields.push({
        field: "inputs.miscd_imt.imt47",
        type: "boolean",
        availableWhen: [onOd, isIn(MISCD_TYPE, imt47Types)],
        requiredWhen: null,
        default: false,
      });
    }
  }

  return { capability: copyCapability(c), fields };
}
