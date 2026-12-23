// CC-09 step 3 `voluntary_deductible` (specs/15 "## CC-09"; doc 03 §4 step 3; calc-rules §5).
import type { Step } from "../step.js";
import { addPreNcbLine, isOdVariant, plainDecimal } from "../util.js";

export const voluntaryDeductible: Step = {
  code: "voluntary_deductible",
  applies: (c) =>
    isOdVariant(c) && c.capability.features.voluntary_deductible && (c.request.inputs.voluntary_deductible ?? 0) > 0,
  run(c) {
    const deductible = c.request.inputs.voluntary_deductible ?? 0;
    const percent = c.params.percent(`voluntary_deductible_percent.${deductible}`);
    const cap = c.params.money(`voluntary_deductible_cap.${plainDecimal(percent.toString())}`);
    const computed = c.acc.basicOd.times(percent);
    const discount = computed.cmp(cap) > 0 ? cap : computed;
    addPreNcbLine(c, { code: "voluntary_deductible", amount: discount.negate(), base: c.acc.basicOd, rate: percent });
  },
};
