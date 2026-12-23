// CC-09 step 1 `od_rate` (specs/15 "## CC-09"; doc 03 §4 step 1).
import { resolveOwnDamageRate } from "../../guideline/index.js";
import { lookupOwnDamageRate, resolveAgeSlab } from "../../tariff/index.js";
import type { Step } from "../step.js";
import { addPreNcbLine, bandOf, insuredValueOf, isOdVariant, need, noteReview, odSubclassOf, powertrainOf } from "../util.js";

export const odRate: Step = {
  code: "od_rate",
  applies: (c) => isOdVariant(c),
  run(c) {
    const i = c.request.inputs;
    const cls = c.capability.cls;
    const cell = {
      cls,
      zone: need(i.zone, "zone"),
      powertrain: powertrainOf(c),
      subclass: odSubclassOf(c),
      ageSlab: resolveAgeSlab(c.card, cls, i.vehicle_age),
      band: bandOf(c),
    };
    const base = lookupOwnDamageRate(c.card, cell);
    const { rate, source } = resolveOwnDamageRate(base.rate, cell, c.guideline, c.override);
    if (source === "insurer_override") c.usedOverride = true;
    noteReview(
      c,
      base.isReviewRequired,
      `own-damage rate ${cls}/${cell.zone}/${cell.powertrain}/${cell.subclass}/${cell.ageSlab}/${cell.band}`,
    );
    const insured = insuredValueOf(c);
    const line = addPreNcbLine(c, {
      code: "basic_od",
      amount: insured.times(rate),
      base: insured,
      rate,
      ...(base.isReviewRequired ? { is_review_required: true } : {}),
    });
    c.acc.basicOd = line.amount;
  },
};
