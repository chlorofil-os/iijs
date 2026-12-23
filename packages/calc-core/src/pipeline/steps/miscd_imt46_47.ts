// CC-09 step 5 `miscd_imt46_47` (specs/15 "## CC-09"; doc 03 §4 step 4; calc-rules §6).
import type { Step } from "../step.js";
import { addPreNcbLine, insuredValueOf, isOdVariant, isTpVariant } from "../util.js";

export const miscdImt4647: Step = {
  code: "miscd_imt46_47",
  applies: (c) => c.capability.features.miscd_imt && c.request.inputs.miscd_imt !== undefined,
  run(c) {
    const i = c.request.inputs;
    const imt = i.miscd_imt;
    // IMT 46: per-passenger TP for a hearse or an ambulance, held for tp_items.
    if (isTpVariant(c) && imt?.imt46 !== undefined) {
      const key = i.miscd_type === "hearse" ? "imt46_hearse" : i.miscd_type === "ambulance" ? "imt46_ambulance" : undefined;
      if (key !== undefined) {
        const perPassenger = c.params.money(key);
        c.held.imt46 = { amount: perPassenger.timesInt(imt.imt46.passengers), base: perPassenger };
      }
    }
    // IMT 47: construction equipment, a percentage of the insured value on OD, before NCB.
    if (isOdVariant(c) && imt?.imt47 === true && i.miscd_type === "construction_equipment") {
      const insured = insuredValueOf(c);
      const rate = c.params.percent("imt47_percent");
      addPreNcbLine(c, { code: "imt47", amount: insured.times(rate), base: insured, rate });
    }
  },
};
