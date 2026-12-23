// CC-02 rounding: the three policies (specs/15 "## CC-02" LLD tests; doc 03 §6; doc 10 §4; ADR-08, OQ-05, OQ-49).
import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import { Money } from "../domain/index.js";
import type { RoundingPolicyCode } from "../domain/index.js";
import { getRoundingPolicy } from "./index.js";
import type { RoundingPolicy } from "./index.js";

const CODES: readonly RoundingPolicyCode[] = ["LINE_HALF_UP", "END_HALF_UP", "WHOLE_RUPEE_HALF_UP"];

/** An amount at full precision, as a step computes it before the policy sees it. */
function raw(value: string): Money {
  return Money.raw(new Decimal(value));
}

function m(value: string): Money {
  return Money.of(value);
}

function sum(amounts: readonly Money[]): Money {
  return amounts.reduce((total, a) => total.plus(a), m("0"));
}

function lines(...amounts: Money[]): { amount: Money }[] {
  return amounts.map((amount) => ({ amount }));
}

/** Exact equality of two amounts (cmp, not the 2 dp print). */
function expectSame(actual: Money | undefined, expected: Money): void {
  expect(actual).toBeDefined();
  expect(actual!.cmp(expected), `${actual!.toString()} vs ${expected.toString()}`).toBe(0);
}

/** Runs a policy the way CC-07/CC-08 do: line() on each raw line, tax() on the GST, then finalise. */
function run(policy: RoundingPolicy, rawLines: readonly Money[], rawGst: Money) {
  const lineAmounts = rawLines.map((a) => policy.line(a));
  const gst = policy.tax(rawGst);
  const result = policy.finalise(lines(...lineAmounts), sum(lineAmounts), gst);
  const displayed = sum(lineAmounts.map((a) => a.roundHalfUp(2))).plus(gst.roundHalfUp(2));
  return { ...result, displayed };
}

describe("getRoundingPolicy", () => {
  it("returns the policy of each code", () => {
    for (const code of CODES) {
      expect(getRoundingPolicy(code).code).toBe(code);
    }
  });

  it("throws RangeError on an unknown code", () => {
    expect(() => getRoundingPolicy("HALF_EVEN" as unknown as RoundingPolicyCode)).toThrow(RangeError);
    expect(() => getRoundingPolicy("" as unknown as RoundingPolicyCode)).toThrow(RangeError);
    expect(() => getRoundingPolicy("line_half_up" as unknown as RoundingPolicyCode)).toThrow(RangeError);
  });
});

describe("LINE_HALF_UP (default)", () => {
  const policy = getRoundingPolicy("LINE_HALF_UP");

  it("rounds a line to 2 dp HALF_UP at the .005 boundary", () => {
    expectSame(policy.line(raw("1.005")), m("1.01"));
    expectSame(policy.line(raw("1.004999")), m("1.00"));
    expectSame(policy.line(raw("1000.015")), m("1000.02"));
    // HALF_UP takes a half away from zero.
    expectSame(policy.line(raw("-1.005")), m("-1.01"));
  });

  it("rounds a tax amount to 2 dp HALF_UP", () => {
    expectSame(policy.tax(raw("234.0612")), m("234.06"));
    expectSame(policy.tax(raw("90.005")), m("90.01"));
    expectSame(policy.tax(raw("90.0049")), m("90.00"));
  });

  it("finalises a fixed line set as net + GST with no round-off line", () => {
    const r = run(policy, [raw("1000.005"), raw("250.334"), raw("50.004")], raw("234.0612"));
    // Lines 1000.01 + 250.33 + 50.00 = 1300.34; GST 234.06.
    expectSame(r.final, m("1534.40"));
    expect(r.roundOff).toBeUndefined();
    expect("roundOff" in r).toBe(false);
  });
});

describe("END_HALF_UP", () => {
  const policy = getRoundingPolicy("END_HALF_UP");

  it("keeps lines and tax at full precision", () => {
    expectSame(policy.line(raw("1.005")), raw("1.005"));
    expectSame(policy.line(raw("250.3344")), raw("250.3344"));
    expectSame(policy.tax(raw("54.00144")), raw("54.00144"));
  });

  it("adds a round-off when the rounded lines do not sum to the rounded total", () => {
    // Lines 100.004 and 200.004 display as 100.00 and 200.00; GST 54.00144 displays as 54.00 (354.00).
    // The total 354.00944 rounds to 354.01, so the round-off is +0.01.
    const r = run(policy, [raw("100.004"), raw("200.004")], raw("54.00144"));
    expectSame(r.final, m("354.01"));
    expectSame(r.roundOff, m("0.01"));
  });

  it("gives a negative round-off at the .005 boundary", () => {
    // Three lines of 0.005 each display as 0.01 (0.03); their total 0.015 rounds to 0.02.
    const r = run(policy, [raw("0.005"), raw("0.005"), raw("0.005")], m("0"));
    expectSame(r.final, m("0.02"));
    expectSame(r.roundOff, m("-0.01"));
  });

  it("omits a zero round-off", () => {
    const r = run(policy, [m("100.00"), m("200.00")], m("54.00"));
    expectSame(r.final, m("354.00"));
    expect("roundOff" in r).toBe(false);
  });

  it("reconciles against the displayed GST of the groups when it is given", () => {
    // Two groups of 9.0036 display as 9.00 each (18.00); the line 100.004 displays as 100.00.
    // The total 118.0112 rounds to 118.01, so the round-off is +0.01.
    const r = policy.finalise(lines(raw("100.004")), raw("100.004"), raw("18.0072"), m("18.00"));
    expectSame(r.final, m("118.01"));
    expectSame(r.roundOff, m("0.01"));
  });
});

describe("WHOLE_RUPEE_HALF_UP", () => {
  const policy = getRoundingPolicy("WHOLE_RUPEE_HALF_UP");

  it("rounds lines and tax to 2 dp HALF_UP at the .005 boundary", () => {
    expectSame(policy.line(raw("1.005")), m("1.01"));
    expectSame(policy.line(raw("1.0049")), m("1.00"));
    expectSame(policy.tax(raw("144.005")), m("144.01"));
  });

  it("rounds a payable ending .49 down, with a round-off of -0.49", () => {
    const r = policy.finalise(lines(m("1000.49")), m("1000.49"), m("0"));
    expectSame(r.final, m("1000"));
    expectSame(r.roundOff, m("-0.49"));
  });

  it("rounds a payable ending .50 up, with a round-off of +0.50", () => {
    const r = policy.finalise(lines(m("1000.50")), m("1000.50"), m("0"));
    expectSame(r.final, m("1001"));
    expectSame(r.roundOff, m("0.50"));
  });

  it("rounds a payable ending .51 up, with a round-off of +0.49", () => {
    const r = policy.finalise(lines(m("1000.51")), m("1000.51"), m("0"));
    expectSame(r.final, m("1001"));
    expectSame(r.roundOff, m("0.49"));
  });

  it("finalises a fixed line set on net + GST to the whole rupee", () => {
    // Lines 500.25 + 300.24 = 800.49; with GST 144.01 the payable is 944.50, with 144.00 it is 944.49.
    const up = run(policy, [m("500.25"), m("300.24")], m("144.01"));
    expectSame(up.final, m("945"));
    expectSame(up.roundOff, m("0.50"));
    const down = run(policy, [m("500.25"), m("300.24")], m("144.00"));
    expectSame(down.final, m("944"));
    expectSame(down.roundOff, m("-0.49"));
  });

  it("omits a zero round-off on a whole-rupee payable", () => {
    const r = run(policy, [m("500.00"), m("300.00")], m("144.00"));
    expectSame(r.final, m("944"));
    expect("roundOff" in r).toBe(false);
  });
});

describe("invariant: displayed lines plus GST plus round_off sum to final (doc 03 §6, doc 10 §4)", () => {
  const cases: { rawLines: Money[]; rawGst: Money }[] = [
    { rawLines: [raw("1000.005"), raw("250.334"), raw("50.004")], rawGst: raw("234.0612") },
    { rawLines: [raw("100.004"), raw("200.004")], rawGst: raw("54.00144") },
    { rawLines: [raw("0.005"), raw("0.005"), raw("0.005")], rawGst: m("0") },
    { rawLines: [raw("8634.9549"), raw("-1295.24325"), raw("2094.005")], rawGst: raw("1696.31893") },
    { rawLines: [m("500.25"), m("300.24")], rawGst: m("144.01") },
    { rawLines: [m("500.25"), m("300.24")], rawGst: m("144.00") },
    { rawLines: [m("1000.00")], rawGst: m("180.00") },
  ];

  for (const code of CODES) {
    it(`holds for ${code}`, () => {
      const policy = getRoundingPolicy(code);
      for (const { rawLines, rawGst } of cases) {
        const r = run(policy, rawLines, rawGst);
        expectSame(r.displayed.plus(r.roundOff ?? m("0")), r.final);
        // The final total is a displayed value: exactly 2 dp.
        expectSame(r.final.roundHalfUp(2), r.final);
        if (r.roundOff !== undefined) {
          expect(r.roundOff.isZero()).toBe(false);
          expectSame(r.roundOff.roundHalfUp(2), r.roundOff);
        }
        if (code === "LINE_HALF_UP") expect(r.roundOff).toBeUndefined();
        if (code === "WHOLE_RUPEE_HALF_UP") {
          expectSame(r.final.roundHalfUp(0), r.final);
          const off = r.roundOff ?? m("0");
          expect(off.cmp(m("0.50"))).toBeLessThanOrEqual(0);
          expect(off.cmp(m("-0.50"))).toBeGreaterThanOrEqual(0);
        }
      }
    });
  }
});
