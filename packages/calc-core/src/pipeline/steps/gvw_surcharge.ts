// CC-09 step 8 `gvw_surcharge` (specs/15 "## CC-09"; doc 03 §4 step 7): each 100 kg or part above the threshold.
import type { Step } from "../step.js";
import { addPreNcbLine, isOdVariant, need } from "../util.js";

const STEP_KG = 100;

export const gvwSurcharge: Step = {
  code: "gvw_surcharge",
  applies: (c) => isOdVariant(c) && c.capability.features.gvw_surcharge,
  run(c) {
    const gvw = need(c.request.inputs.gvw_kg, "gvw_kg");
    const above = c.params.int("gross_vehicle_weight_surcharge_above_kg");
    if (gvw <= above) return;
    const units = Math.ceil((gvw - above) / STEP_KG);
    const per100 = c.params.money("gross_vehicle_weight_surcharge_per_100kg");
    addPreNcbLine(c, { code: "gvw_surcharge", amount: per100.timesInt(units), base: per100 });
  },
};
