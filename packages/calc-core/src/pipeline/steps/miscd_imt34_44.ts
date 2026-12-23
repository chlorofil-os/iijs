// CC-09 step 13 `miscd_imt34_44` (specs/15 "## CC-09"; doc 03 §4 step 12; calc-rules §6). The result is a TP
// amount held for tp_items. (confirm) The 25% and its bases are unverified (reference/tariff-verification.md).
import type { Step } from "../step.js";
import { MISCD_TP_PARTS, isTpVariant } from "../util.js";

export const miscdImt3444: Step = {
  code: "miscd_imt34_44",
  applies: (c) => {
    const imt = c.request.inputs.miscd_imt;
    const type = c.request.inputs.miscd_type;
    return (
      isTpVariant(c) &&
      c.capability.features.miscd_imt &&
      type !== undefined &&
      type in MISCD_TP_PARTS &&
      (imt?.imt34 !== undefined || imt?.imt44 === true)
    );
  },
  run(c) {
    const imt = c.request.inputs.miscd_imt;
    const a = c.acc;
    if (imt?.imt34 !== undefined) {
      const rate = c.params.percent("imt34_percent");
      // od: OD after NCB, before the commercial discount; net: total OD + basic TP; tp (with trailer only):
      // tractor TP + total OD.
      const base =
        imt.imt34 === "od" ? a.odAfterNcb : imt.imt34 === "net" ? a.totalOd.plus(a.basicTp) : a.tractorTp.plus(a.totalOd);
      c.held.imt34 = { amount: base.times(rate), base, rate };
    } else if (imt?.imt44 === true) {
      const rate = c.params.percent("imt44_percent");
      const base = a.totalOd.plus(a.basicTp);
      c.held.imt44 = { amount: base.times(rate), base, rate };
    }
  },
};
