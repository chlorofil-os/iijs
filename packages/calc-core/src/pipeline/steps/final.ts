// CC-09 step 18 `final` (specs/15 "## CC-09"; doc 03 §4 step 17, §6): the optional round-off line and the totals.
import { buildTotals } from "../../result/index.js";
import type { Step } from "../step.js";

export const final: Step = {
  code: "final",
  applies: () => true,
  run(c) {
    if (c.tax === undefined) throw new Error("pipeline: final ran before gst");
    const { lines, totals } = buildTotals(c.lines, c.tax, {
      policy: c.policy,
      guideline: c.guideline,
      cls: c.capability.cls,
    });
    c.lines = lines;
    c.totals = totals;
  },
};
