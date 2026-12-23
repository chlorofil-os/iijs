// CC-09 step 14 `tp_items` (specs/15 "## CC-09"; doc 03 §4 step 13; calc-rules §4, §6): every TP line, in one
// fixed order.
import { Money } from "../../domain/index.js";
import { lookupThirdPartyAmount } from "../../tariff/index.js";
import type { Step } from "../step.js";
import type { Context } from "../context.js";
import { NOT_APPLICABLE, addLine, bandOf, emitHeld, isTpVariant, noteReview, powertrainOf } from "../util.js";

const PER_PASSENGER = "per_passenger";

/**
 * (confirm) CPA: the user's `cpa_amount`, else the parameter `cpa_amount` when the card seeds one (doc 03 §2
 * writes `p.cpa_default_amount`, specs/15 `p.cpa_amount`; the seeded guidelines lock the parameter `cpa_amount`).
 * With neither, no CPA line: CPA is not selected. A zero amount gives no line.
 */
const CPA_PARAMETER = "cpa_amount";

function perPassengerTp(c: Context, subclass: string): { amount: Money; isReviewRequired: boolean } {
  const key = {
    cls: c.capability.cls,
    component: PER_PASSENGER,
    powertrain: powertrainOf(c),
    subclass,
    band: bandOf(c),
    tenureYears: 1,
  };
  const row = lookupThirdPartyAmount(c.card, key);
  noteReview(c, row.isReviewRequired, `per-passenger amount ${key.cls}/${key.powertrain}/${subclass}/${key.band}`);
  return row;
}

function passengerCover(c: Context): void {
  const cover = c.request.inputs.passenger_cover;
  const kind = c.capability.features.passenger_cover?.kind;
  if (cover === undefined || kind === undefined) return;
  switch (kind) {
    case "required": {
      // Two-wheeler-pcv: one flat amount, not multiplied by a count (OQ-12).
      if (cover.required !== true) return;
      const row = perPassengerTp(c, NOT_APPLICABLE);
      addLine(c, { code: "passenger_cover", amount: row.amount, ...(row.isReviewRequired ? { is_review_required: true } : {}) });
      return;
    }
    case "count_with_pa_sum_insured": {
      // Private car: count × the PA amount of the chosen cover.
      const count = cover.count ?? 0;
      if (count <= 0 || cover.pa_sum_insured === undefined) return;
      const perPassenger = c.params.money(`personal_accident_per_passenger.${cover.pa_sum_insured}`);
      addLine(c, { code: "passenger_cover", amount: perPassenger.timesInt(count), base: perPassenger });
      return;
    }
    case "count": {
      // Taxi, passenger three-wheeler, bus: count × the per-passenger TP of the card.
      const count = cover.count ?? 0;
      if (count <= 0) return;
      const row = perPassengerTp(c, c.request.inputs.subclass ?? NOT_APPLICABLE);
      addLine(c, {
        code: "passenger_cover",
        amount: row.amount.timesInt(count),
        base: row.amount,
        ...(row.isReviewRequired ? { is_review_required: true } : {}),
      });
      return;
    }
  }
}

export const tpItems: Step = {
  code: "tp_items",
  applies: (c) => isTpVariant(c),
  run(c) {
    const i = c.request.inputs;
    const f = c.capability.features;
    emitHeld(c, "basic_third_party", c.held.basicTp);
    emitHeld(c, "cng_third_party", c.held.cngTp);
    emitHeld(c, "imt46", c.held.imt46);
    emitHeld(c, "imt34", c.held.imt34);
    emitHeld(c, "imt44", c.held.imt44);

    if (f.cpa) {
      const amount =
        i.cpa_amount !== undefined
          ? Money.of(i.cpa_amount)
          : c.params.has(CPA_PARAMETER)
            ? c.params.money(CPA_PARAMETER)
            : undefined;
      if (amount !== undefined && !amount.isZero()) addLine(c, { code: "cpa", amount });
    }
    if (f.pillion_pa && i.pillion_pa === true) {
      addLine(c, { code: "pillion_personal_accident", amount: c.params.money("pillion_personal_accident") });
    }
    passengerCover(c);
    if (f.ll_employees !== null && (i.ll_employees ?? 0) > 0) {
      const perEmployee = c.params.money("legal_liability_per_employee");
      addLine(c, { code: "legal_liability_employees", amount: perEmployee.timesInt(i.ll_employees ?? 0), base: perEmployee });
    }
    if (f.paid_driver && i.paid_driver === true) {
      addLine(c, { code: "paid_driver", amount: c.params.money("paid_driver") });
    }
    if (f.geo_extension && i.geo_extension === true) {
      // (confirm) Keys as seeded (`geo_extension_comprehensive` / `_liability`); specs/15 writes p.geo_comp / p.geo_lo.
      const key = c.request.policy_variant === "comprehensive" ? "geo_extension_comprehensive" : "geo_extension_liability";
      addLine(c, { code: "geo_extension", amount: c.params.money(key) });
    }
  },
};
