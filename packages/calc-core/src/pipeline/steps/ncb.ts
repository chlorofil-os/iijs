// CC-09 step 10 `ncb` (specs/15 "## CC-09"; doc 03 §4 step 9). The base is every OD line so far, net of the
// voluntary deductible.
import type { Step } from "../step.js";
import { addLine, isOdVariant, percentOf } from "../util.js";

export const ncb: Step = {
  code: "ncb",
  applies: (c) =>
    isOdVariant(c) && c.capability.features.ncb &&
    (c.request.inputs.vehicle_age !== "new" || c.request.inputs.ncb_transfer === true) &&
    (c.request.inputs.ncb_pct ?? 0) > 0,
  run(c) {
    const rate = percentOf(c.request.inputs.ncb_pct ?? 0);
    const base = c.acc.odBeforeNcb;
    const line = addLine(c, { code: "ncb", amount: base.times(rate).negate(), base, rate });
    c.acc.odAfterNcb = base.plus(line.amount);
  },
};
