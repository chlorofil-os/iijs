// CC-09 pipeline: STEP_ORDER, buildPipeline and runPipeline (specs/15 "## CC-09" behaviour 1, 2).
import type { Capability } from "../capability/index.js";
import type { Context } from "./context.js";
import type { Step, StepCode } from "./step.js";
import { accessories } from "./steps/accessories.js";
import { addons } from "./steps/addons.js";
import { busPassengerLoad } from "./steps/bus_passenger_load.js";
import { cngKit } from "./steps/cng_kit.js";
import { commercialDiscount } from "./steps/commercial_discount.js";
import { final } from "./steps/final.js";
import { gst } from "./steps/gst.js";
import { gvwSurcharge } from "./steps/gvw_surcharge.js";
import { imt23 } from "./steps/imt23.js";
import { loading } from "./steps/loading.js";
import { miscdImt3444 } from "./steps/miscd_imt34_44.js";
import { miscdImt4647 } from "./steps/miscd_imt46_47.js";
import { ncb } from "./steps/ncb.js";
import { netBeforeLoading } from "./steps/net_before_loading.js";
import { odRate } from "./steps/od_rate.js";
import { tpItems } from "./steps/tp_items.js";
import { tpRate } from "./steps/tp_rate.js";
import { voluntaryDeductible } from "./steps/voluntary_deductible.js";

/** The step modules by code; the mapped type makes a missing module a compile error. */
const STEPS: { readonly [K in StepCode]: Step & { code: K } } = {
  od_rate: odRate as Step & { code: "od_rate" },
  tp_rate: tpRate as Step & { code: "tp_rate" },
  voluntary_deductible: voluntaryDeductible as Step & { code: "voluntary_deductible" },
  bus_passenger_load: busPassengerLoad as Step & { code: "bus_passenger_load" },
  miscd_imt46_47: miscdImt4647 as Step & { code: "miscd_imt46_47" },
  cng_kit: cngKit as Step & { code: "cng_kit" },
  accessories: accessories as Step & { code: "accessories" },
  gvw_surcharge: gvwSurcharge as Step & { code: "gvw_surcharge" },
  imt23: imt23 as Step & { code: "imt23" },
  ncb: ncb as Step & { code: "ncb" },
  commercial_discount: commercialDiscount as Step & { code: "commercial_discount" },
  addons: addons as Step & { code: "addons" },
  miscd_imt34_44: miscdImt3444 as Step & { code: "miscd_imt34_44" },
  tp_items: tpItems as Step & { code: "tp_items" },
  net_before_loading: netBeforeLoading as Step & { code: "net_before_loading" },
  loading: loading as Step & { code: "loading" },
  gst: gst as Step & { code: "gst" },
  final: final as Step & { code: "final" },
};

/** The calculation order (specs/15 CC-09 step table). Step codes, not numbers, are the stable names. */
export const STEP_ORDER: readonly StepCode[] = Object.freeze([
  "od_rate",
  "tp_rate",
  "voluntary_deductible",
  "bus_passenger_load",
  "miscd_imt46_47",
  "cng_kit",
  "accessories",
  "gvw_surcharge",
  "imt23",
  "ncb",
  "commercial_discount",
  "addons",
  "miscd_imt34_44",
  "tp_items",
  "net_before_loading",
  "loading",
  "gst",
  "final",
] satisfies StepCode[]);

/** Steps a step reads the results of; the pipeline must hold them before it. */
const PREREQUISITES: Partial<Record<StepCode, readonly StepCode[]>> = {
  voluntary_deductible: ["od_rate"],
  bus_passenger_load: ["od_rate"],
  miscd_imt46_47: ["od_rate", "tp_items"],
  cng_kit: ["od_rate", "tp_items"],
  accessories: ["od_rate"],
  gvw_surcharge: ["od_rate"],
  imt23: ["od_rate"],
  ncb: ["od_rate"],
  commercial_discount: ["od_rate"],
  addons: ["od_rate"],
  miscd_imt34_44: ["tp_rate", "tp_items"],
  tp_items: ["tp_rate"],
  loading: ["net_before_loading"],
  final: ["gst"],
};

/** Steps every pipeline has: there is always GST and a final total. */
const ALWAYS: readonly StepCode[] = ["net_before_loading", "gst", "final"];

const built = new WeakMap<Capability, readonly Step[]>();

/**
 * The capability's steps mapped onto STEP_ORDER: the result runs in STEP_ORDER whatever order the capability
 * lists them in. An unknown code, a repeated code, a step missing its prerequisite (for example `ncb` without
 * `od_rate`) or a missing `net_before_loading` / `gst` / `final` is a start-up error (Error). The result is frozen
 * and cached per capability object.
 * (confirm) The LLD does not say whether a repeated code is an error; running a step twice would charge twice.
 */
export function buildPipeline(c: Capability): readonly Step[] {
  const cached = built.get(c);
  if (cached !== undefined) return cached;
  const fail = (message: string): never => {
    throw new Error(`buildPipeline(${c.cls}): ${message}`);
  };
  const seen = new Set<StepCode>();
  for (const code of c.steps) {
    if (!STEP_ORDER.includes(code)) fail(`unknown step ${JSON.stringify(code)}`);
    if (seen.has(code)) fail(`step ${code} is repeated`);
    seen.add(code);
  }
  for (const code of ALWAYS) if (!c.steps.includes(code)) fail(`step ${code} is missing`);
  for (const code of c.steps) {
    for (const required of PREREQUISITES[code] ?? []) {
      if (!c.steps.includes(required)) fail(`step ${code} needs ${required}`);
    }
  }
  const steps = Object.freeze(STEP_ORDER.filter((code) => seen.has(code)).map((code) => STEPS[code]));
  built.set(c, steps);
  return steps;
}

/** Calls `applies` then `run` for each step in order. */
export function runPipeline(steps: readonly Step[], context: Context): void {
  for (const step of steps) {
    if (step.applies(context)) step.run(context);
  }
}
