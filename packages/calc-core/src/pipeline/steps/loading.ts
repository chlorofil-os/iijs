// CC-09 step 16 `loading` (specs/15 "## CC-09"; doc 03 §4 step 15): on total OD including add-ons; section OTHER.
import type { Step } from "../step.js";
import { addLine, isOdVariant, percentOf } from "../util.js";

export const loading: Step = {
  code: "loading",
  applies: (c) => {
    const adj = c.request.inputs.adjustment;
    return isOdVariant(c) && c.capability.features.adjustment && adj?.type === "loading" && !/^0+(\.0+)?$/.test(adj.pct);
  },
  run(c) {
    const rate = percentOf(c.request.inputs.adjustment?.pct ?? "0");
    const base = c.acc.totalOd;
    const line = addLine(c, { code: "loading", amount: base.times(rate), base, rate });
    c.acc.loading = line.amount;
    c.acc.net = c.acc.net.plus(line.amount);
  },
};
