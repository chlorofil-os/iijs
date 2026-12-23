// CC-13 property-test generators (specs/15 "## CC-13" behaviour 3, 5; doc 10 §4).
// Seeded: a fixed seed in CI, a random seed elsewhere, always printed, and `CALC_CORE_SEED=<n>` replays a run.
// The generators produce only capability-valid requests: every field comes from the class capability and the
// option lists of the card in force, so a failure is an engine finding, not a generator error.
import { ROUNDING_POLICIES, allCapabilities, optionsFor } from "../src/index.js";
import type {
  Capability,
  Fuel,
  IsoDate,
  OptionLists,
  PolicyVariant,
  QuoteInputs,
  QuoteRequest,
  RoundingPolicyCode,
  VehicleAge,
} from "../src/index.js";
import { bundleOn } from "./fixtures/tariff.js";

/** (confirm) The specs fix no value; any constant serves as the CI seed. */
export const CI_SEED = 20261222;

export interface Random {
  /** Uniform in [0, 1). */
  next(): number;
  /** Whole number in [min, max]. */
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(p: number): boolean;
}

/** mulberry32: small, fast and the same sequence on every platform for a seed. */
export function createRandom(seed: number): Random {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  return {
    next,
    int,
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new Error("generators: pick from an empty list");
      return items[int(0, items.length - 1)] as T;
    },
    chance: (p: number) => next() < p,
  };
}

/** The seed of this run: `CALC_CORE_SEED`, else the fixed CI seed under `CI`, else a random one. Printed. */
export function testSeed(): number {
  const env: Readonly<Record<string, string | undefined>> = typeof process === "undefined" ? {} : process.env;
  const given = env["CALC_CORE_SEED"];
  const seed =
    given !== undefined && given !== ""
      ? Number.parseInt(given, 10) >>> 0
      : env["CI"] !== undefined && env["CI"] !== "" && env["CI"] !== "false"
        ? CI_SEED
        : Math.floor(Math.random() * 4294967296) >>> 0;
  console.info(`calc-core property seed ${seed} (replay with CALC_CORE_SEED=${seed})`);
  return seed;
}

/** As-of dates across the three cards and both guidelines, edges included. */
export const AS_OF_DATES: readonly IsoDate[] = Object.freeze([
  "2022-06-01",
  "2023-06-01",
  "2024-01-04",
  "2024-01-05",
  "2025-09-21",
  "2025-09-22",
  "2026-12-14",
  "2026-12-15",
  "2026-12-22",
]);

export const AGES: readonly VehicleAge[] = Object.freeze(["new", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, "over10"]);
export const USED_AGES: readonly VehicleAge[] = Object.freeze(AGES.filter((a) => a !== "new"));

export interface GeneratedCase {
  request: QuoteRequest;
  asOf: IsoDate;
  rounding: RoundingPolicyCode;
}

export interface CaseOptions {
  /** Classes to draw from (default: all nine). Classes that offer none of `variants` are skipped. */
  classes?: readonly Capability[];
  variants?: readonly PolicyVariant[];
  rounding?: RoundingPolicyCode;
  /** Force a used vehicle (NCB only applies then without a transfer). */
  used?: boolean;
}

const MISCD_TRACTORS: readonly string[] = ["tractor_with_trailer", "tractor_without_trailer"];
const MISCD_IMT46: readonly string[] = ["hearse", "ambulance"];
const MISCD_IMT47 = "construction_equipment";

/** A decimal string of a whole number with up to `dp` decimals, e.g. "12.5". */
function decimal(rng: Random, min: number, max: number, dp: 0 | 1 | 2): string {
  const whole = rng.int(min, max);
  if (dp === 0 || whole === max) return String(whole);
  return `${whole}.${String(rng.int(0, 10 ** dp - 1)).padStart(dp, "0")}`;
}

/** One request for `c`, valid against its capability and `lists` for `variant`. */
export function generateRequest(
  rng: Random,
  c: Capability,
  lists: OptionLists,
  variant: PolicyVariant,
  used = false,
): QuoteRequest {
  const f = c.features;
  const od = variant !== "liability_only";
  const tp = variant !== "own_damage_only";
  const inputs: Record<string, unknown> = {};

  if (od) inputs["zone"] = rng.pick(c.zones);
  let fuel: Fuel | undefined;
  if (c.fuels.length > 0) {
    fuel = rng.pick(c.fuels);
    inputs["fuel"] = fuel;
  }
  const age = rng.pick(used ? USED_AGES : AGES);
  inputs["vehicle_age"] = age;
  if (c.band !== null) inputs[fuel === "ev" ? "kw_band" : "cc_band"] = rng.int(1, c.band.count);
  if (c.subclass !== null) inputs["subclass"] = rng.pick(c.subclass.options);
  let type: string | undefined;
  if (c.miscdTypes !== null) {
    type = rng.pick(c.miscdTypes);
    inputs["miscd_type"] = type;
  }
  if (c.gvw) inputs["gvw_kg"] = rng.int(1000, 45000);

  if (od) {
    inputs["insured_value"] = String(rng.int(20, 4000) * 500);
    if (f.ncb && age !== "new" && rng.chance(0.7)) inputs["ncb_pct"] = Number(rng.pick(lists.ncbPercents));
    if (f.adjustment && rng.chance(0.4)) {
      inputs["adjustment"] = rng.chance(0.5)
        ? { type: "loading", pct: rng.pick(lists.loadingPercents) }
        : { type: "discount", pct: decimal(rng, 0, 60, 1) };
    }
    if (f.voluntary_deductible && rng.chance(0.5)) {
      inputs["voluntary_deductible"] = Number(rng.pick(lists.voluntaryDeductibles));
    }
    if (f.zero_dep !== null && rng.chance(0.4)) {
      const addons: Record<string, unknown> = {};
      for (const code of f.zero_dep.addons) {
        if (!rng.chance(0.3)) continue;
        const source = rng.int(0, 2);
        addons[code] =
          source === 0
            ? { amount: decimal(rng, 0, 5000, 2) }
            : source === 1
              ? { pct_of_idv: decimal(rng, 0, 3, 1) }
              : { pct_of_od: decimal(rng, 0, 30, 1) };
      }
      inputs["addons"] = addons;
    }
    if (f.accessories !== null && (fuel === undefined || f.accessories.fuels.includes(fuel)) && rng.chance(0.4)) {
      inputs["accessories_value"] = String(rng.int(0, 60000));
    }
    if (f.imt23 && rng.chance(0.5)) inputs["imt23"] = rng.chance(0.5);
  }

  if (f.cng_kit !== null && fuel !== undefined && f.cng_kit.fuels.includes(fuel) && rng.chance(0.4)) {
    const kit = rng.pick(["none", "inbuilt", "external"] as const);
    inputs["cng_lpg_kit"] =
      kit === "external" && od ? { type: kit, kit_value: String(rng.int(5000, 80000)) } : { type: kit };
  }

  if (tp) {
    if (f.cpa && rng.chance(0.3)) inputs["cpa_amount"] = decimal(rng, 0, 1500, 2);
    if (f.pillion_pa && rng.chance(0.5)) inputs["pillion_pa"] = rng.chance(0.5);
    if (f.paid_driver && rng.chance(0.5)) inputs["paid_driver"] = rng.chance(0.5);
    if (f.geo_extension && rng.chance(0.3)) inputs["geo_extension"] = rng.chance(0.5);
    if (f.ll_employees !== null && rng.chance(0.5)) inputs["ll_employees"] = rng.int(0, f.ll_employees.max);
  }

  // Passenger cover: a TP field, required on a comprehensive bus (its OD seating load reads the count).
  const kind = f.passenger_cover?.kind;
  const busCount = f.bus_passenger_load && variant === "comprehensive";
  if (tp && kind !== undefined && (busCount || rng.chance(0.5))) {
    if (kind === "required") inputs["passenger_cover"] = { required: rng.chance(0.5) };
    else if (kind === "count") inputs["passenger_cover"] = { count: rng.int(1, 80) };
    else {
      const count = rng.int(0, 5);
      inputs["passenger_cover"] =
        count === 0 ? { count } : { count, pa_sum_insured: Number(rng.pick(lists.passengerCoverAmounts)) };
    }
  }

  if (f.miscd_imt && type !== undefined && rng.chance(0.6)) {
    const imt: Record<string, unknown> = {};
    if (tp && MISCD_TRACTORS.includes(type) && rng.chance(0.6)) {
      if (rng.chance(0.5)) imt["imt34"] = rng.pick(type === "tractor_with_trailer" ? ["od", "net", "tp"] : ["od", "net"]);
      else imt["imt44"] = rng.chance(0.5);
    }
    if (tp && MISCD_IMT46.includes(type) && rng.chance(0.6)) imt["imt46"] = { passengers: rng.int(1, 12) };
    if (od && type === MISCD_IMT47 && rng.chance(0.6)) imt["imt47"] = rng.chance(0.5);
    inputs["miscd_imt"] = imt;
  }

  // The fields are built by name above from the capability; the record is the QuoteInputs they make up.
  return { vehicle_class: c.cls, policy_variant: variant, inputs: inputs as unknown as QuoteInputs };
}

/** One request with its as-of date and rounding policy. */
export function generateCase(rng: Random, options: CaseOptions = {}): GeneratedCase {
  const wanted = options.variants;
  const classes = (options.classes ?? allCapabilities()).filter(
    (c) => wanted === undefined || c.variants.some((v) => wanted.includes(v)),
  );
  const c = rng.pick(classes);
  const variant = rng.pick(c.variants.filter((v) => wanted === undefined || wanted.includes(v)));
  const asOf = rng.pick(AS_OF_DATES);
  const lists = optionsFor(bundleOn(asOf), c.cls);
  return {
    request: generateRequest(rng, c, lists, variant, options.used ?? false),
    asOf,
    rounding: options.rounding ?? rng.pick(ROUNDING_POLICIES),
  };
}

/** A deep copy that can be changed without touching the original. */
export function cloneRequest(request: QuoteRequest): QuoteRequest {
  return JSON.parse(JSON.stringify(request)) as QuoteRequest;
}
