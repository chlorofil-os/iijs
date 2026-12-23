// CC-09 step 9 `imt23` (specs/15 "## CC-09"; doc 03 §4 step 8, §9; OQ-08).
import { Money } from "../../domain/index.js";
import type { Step } from "../step.js";
import { addPreNcbLine, isOdVariant } from "../util.js";

/** Lines the wider IMT 23 base adds to basic OD (calc-rules §6). */
const WIDE_BASE_CODES: readonly string[] = ["basic_od", "accessories", "cng_own_damage", "gvw_surcharge", "imt47"];
/**
 * (confirm) `p.imt23_base` is a parameter like any other, and parameters are numbers (CC-03), so its value is a
 * count: 0 (or absent) = basic OD only, 1 = basic OD plus accessories, kit OD, GVW surcharge and IMT 47.
 */
const WIDE_BASE = 1;

export const imt23: Step = {
  code: "imt23",
  applies: (c) => isOdVariant(c) && c.capability.features.imt23 && c.request.inputs.imt23 === true,
  run(c) {
    const wide = c.params.has("imt23_base") && c.params.int("imt23_base") === WIDE_BASE;
    const base = wide
      ? c.lines.filter((l) => WIDE_BASE_CODES.includes(l.code)).reduce((sum, l) => sum.plus(l.amount), Money.of("0"))
      : c.acc.basicOd;
    const rate = c.params.percent("imt23_percent");
    addPreNcbLine(c, { code: "imt23", amount: base.times(rate), base, rate });
  },
};
