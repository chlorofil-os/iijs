// CC-09 step 2 `tp_rate` (specs/15 "## CC-09"; doc 03 §4 step 2; calc-rules §4). The basic TP is held here and
// emitted by `tp_items`.
import { Money } from "../../domain/index.js";
import { lookupThirdPartyAmount, resolveBand } from "../../tariff/index.js";
import type { Step } from "../step.js";
import { MISCD_TP_PARTS, NOT_APPLICABLE, TRACTOR_PART, bandOf, isTpVariant, need, noteReview, powertrainOf } from "../util.js";

const BASIC = "basic";

export const tpRate: Step = {
  code: "tp_rate",
  applies: (c) => isTpVariant(c),
  run(c) {
    const i = c.request.inputs;
    const cls = c.capability.cls;
    // New vehicle: the capability's bundled TP tenure (5 two-wheeler, 3 private-car, 1 otherwise); never zero.
    const tenureYears = i.vehicle_age === "new" ? c.capability.newTpTenureYears : 1;

    let amount = Money.of("0");
    let flagged = false;
    if (c.capability.miscdTypes !== null) {
      // Misc-D: by equipment type; tractor with trailer = tractor + trailer amounts. No fuel split.
      const type = need(i.miscd_type, "miscd_type");
      for (const part of MISCD_TP_PARTS[type] ?? [type]) {
        const row = lookupThirdPartyAmount(c.card, {
          cls,
          component: BASIC,
          powertrain: NOT_APPLICABLE,
          subclass: part,
          band: NOT_APPLICABLE,
          tenureYears,
        });
        noteReview(c, row.isReviewRequired, `third-party amount ${cls}/${part}`);
        flagged ||= row.isReviewRequired;
        amount = amount.plus(row.amount);
        if (part === TRACTOR_PART) c.acc.tractorTp = row.amount;
      }
    } else {
      const band = c.capability.gvw
        ? resolveBand(c.card, cls, "gross_vehicle_weight", String(need(i.gvw_kg, "gvw_kg")))
        : bandOf(c);
      const key = {
        cls,
        component: BASIC,
        powertrain: powertrainOf(c),
        subclass: i.subclass ?? NOT_APPLICABLE,
        band,
        tenureYears,
      };
      const row = lookupThirdPartyAmount(c.card, key);
      noteReview(c, row.isReviewRequired, `third-party amount ${cls}/${key.powertrain}/${key.subclass}/${band}/${tenureYears}y`);
      flagged = row.isReviewRequired;
      amount = row.amount;
    }
    c.acc.basicTp = amount;
    c.held.basicTp = { amount, ...(flagged ? { isReviewRequired: true } : {}) };
  },
};
