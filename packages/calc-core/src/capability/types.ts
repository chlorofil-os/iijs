// CC-05 capability: types (specs/15 "## CC-05"; doc 03 §2, §3; reference/calc-rules.md §3).
import type { Fuel, PolicyVariant, VehicleClass, Zone } from "../domain/index.js";

/**
 * The step codes of the pipeline, in the order of specs/15 "## CC-09" (the step table).
 * The list lives here because `Capability.steps` is typed by it and CC-05 may import only CC-01;
 * CC-09 owns the step modules and `STEP_ORDER` and re-exports `StepCode` from here (confirm:
 * specs/15 names `StepCode` in the public interface of CC-09 but uses it in the CC-05 LLD).
 */
export type StepCode =
  | "od_rate"
  | "tp_rate"
  | "voluntary_deductible"
  | "bus_passenger_load"
  | "miscd_imt46_47"
  | "cng_kit"
  | "accessories"
  | "gvw_surcharge"
  | "imt23"
  | "ncb"
  | "commercial_discount"
  | "addons"
  | "miscd_imt34_44"
  | "tp_items"
  | "net_before_loading"
  | "loading"
  | "gst"
  | "final";

/** Shape of `inputs.passenger_cover` per class (doc 03 §2). */
export type PassengerCoverKind =
  /** `{ required: boolean }`: one flat TP amount, not multiplied by a count (two-wheeler-pcv, OQ-12). */
  | "required"
  /** `{ count, pa_sum_insured }`: personal accident per passenger for a chosen cover amount (private-car). */
  | "count_with_pa_sum_insured"
  /** `{ count }`: per-passenger TP from the card (pcv-taxi, pcv-three-wheeler, pcv-bus). */
  | "count";

/**
 * What a class offers beyond the base rate (calc-rules §3). `false` or `null` = not offered.
 * The property names are the capability keys a guideline rule (`target_kind = 'capability'`)
 * names in `target_key` (doc 03 §3, §7A). They hold no rate, amount or tax value.
 */
export interface FeatureSet {
  /** No-claim bonus (OD variants, age 1 or more). */
  ncb: boolean;
  /** One `adjustment`: loading or commercial discount (OD variants). */
  adjustment: boolean;
  /**
   * The add-on group ("zero-dep group" of calc-rules §3; doc 03 §3 names the key `zero_dep`):
   * the add-on codes the class offers in `inputs.addons` (OD variants).
   */
  zero_dep: null | { addons: string[] };
  /** Voluntary deductible (OD variants). */
  voluntary_deductible: boolean;
  /** Accessories value (OD variants), for the listed fuels. */
  accessories: null | { fuels: Fuel[] };
  /** CNG/LPG kit (IMT 25), for the listed fuels. */
  cng_kit: null | { fuels: Fuel[] };
  /** IMT-23 (OD variants). */
  imt23: boolean;
  /** Geographical extension (IMT-1). */
  geo_extension: boolean;
  /** Compulsory owner-driver personal accident cover (`cpa_amount`, TP variants). */
  cpa: boolean;
  /** Pillion rider personal accident cover. */
  pillion_pa: boolean;
  /** Legal liability to a paid driver (IMT 28). Never offered together with `ll_employees`. */
  paid_driver: boolean;
  /** Legal liability to employees (IMT 29 / 39 / 40): the product limit on the count. */
  ll_employees: null | { max: number };
  /** Passenger cover and the shape of its input. */
  passenger_cover: null | { kind: PassengerCoverKind };
  /** GVW surcharge on OD. */
  gvw_surcharge: boolean;
  /** Misc-D IMT 34 / 44 / 46 / 47 (`inputs.miscd_imt`). */
  miscd_imt: boolean;
  /** Bus OD passenger loading by declared passenger seats (OQ-10). */
  bus_passenger_load: boolean;
}

/** A key of `FeatureSet`. */
export type FeatureKey = keyof FeatureSet;

export interface Capability {
  cls: VehicleClass;
  insuredValueBasis: "idv" | "sum_insured";
  zones: Zone[];
  /** Request fuels the class offers; empty where the tariff has no fuel split (misc-d). */
  fuels: Fuel[];
  /** Which age bands of the card apply. */
  ageSlabGroup: "private" | "commercial";
  band: null | { nonEv: "engine_capacity"; ev: "power_output"; count: number };
  subclass: null | { options: string[] };
  gvw: boolean;
  miscdTypes: null | string[];
  variants: PolicyVariant[];
  /** 5 two-wheeler, 3 private-car, 1 otherwise. */
  newTpTenureYears: number;
  features: FeatureSet;
  /** Ordered subset of the CC-09 step list. */
  steps: StepCode[];
}

/**
 * The guideline as CC-05 sees it. The caller wraps CC-04 (`isCapabilityAllowed(g, cls, key)`) so that
 * CC-05 depends on CC-01 only (specs/14 §3.1).
 */
export interface RegulatoryGuideline_Like {
  /** False when the guideline switches the capability key off for the class. */
  isCapabilityAllowed(cls: VehicleClass, capabilityKey: string): boolean;
  /**
   * Upper bound a `bounded` capability rule puts on a numeric capability (the employee maximum);
   * `undefined` when there is no such rule. Optional: without it only switching off is applied.
   * (confirm: specs/15 CC-04 describes the bound but exposes only the boolean `isCapabilityAllowed`.)
   */
  capabilityMax?(cls: VehicleClass, capabilityKey: string): number | undefined;
}

/**
 * Option lists that are tariff data: taken from the rate card in force by the caller (CAT-01) and
 * passed in. Values are the decimal strings of the card, matched by code, never by label.
 * (confirm: the specs name `OptionLists` but do not give its shape.)
 */
export interface OptionLists {
  /** NCB percentages offered (`inputs.ncb_pct`). */
  ncbPercents: string[];
  /** Explicit opt-in supplied by the published bundle, never by the quote. */
  ncbTransferEnabled?: boolean;
  /** Loading percentages offered (`inputs.adjustment.pct` when the type is `loading`). */
  loadingPercents: string[];
  /** Inclusive range of the commercial discount percentage. */
  discountPercentRange: { min: string; max: string };
  /** Voluntary-deductible amounts offered (`inputs.voluntary_deductible`). */
  voluntaryDeductibles: string[];
  /** Car passenger personal-accident cover amounts (`inputs.passenger_cover.pa_sum_insured`). */
  passengerCoverAmounts: string[];
}

export type FieldValue = string | number | boolean;

/**
 * A condition on another field of the request, by field path.
 * - `in`: the field is answered and its value is listed.
 * - `not_in`: the field is unanswered or its value is not listed.
 * - `gt`: the field is answered with a number above `value`.
 * - `set` / `unset`: the field is answered / not answered.
 */
export type FieldCondition =
  | { field: string; op: "in" | "not_in"; values: FieldValue[] }
  | { field: string; op: "gt"; value: number }
  | { field: string; op: "set" | "unset" };

export interface FieldLimits {
  /** Lower bound as a decimal string; inclusive unless `minExclusive`. */
  min?: string;
  minExclusive?: boolean;
  /** Inclusive upper bound as a decimal string. */
  max?: string;
  /** Largest number of decimal places a `decimal` field accepts. */
  maxDecimals?: number;
}

/**
 * One field of the form and of the request.
 * `field` is the path used in field errors (`policy_variant`, `inputs.zone`, `inputs.cng_lpg_kit.kit_value`).
 * A path can appear twice when its shape depends on another answer (`inputs.adjustment.pct`,
 * `inputs.miscd_imt.imt34`); the `availableWhen` lists of the two entries then exclude each other.
 */
export interface FieldSchema {
  field: string;
  /** `decimal` is a decimal string, never a JS number; `integer` is a whole JS number. */
  type: "enum" | "integer" | "decimal" | "boolean";
  /** The allowed codes of an `enum` field. */
  options?: FieldValue[];
  limits?: FieldLimits;
  /**
   * Dependencies: every condition must hold for the field to be offered. An empty list means always
   * offered. A field that is not offered must be absent from the request (calc-rules §7).
   */
  availableWhen: FieldCondition[];
  /**
   * `null`: optional. Otherwise the field is required whenever it is offered and every listed
   * condition holds (an empty list means required whenever offered).
   */
  requiredWhen: FieldCondition[] | null;
  /** Value of an untouched or cleared control (quote-flow-rules §2.2). */
  default?: FieldValue;
}

/** What `GET /vehicle-classes/{slug}/schema` serves: the capability and the field list derived from it. */
export interface ClassSchema {
  capability: Capability;
  /** In the order of disclosure of quote-flow-rules §2.1. */
  fields: FieldSchema[];
}
