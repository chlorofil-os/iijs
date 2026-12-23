// CC-06 request: validateRequest (specs/15 "## CC-06" behaviour 1 to 16; reference/calc-rules.md §7).
// Driven only by the capability and the option lists of the card; never throws for bad input.
import type { Fuel, PolicyVariant, VehicleAge, VehicleClass, Zone } from "../domain/index.js";
import type { Capability, OptionLists } from "../capability/index.js";
import type { AddonCode, FieldError, Result, ValidatedRequest } from "./types.js";

type Json = Record<string, unknown>;

const TOP_LEVEL_KEYS = ["vehicle_class", "policy_variant", "insurer_id", "inputs"] as const;
const INPUT_KEYS = [
  "zone",
  "fuel",
  "vehicle_age",
  "cc_band",
  "kw_band",
  "subclass",
  "gvw_kg",
  "miscd_type",
  "insured_value",
  "ncb_pct",
  "ncb_transfer",
  "adjustment",
  "voluntary_deductible",
  "addons",
  "accessories_value",
  "cng_lpg_kit",
  "cpa_amount",
  "pillion_pa",
  "paid_driver",
  "passenger_cover",
  "ll_employees",
  "geo_extension",
  "imt23",
  "miscd_imt",
] as const;

const VEHICLE_CLASSES: readonly VehicleClass[] = [
  "two-wheeler",
  "two-wheeler-pcv",
  "private-car",
  "pcv-taxi",
  "pcv-three-wheeler",
  "pcv-bus",
  "gcv-three-wheeler",
  "gcv-four-wheeler",
  "misc-d",
];
const VARIANTS: readonly PolicyVariant[] = ["comprehensive", "liability_only", "own_damage_only"];
const ZONES: readonly Zone[] = ["A", "B", "C"];
const FUELS: readonly Fuel[] = ["non-ev", "ev", "bio-fuel"];
const AGES: readonly VehicleAge[] = ["new", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "over10"];
const ADDON_CODES: readonly AddonCode[] = [
  "zero_dep",
  "engine_protector",
  "consumable",
  "rti",
  "towing_rsa",
  "ncb_protect",
  "ev_battery_protect",
];

// Misc-D equipment types the IMT rules name (calc-rules §6); the capability holds the list of the class.
const TRACTOR_WITH_TRAILER = "tractor_with_trailer";
const TRACTOR_TYPES: readonly string[] = [TRACTOR_WITH_TRAILER, "tractor_without_trailer"];
const IMT46_TYPES: readonly string[] = ["hearse", "ambulance"];
const IMT47_TYPES: readonly string[] = ["construction_equipment"];

const PERCENT_MAX_THOUSANDTHS = 100_000n;

// ---- decimal helpers (exact; no float) ----

/** A non-negative decimal string with at most `maxDp` decimals, as whole thousandths; null otherwise. */
function decimalThousandths(value: unknown, maxDp: 2 | 3): bigint | null {
  if (typeof value !== "string") return null;
  const pattern = maxDp === 2 ? /^(\d+)(?:\.(\d{1,2}))?$/ : /^(\d+)(?:\.(\d{1,3}))?$/;
  const match = pattern.exec(value);
  if (match === null) return null;
  return BigInt((match[1] ?? "") + (match[2] ?? "").padEnd(3, "0"));
}

/** Thousandths of an option-list value ("20", "100000", "12.5"); null when it is not a decimal. */
function listThousandths(value: string): bigint | null {
  return decimalThousandths(value, 3);
}

function inList(list: readonly string[], thousandths: bigint): boolean {
  return list.some((entry) => listThousandths(entry) === thousandths);
}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function has(obj: Json, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

class Collector {
  readonly errors: FieldError[] = [];

  add(field: string, code: string, message: string): void {
    this.errors.push({ field, code, message });
  }

  required(field: string): void {
    this.add(field, "required", "is required");
  }

  notOffered(field: string, why: string): void {
    this.add(field, "not_offered", `is not offered ${why}`);
  }

  invalid(field: string, message: string): void {
    this.add(field, "invalid", message);
  }

  /** Rejects keys outside `allowed` (no mass assignment). */
  unknownKeys(obj: Json, allowed: readonly string[], prefix: string): void {
    for (const key of Object.keys(obj)) {
      if (!allowed.includes(key)) this.add(`${prefix}${key}`, "unknown_field", "is not a known field");
    }
  }
}

/**
 * Validates a raw request against the capability of its class (pass the capability of `effectiveCapability`
 * to apply the guideline) and the option lists of the card in force. All errors are collected and returned
 * together, keyed by field path; on success the value is a deep-frozen copy of the request.
 */
export function validateRequest(raw: unknown, c: Capability, lists: OptionLists): Result<ValidatedRequest> {
  const e = new Collector();
  if (!isObject(raw)) {
    e.invalid("", "the request is not an object");
    return { ok: false, errors: e.errors };
  }
  e.unknownKeys(raw, TOP_LEVEL_KEYS, "");
  const out: Json = {};

  // vehicle_class: must be the class of the capability.
  const cls = raw["vehicle_class"];
  if (!has(raw, "vehicle_class")) e.required("vehicle_class");
  else if (typeof cls !== "string" || !VEHICLE_CLASSES.includes(cls as VehicleClass)) {
    e.invalid("vehicle_class", "is not a vehicle class");
  } else if (cls !== c.cls) e.invalid("vehicle_class", `does not match the capability of ${c.cls}`);
  else out["vehicle_class"] = cls;

  // policy_variant (rule 2).
  let variant: PolicyVariant | undefined;
  const rawVariant = raw["policy_variant"];
  if (!has(raw, "policy_variant")) e.required("policy_variant");
  else if (typeof rawVariant !== "string" || !VARIANTS.includes(rawVariant as PolicyVariant)) {
    e.invalid("policy_variant", "is not a policy variant");
  } else if (!c.variants.includes(rawVariant as PolicyVariant)) {
    e.add("policy_variant", "unsupported_combination", `${rawVariant} is not offered for ${c.cls}`);
  } else {
    variant = rawVariant as PolicyVariant;
    out["policy_variant"] = variant;
  }

  // insurer_id: optional non-empty string.
  if (has(raw, "insurer_id")) {
    const insurer = raw["insurer_id"];
    if (typeof insurer !== "string" || insurer.trim() === "") e.invalid("insurer_id", "is not a non-empty string");
    else out["insurer_id"] = insurer;
  }

  const rawInputs = raw["inputs"];
  if (!has(raw, "inputs")) e.required("inputs");
  else if (!isObject(rawInputs)) e.invalid("inputs", "is not an object");
  else out["inputs"] = validateInputs(rawInputs, c, lists, variant, e);

  if (e.errors.length > 0) return { ok: false, errors: e.errors };
  return { ok: true, value: deepFreeze(out) as unknown as ValidatedRequest };
}

function validateInputs(
  inp: Json,
  c: Capability,
  lists: OptionLists,
  variant: PolicyVariant | undefined,
  e: Collector,
): Json {
  e.unknownKeys(inp, INPUT_KEYS, "inputs.");
  const out: Json = {};
  const f = c.features;
  // With an invalid variant the variant gates are unknown; fields are then checked only for shape.
  const od = variant === "comprehensive" || variant === "own_damage_only";
  const tp = variant === "comprehensive" || variant === "liability_only";
  const variantKnown = variant !== undefined;
  const p = (name: string) => `inputs.${name}`;

  /** Rejects a field the class or variant does not offer (rule 1, 13). Returns true when it may be read. */
  const gate = (name: string, offered: boolean, why: string): boolean => {
    if (!has(inp, name)) return false;
    if (!offered) {
      e.notOffered(p(name), why);
      return false;
    }
    return true;
  };

  // zone (rule 3).
  if (variantKnown && od) {
    const zone = inp["zone"];
    if (!has(inp, "zone")) e.required(p("zone"));
    else if (typeof zone !== "string" || !ZONES.includes(zone as Zone)) e.invalid(p("zone"), "is not a zone");
    else if (!c.zones.includes(zone as Zone)) {
      e.add(p("zone"), "unsupported_combination", `zone ${zone} is not offered for ${c.cls}`);
    } else out["zone"] = zone;
  } else if (variantKnown) gate("zone", false, "for liability only");

  // fuel (rule 4).
  let fuel: Fuel | undefined;
  if (c.fuels.length > 0) {
    const raw = inp["fuel"];
    if (!has(inp, "fuel")) e.required(p("fuel"));
    else if (typeof raw !== "string" || !FUELS.includes(raw as Fuel)) e.invalid(p("fuel"), "is not a fuel");
    else if (!c.fuels.includes(raw as Fuel)) e.add(p("fuel"), "not_in_list", `${raw} is not offered for ${c.cls}`);
    else {
      fuel = raw as Fuel;
      out["fuel"] = fuel;
    }
  } else gate("fuel", false, `for ${c.cls}`);

  // vehicle_age.
  const age = inp["vehicle_age"];
  let vehicleAge: VehicleAge | undefined;
  if (!has(inp, "vehicle_age")) e.required(p("vehicle_age"));
  else if (!AGES.includes(age as VehicleAge)) e.invalid(p("vehicle_age"), "is not new, 1 to 10 or over10");
  else {
    vehicleAge = age as VehicleAge;
    out["vehicle_age"] = vehicleAge;
  }

  // Band (rule 5): cc for non-EV, kW for EV; integer 1..count; the other must be absent.
  if (c.band !== null) {
    const count = c.band.count;
    const wanted = fuel === undefined ? undefined : fuel === "ev" ? "kw_band" : "cc_band";
    for (const name of ["cc_band", "kw_band"] as const) {
      const value = inp[name];
      if (wanted === undefined) {
        if (has(inp, name) && (!isInteger(value) || value < 1 || value > count)) {
          e.add(p(name), "out_of_range", `must be a whole number from 1 to ${count}`);
        }
        continue;
      }
      if (name !== wanted) {
        gate(name, false, fuel === "ev" ? "for an EV" : "for a non-EV vehicle");
      } else if (!has(inp, name)) e.required(p(name));
      else if (!isInteger(value) || value < 1 || value > count) {
        e.add(p(name), "out_of_range", `must be a whole number from 1 to ${count}`);
      } else out[name] = value;
    }
  } else {
    gate("cc_band", false, `for ${c.cls}`);
    gate("kw_band", false, `for ${c.cls}`);
  }

  // subclass, miscd_type, gvw_kg (rule 6): required exactly when the capability has them.
  if (c.subclass !== null) {
    const value = inp["subclass"];
    if (!has(inp, "subclass")) e.required(p("subclass"));
    else if (typeof value !== "string" || !c.subclass.options.includes(value)) {
      e.add(p("subclass"), "not_in_list", `must be one of ${c.subclass.options.join(", ")}`);
    } else out["subclass"] = value;
  } else gate("subclass", false, `for ${c.cls}`);

  let miscdType: string | undefined;
  if (c.miscdTypes !== null) {
    const value = inp["miscd_type"];
    if (!has(inp, "miscd_type")) e.required(p("miscd_type"));
    else if (typeof value !== "string" || !c.miscdTypes.includes(value)) {
      e.add(p("miscd_type"), "not_in_list", `must be one of ${c.miscdTypes.join(", ")}`);
    } else {
      miscdType = value;
      out["miscd_type"] = value;
    }
  } else gate("miscd_type", false, `for ${c.cls}`);

  if (c.gvw) {
    const value = inp["gvw_kg"];
    if (!has(inp, "gvw_kg")) e.required(p("gvw_kg"));
    else if (!isInteger(value) || value <= 0) e.add(p("gvw_kg"), "out_of_range", "must be a whole number above 0");
    else out["gvw_kg"] = value;
  } else gate("gvw_kg", false, `for ${c.cls}`);

  // insured_value (rule 7): required on OD variants, never priced as zero OD.
  if (variantKnown && od) {
    const value = inp["insured_value"];
    const amount = decimalThousandths(value, 2);
    if (!has(inp, "insured_value")) e.required(p("insured_value"));
    else if (amount === null) e.invalid(p("insured_value"), "must be a decimal string with at most 2 decimals");
    else if (amount <= 0n) e.add(p("insured_value"), "out_of_range", "must be above 0");
    else out["insured_value"] = value;
  } else if (variantKnown) gate("insured_value", false, "for liability only");

  const transferAllowed = lists.ncbTransferEnabled === true && f.ncb && od && vehicleAge === "new";
  if (gate("ncb_transfer", transferAllowed, "without eligible new-vehicle transfer")) {
    bool(inp, "ncb_transfer", out, e);
  }

  // ncb_pct (rule 8; OQ-48).
  if (gate("ncb_pct", f.ncb && (od || !variantKnown), "for this class or variant")) {
    const value = inp["ncb_pct"];
    if (!isInteger(value) || value < 0) e.invalid(p("ncb_pct"), "must be a whole percentage");
    else if (!inList(lists.ncbPercents, BigInt(value) * 1000n)) {
      e.add(p("ncb_pct"), "not_in_list", `must be one of ${lists.ncbPercents.join(", ")}`);
    } else if (vehicleAge === "new" && value !== 0 && out["ncb_transfer"] !== true) {
      e.add(p("ncb_pct"), "out_of_range", "positive NCB on a new vehicle requires an enabled transfer");
    } else out["ncb_pct"] = value;
  }

  // adjustment (rule 9): loading from the list, or a discount in the card's range; OD variants only.
  if (gate("adjustment", f.adjustment && (od || !variantKnown), "for this class or variant")) {
    const adj = inp["adjustment"];
    if (!isObject(adj)) e.invalid(p("adjustment"), "is not an object");
    else {
      e.unknownKeys(adj, ["type", "pct"], "inputs.adjustment.");
      const type = adj["type"];
      const pct = decimalThousandths(adj["pct"], 3);
      if (type !== "loading" && type !== "discount") e.invalid(p("adjustment.type"), "must be loading or discount");
      else if (pct === null) e.invalid(p("adjustment.pct"), "must be a decimal string with at most 3 decimals");
      else if (type === "loading" && !inList(lists.loadingPercents, pct)) {
        e.add(p("adjustment.pct"), "not_in_list", `must be one of ${lists.loadingPercents.join(", ")}`);
      } else if (type === "discount") {
        const min = listThousandths(lists.discountPercentRange.min);
        const max = listThousandths(lists.discountPercentRange.max);
        if (min === null || max === null || pct < min || pct > max) {
          e.add(
            p("adjustment.pct"),
            "out_of_range",
            `must be from ${lists.discountPercentRange.min} to ${lists.discountPercentRange.max}`,
          );
        } else out["adjustment"] = { type, pct: adj["pct"] };
      } else out["adjustment"] = { type, pct: adj["pct"] };
    }
  }

  // voluntary_deductible (rule 10).
  if (gate("voluntary_deductible", f.voluntary_deductible && (od || !variantKnown), "for this class or variant")) {
    const value = inp["voluntary_deductible"];
    if (!isInteger(value) || value < 0) e.invalid(p("voluntary_deductible"), "must be a whole rupee amount");
    else if (!inList(lists.voluntaryDeductibles, BigInt(value) * 1000n)) {
      e.add(p("voluntary_deductible"), "not_in_list", `must be one of ${lists.voluntaryDeductibles.join(", ")}`);
    } else out["voluntary_deductible"] = value;
  }

  // addons (rule 14).
  if (gate("addons", f.zero_dep !== null && (od || !variantKnown), "for this class or variant")) {
    const addons = inp["addons"];
    const offered = f.zero_dep?.addons ?? [];
    if (!isObject(addons)) e.invalid(p("addons"), "is not an object");
    else {
      const cleaned: Json = {};
      for (const [code, value] of Object.entries(addons)) {
        const field = `inputs.addons.${code}`;
        if (!ADDON_CODES.includes(code as AddonCode)) {
          e.add(field, "unknown_field", "is not an add-on");
          continue;
        }
        if (!offered.includes(code)) {
          e.notOffered(field, `for ${c.cls}`);
          continue;
        }
        if (value === undefined) continue;
        if (!isObject(value)) {
          e.invalid(field, "is not an object");
          continue;
        }
        e.unknownKeys(value, ["amount", "pct_of_idv", "pct_of_od"], `${field}.`);
        const sources = (["amount", "pct_of_idv", "pct_of_od"] as const).filter((k) => has(value, k));
        if (sources.length > 1) {
          e.add(field, "conflict", "carries more than one of amount, pct_of_idv, pct_of_od");
          continue;
        }
        const source = sources[0];
        if (source === undefined) {
          cleaned[code] = {};
          continue;
        }
        const parsed = decimalThousandths(value[source], source === "amount" ? 2 : 3);
        if (parsed === null) {
          e.invalid(`${field}.${source}`, `must be a non-negative decimal string with at most ${source === "amount" ? 2 : 3} decimals`);
        } else if (source !== "amount" && parsed > PERCENT_MAX_THOUSANDTHS) {
          e.add(`${field}.${source}`, "out_of_range", "must be from 0 to 100");
        } else if (source === "pct_of_idv" && variantKnown && !od) {
          e.notOffered(`${field}.${source}`, "without an insured value");
        } else cleaned[code] = { [source]: value[source] };
      }
      out["addons"] = cleaned;
    }
  }

  // accessories_value (OD variants, fuels of the feature).
  const accessoriesFuel = fuel === undefined || f.accessories === null || f.accessories.fuels.includes(fuel);
  if (gate("accessories_value", f.accessories !== null && accessoriesFuel && (od || !variantKnown), "for this class, fuel or variant")) {
    money(inp, "accessories_value", out, e);
  }

  // cng_lpg_kit (rule 11).
  const kitFuel = fuel === undefined || (f.cng_kit !== null && f.cng_kit.fuels.includes(fuel));
  if (gate("cng_lpg_kit", f.cng_kit !== null && kitFuel, "for this class or fuel")) {
    const kit = inp["cng_lpg_kit"];
    if (!isObject(kit)) e.invalid(p("cng_lpg_kit"), "is not an object");
    else {
      e.unknownKeys(kit, ["type", "kit_value"], "inputs.cng_lpg_kit.");
      const type = kit["type"];
      if (type !== "none" && type !== "inbuilt" && type !== "external") {
        e.invalid(p("cng_lpg_kit.type"), "must be none, inbuilt or external");
      } else if (type === "external" && (od || !variantKnown)) {
        const value = decimalThousandths(kit["kit_value"], 2);
        if (!has(kit, "kit_value")) e.required(p("cng_lpg_kit.kit_value"));
        else if (value === null) e.invalid(p("cng_lpg_kit.kit_value"), "must be a decimal string with at most 2 decimals");
        else if (value <= 0n) e.add(p("cng_lpg_kit.kit_value"), "out_of_range", "must be above 0");
        else out["cng_lpg_kit"] = { type, kit_value: kit["kit_value"] };
      } else if (has(kit, "kit_value")) {
        // The kit value prices the kit OD only (CC-05 schema): absent for none, inbuilt and liability only.
        e.notOffered(p("cng_lpg_kit.kit_value"), type === "external" ? "for liability only" : `for a ${String(type)} kit`);
      } else out["cng_lpg_kit"] = { type };
    }
  }

  // TP-side fields (rule 12, 13).
  const tpOk = tp || !variantKnown;
  if (gate("cpa_amount", f.cpa && tpOk, "for this class or variant")) money(inp, "cpa_amount", out, e);
  if (gate("pillion_pa", f.pillion_pa && tpOk, "for this class or variant")) bool(inp, "pillion_pa", out, e);
  if (gate("paid_driver", f.paid_driver && tpOk, "for this class or variant")) bool(inp, "paid_driver", out, e);
  if (gate("geo_extension", f.geo_extension && tpOk, "for this class or variant")) bool(inp, "geo_extension", out, e);
  if (gate("imt23", f.imt23 && (od || !variantKnown), "for this class or variant")) bool(inp, "imt23", out, e);

  if (gate("ll_employees", f.ll_employees !== null && tpOk, "for this class or variant")) {
    const value = inp["ll_employees"];
    const max = f.ll_employees?.max ?? 0;
    if (!isInteger(value) || value < 0 || value > max) {
      e.add(p("ll_employees"), "out_of_range", `must be a whole number from 0 to ${max}`);
    } else out["ll_employees"] = value;
  }

  // passenger_cover: shape per class.
  const busCountRequired = f.bus_passenger_load && variant === "comprehensive";
  if (has(inp, "passenger_cover") || busCountRequired) {
    if (!has(inp, "passenger_cover")) e.required(p("passenger_cover.count"));
    else if (gate("passenger_cover", f.passenger_cover !== null && tpOk, "for this class or variant")) {
      passengerCover(inp["passenger_cover"], c, lists, out, e);
    }
  }

  // miscd_imt.
  if (gate("miscd_imt", f.miscd_imt && c.miscdTypes !== null, `for ${c.cls}`)) {
    miscdImt(inp["miscd_imt"], miscdType, od || !variantKnown, tpOk, out, e);
  }

  return out;
}

function money(inp: Json, name: string, out: Json, e: Collector): void {
  const value = inp[name];
  if (decimalThousandths(value, 2) === null) {
    e.invalid(`inputs.${name}`, "must be a non-negative decimal string with at most 2 decimals");
  } else out[name] = value;
}

function bool(inp: Json, name: string, out: Json, e: Collector): void {
  const value = inp[name];
  if (typeof value !== "boolean") e.invalid(`inputs.${name}`, "must be true or false");
  else out[name] = value;
}

function passengerCover(raw: unknown, c: Capability, lists: OptionLists, out: Json, e: Collector): void {
  const field = "inputs.passenger_cover";
  const kind = c.features.passenger_cover?.kind;
  if (!isObject(raw)) {
    e.invalid(field, "is not an object");
    return;
  }
  switch (kind) {
    case "required": {
      e.unknownKeys(raw, ["required"], `${field}.`);
      const value = raw["required"];
      if (!has(raw, "required")) e.required(`${field}.required`);
      else if (typeof value !== "boolean") e.invalid(`${field}.required`, "must be true or false");
      else out["passenger_cover"] = { required: value };
      return;
    }
    case "count_with_pa_sum_insured": {
      e.unknownKeys(raw, ["count", "pa_sum_insured"], `${field}.`);
      const count = raw["count"];
      if (!has(raw, "count")) {
        e.required(`${field}.count`);
        return;
      }
      if (!isInteger(count) || count < 0) {
        e.add(`${field}.count`, "out_of_range", "must be a whole number of 0 or more");
        return;
      }
      const sum = raw["pa_sum_insured"];
      if (count === 0) {
        if (has(raw, "pa_sum_insured")) e.notOffered(`${field}.pa_sum_insured`, "without passengers");
        else out["passenger_cover"] = { count };
        return;
      }
      if (!has(raw, "pa_sum_insured")) e.required(`${field}.pa_sum_insured`);
      else if (!isInteger(sum) || !inList(lists.passengerCoverAmounts, BigInt(sum) * 1000n)) {
        e.add(`${field}.pa_sum_insured`, "not_in_list", `must be one of ${lists.passengerCoverAmounts.join(", ")}`);
      } else out["passenger_cover"] = { count, pa_sum_insured: sum };
      return;
    }
    case "count": {
      e.unknownKeys(raw, ["count"], `${field}.`);
      const count = raw["count"];
      if (!has(raw, "count")) e.required(`${field}.count`);
      else if (!isInteger(count) || count < 1) e.add(`${field}.count`, "out_of_range", "must be a whole number of 1 or more");
      else out["passenger_cover"] = { count };
      return;
    }
    default:
      e.notOffered(field, `for ${c.cls}`);
  }
}

function miscdImt(raw: unknown, type: string | undefined, od: boolean, tp: boolean, out: Json, e: Collector): void {
  const field = "inputs.miscd_imt";
  if (!isObject(raw)) {
    e.invalid(field, "is not an object");
    return;
  }
  e.unknownKeys(raw, ["imt34", "imt44", "imt46", "imt47"], `${field}.`);
  const cleaned: Json = {};
  const isTractor = type !== undefined && TRACTOR_TYPES.includes(type);
  const typeKnown = type !== undefined;

  if (has(raw, "imt34")) {
    const value = raw["imt34"];
    if (!tp) e.notOffered(`${field}.imt34`, "for own damage only");
    else if (typeKnown && !isTractor) e.notOffered(`${field}.imt34`, `for ${type}`);
    else if (value !== "od" && value !== "net" && value !== "tp") e.invalid(`${field}.imt34`, "must be od, net or tp");
    else if (value === "tp" && typeKnown && type !== TRACTOR_WITH_TRAILER) {
      e.notOffered(`${field}.imt34`, "with the tp base without a trailer");
    } else cleaned["imt34"] = value;
  }
  if (has(raw, "imt44")) {
    const value = raw["imt44"];
    if (!tp) e.notOffered(`${field}.imt44`, "for own damage only");
    else if (typeKnown && !isTractor) e.notOffered(`${field}.imt44`, `for ${type}`);
    else if (typeof value !== "boolean") e.invalid(`${field}.imt44`, "must be true or false");
    else if (value && has(raw, "imt34")) e.add(`${field}.imt44`, "conflict", "IMT 34 and IMT 44 are alternatives");
    else cleaned["imt44"] = value;
  }
  if (has(raw, "imt46")) {
    const value = raw["imt46"];
    if (!tp) e.notOffered(`${field}.imt46`, "for own damage only");
    else if (typeKnown && !IMT46_TYPES.includes(type)) e.notOffered(`${field}.imt46`, `for ${type}`);
    else if (!isObject(value)) e.invalid(`${field}.imt46`, "is not an object");
    else {
      e.unknownKeys(value, ["passengers"], `${field}.imt46.`);
      const passengers = value["passengers"];
      if (!isInteger(passengers) || passengers < 1) {
        e.add(`${field}.imt46.passengers`, "out_of_range", "must be a whole number of 1 or more");
      } else cleaned["imt46"] = { passengers };
    }
  }
  if (has(raw, "imt47")) {
    const value = raw["imt47"];
    if (!od) e.notOffered(`${field}.imt47`, "for liability only");
    else if (typeKnown && !IMT47_TYPES.includes(type)) e.notOffered(`${field}.imt47`, `for ${type}`);
    else if (typeof value !== "boolean") e.invalid(`${field}.imt47`, "must be true or false");
    else cleaned["imt47"] = value;
  }
  out["miscd_imt"] = cleaned;
}

