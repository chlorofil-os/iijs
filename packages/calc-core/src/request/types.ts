// CC-06 request: the typed engine input (specs/15 "## CC-06"; doc 03 §2; reference/calc-rules.md §7).
import type { Fuel, PolicyVariant, VehicleAge, VehicleClass, Zone } from "../domain/index.js";

/** The add-ons of doc 03 §2, each emitted as its own line. */
export type AddonCode =
  | "zero_dep"
  | "engine_protector"
  | "consumable"
  | "rti"
  | "towing_rsa"
  | "ncb_protect"
  | "ev_battery_protect";

/**
 * One selected add-on: at most one amount source.
 * (confirm) specs/15 CC-06 rule 14 asks for exactly one of the three, while CC-12 behaviour 4 and doc 03 §4
 * step 11 price an add-on from the parameter `p.addons.<code>.*` when the user gives no value. An empty object
 * therefore selects the add-on at its parameter price; two or three sources are rejected.
 */
export interface AddonInput {
  /** Rupees, decimal string, at most 2 dp, ≥ 0. */
  amount?: string;
  /** Percent of the insured value, decimal string, at most 3 dp, 0..100. */
  pct_of_idv?: string;
  /** Percent of basic OD, decimal string, at most 3 dp, 0..100. */
  pct_of_od?: string;
}

export interface QuoteInputs {
  zone?: Zone;
  fuel?: Fuel;
  vehicle_age: VehicleAge;
  cc_band?: number;
  kw_band?: number;
  subclass?: string;
  gvw_kg?: number;
  miscd_type?: string;
  /** IDV or sum insured (capability `insuredValueBasis`), decimal string. */
  insured_value?: string;
  ncb_pct?: number;
  ncb_transfer?: boolean;
  adjustment?: { type: "loading" | "discount"; pct: string };
  voluntary_deductible?: number;
  addons?: Partial<Record<AddonCode, AddonInput>>;
  accessories_value?: string;
  cng_lpg_kit?: { type: "none" | "inbuilt" | "external"; kit_value?: string };
  cpa_amount?: string;
  pillion_pa?: boolean;
  paid_driver?: boolean;
  passenger_cover?: { required?: boolean; count?: number; pa_sum_insured?: 100000 | 200000 };
  ll_employees?: number;
  geo_extension?: boolean;
  imt23?: boolean;
  miscd_imt?: {
    imt34?: "od" | "net" | "tp";
    imt44?: boolean;
    imt46?: { passengers: number };
    imt47?: boolean;
  };
}

export interface QuoteRequest {
  vehicle_class: VehicleClass;
  policy_variant: PolicyVariant;
  insurer_id?: string;
  inputs: QuoteInputs;
}

type DeepReadonly<T> = T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

declare const validatedBrand: unique symbol;

/**
 * A request that passed `validateRequest` against a capability and option lists: a deep-frozen copy holding only
 * the keys the caller sent. The brand exists in the type only, so the object serialises as a plain request.
 */
export type ValidatedRequest = DeepReadonly<QuoteRequest> & { readonly [validatedBrand]: true };

/** `field` is the path of the offending value, e.g. "inputs.zone". */
export interface FieldError {
  field: string;
  /**
   * `unsupported_combination` for a zone / variant / class combination the capability excludes; every other
   * entry is a `validation_failed` detail (`required`, `not_offered`, `unknown_field`, `invalid`,
   * `out_of_range`, `not_in_list`, `conflict`).
   */
  code: string;
  message: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; errors: FieldError[] };
