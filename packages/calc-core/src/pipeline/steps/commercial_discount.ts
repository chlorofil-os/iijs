// CC-09 step 11 `commercial_discount` (specs/15 "## CC-09"; doc 03 §4 step 10). Compounds with NCB.
import type { Step } from "../step.js";
import { addLine, isOdVariant, percentOf } from "../util.js";

export const commercialDiscount: Step = {
  code: "commercial_discount",
  applies: (c) => {
    const adj = c.request.inputs.adjustment;
    return isOdVariant(c) && c.capability.features.adjustment && adj?.type === "discount" && !/^0+(\.0+)?$/.test(adj.pct);
  },
  run(c) {
    const rate = percentOf(c.request.inputs.adjustment?.pct ?? "0");
    const base = c.acc.odAfterNcb;
    const line = addLine(c, { code: "commercial_discount", amount: base.times(rate).negate(), base, rate });
    c.acc.commercialDiscount = line.amount.negate();
  },
};
