// CC-12 helpers: "helper output equals the same quote with the value typed by hand" (specs/15 "## CC-12" Tests;
// behaviour 3: the helper only fills `insured_value`, the request carries the final number). Priced on the seed
// card of vector G2 through the public index; the pure helper cases are in src/helpers/helpers.test.ts.
import { describe, expect, it } from "vitest";
import { Money, Percent, buildParamBag, calculate, priceAddon, serialise, suggestIdv } from "../src/index.js";
import type { Parameter, QuoteRequest, RateCard } from "../src/index.js";
import { bundleOn } from "./fixtures/tariff.js";
import { linesOf, loadVectors, totalsRecord } from "./fixtures/vector.js";

const g2 = (() => {
  const found = loadVectors().find((v) => v.id === "G2");
  if (found === undefined) throw new Error("test setup: no vector G2");
  return found;
})();
const seed = bundleOn(g2.as_of);
const options = { asOf: g2.as_of, rounding: g2.rounding };

// (confirm) The seed holds no depreciation schedule (behaviour 1), so the test adds one row of the proposed key
// to the G2 card; the 30% is test data.
const depreciation: Parameter = {
  vehicleClass: "*",
  parameterKey: `idv_depreciation_percent.${String(g2.request.inputs.vehicle_age)}`,
  value: "30",
  unit: "percent",
};
const card: RateCard = { ...seed.rateCard, parameters: [...seed.rateCard.parameters, depreciation] };
const bundle = { ...seed, rateCard: card };

function withInputs(change: Partial<QuoteRequest["inputs"]>): QuoteRequest {
  return { ...g2.request, inputs: { ...g2.request.inputs, ...change } };
}

function quote(request: QuoteRequest) {
  const result = serialise(calculate(request, bundle, options));
  return { lines: linesOf(result), totals: totalsRecord(result.totals) };
}

describe("CC-12 helper output equals the same quote with the value typed by hand", () => {
  it("the seed card holds no schedule: the helper is not configured and the form keeps manual entry", () => {
    expect(suggestIdv(Money.of("500000"), g2.request.inputs.vehicle_age, seed.rateCard, g2.request.vehicle_class)).toEqual({
      ok: false,
      reason: "helper_not_configured",
    });
  });

  it("suggestIdv: the suggested IDV in insured_value prices as the same IDV typed by hand", () => {
    const suggested = suggestIdv(Money.of("500000"), g2.request.inputs.vehicle_age, card, g2.request.vehicle_class);
    expect(suggested.ok).toBe(true);
    if (!suggested.ok) return;
    // 500000 × (100 − 30) / 100
    expect(suggested.idv.toString()).toBe("350000.00");

    const byHelper = quote(withInputs({ insured_value: suggested.idv.toString() }));
    const byHand = quote(withInputs({ insured_value: "350000" }));
    expect(byHelper).toEqual(byHand);
    // The value changes the quote: the helper is not a no-op on the IDV basis.
    expect(byHelper.totals).not.toEqual(quote(g2.request).totals);
  });

  it("priceAddon: an add-on priced as a percentage prices as its amount typed by hand", () => {
    const insuredValue = Money.of("500000");
    const price = priceAddon("zero_dep", { pctOfIdv: Percent.of("1.5") }, {
      insuredValue,
      basicOd: Money.of("0"),
      params: buildParamBag(card, g2.request.vehicle_class),
    });
    // 500000 × 1.5 / 100
    expect(price?.amount.toString()).toBe("7500.00");

    const byPercent = quote(withInputs({ addons: { zero_dep: { pct_of_idv: "1.5" } } }));
    const byHand = quote(withInputs({ addons: { zero_dep: { amount: "7500" } } }));
    expect(byPercent).toEqual(byHand);
  });
});
