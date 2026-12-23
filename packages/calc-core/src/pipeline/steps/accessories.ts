// CC-09 step 7 `accessories` (specs/15 "## CC-09"; doc 03 §4 step 6). EV allowed.
import { Money } from "../../domain/index.js";
import type { Step } from "../step.js";
import { addPreNcbLine, isOdVariant } from "../util.js";

export const accessories: Step = {
  code: "accessories",
  applies: (c) => {
    const value = c.request.inputs.accessories_value;
    return isOdVariant(c) && c.capability.features.accessories !== null && value !== undefined && !Money.of(value).isZero();
  },
  run(c) {
    const value = Money.of(c.request.inputs.accessories_value ?? "0");
    const rate = c.params.percent("accessories_percent");
    addPreNcbLine(c, { code: "accessories", amount: value.times(rate), base: value, rate });
  },
};
