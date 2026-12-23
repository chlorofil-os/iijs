// CC-09 step 15 `net_before_loading` (specs/15 "## CC-09"; doc 03 §4 step 14). No line.
import type { Step } from "../step.js";

export const netBeforeLoading: Step = {
  code: "net_before_loading",
  applies: () => true,
  run(c) {
    c.acc.net = c.acc.totalOd.plus(c.acc.totalTp);
  },
};
