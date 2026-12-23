// CC-02 rounding: the three rounding policies as strategies (specs/15 "## CC-02"; doc 03 §6; ADR-08).
// Every line, tax amount and total passes through one of them; no unit rounds on its own.
import { Money } from "../domain/index.js";
import type { RoundingPolicyCode } from "../domain/index.js";

/**
 * What `finalise` reads of a line: its amount.
 * (confirm) The LLD writes `lines: Line[]`, and `Line` is owned by CC-08, which depends on this unit
 * (specs/14 §3), so it cannot be imported here. This structural type stands in for it; a CC-08 `Line`
 * is assignable to it.
 */
export interface RoundingLine {
  readonly amount: Money;
}

export interface RoundingPolicy {
  readonly code: RoundingPolicyCode;
  /** Applied when a Line is created. */
  line(amount: Money): Money;
  /** Applied once per tax group. */
  tax(amount: Money): Money;
  /**
   * Closes the result: `lines` are the premium lines that make up `net` (no round-off line among them),
   * `gstTotal` the sum of the tax-group amounts. Displayed lines plus GST plus `roundOff` sum to `final`.
   */
  finalise(lines: readonly RoundingLine[], net: Money, gstTotal: Money, displayedGst?: Money): { roundOff?: Money; final: Money };
}

function twoDp(amount: Money): Money {
  return amount.roundHalfUp(2);
}

function fullPrecision(amount: Money): Money {
  return amount;
}

// (confirm) A round-off of zero is not reported, under either policy that can produce one: the LLD says
// so for END_HALF_UP ("if the rounded lines do not sum") and is silent for WHOLE_RUPEE_HALF_UP.
function withRoundOff(final: Money, roundOff: Money): { roundOff?: Money; final: Money } {
  return roundOff.isZero() ? { final } : { roundOff, final };
}

const lineHalfUp: RoundingPolicy = Object.freeze({
  code: "LINE_HALF_UP",
  line: twoDp,
  tax: twoDp,
  finalise(_lines: readonly RoundingLine[], net: Money, gstTotal: Money) {
    // Lines and tax are already 2 dp, so the totals are sums of rounded values: nothing is left over.
    return { final: net.plus(gstTotal) };
  },
});

const endHalfUp: RoundingPolicy = Object.freeze({
  code: "END_HALF_UP",
  line: fullPrecision,
  tax: fullPrecision,
  finalise(lines: readonly RoundingLine[], net: Money, gstTotal: Money, displayedGst = twoDp(gstTotal)) {
    const final = twoDp(net.plus(gstTotal));
    // The invoice prints each GST group. Reconcile against their displayed sum.
    let displayed = displayedGst;
    for (const line of lines) {
      displayed = displayed.plus(twoDp(line.amount));
    }
    return withRoundOff(final, final.minus(displayed));
  },
});

const wholeRupeeHalfUp: RoundingPolicy = Object.freeze({
  code: "WHOLE_RUPEE_HALF_UP",
  line: twoDp,
  tax: twoDp,
  finalise(_lines: readonly RoundingLine[], net: Money, gstTotal: Money) {
    const payable = net.plus(gstTotal);
    const final = payable.roundHalfUp(0);
    // At most 0.50 either way.
    return withRoundOff(final, final.minus(payable));
  },
});

/** The policy of a code. Throws RangeError on an unknown code. */
export function getRoundingPolicy(code: RoundingPolicyCode): RoundingPolicy {
  switch (code) {
    case "LINE_HALF_UP":
      return lineHalfUp;
    case "END_HALF_UP":
      return endHalfUp;
    case "WHOLE_RUPEE_HALF_UP":
      return wholeRupeeHalfUp;
    default:
      throw new RangeError(`getRoundingPolicy: not a rounding policy code: ${JSON.stringify(code)}`);
  }
}
