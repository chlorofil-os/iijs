// CC-01 domain: Money (specs/15 "## CC-01", LLD tests; rounding per doc 03 §6, ADR-08).
import { Decimal } from "decimal.js";
import { describe, expect, it } from "vitest";
import { Money, Percent } from "./index.js";

describe("Money.of", () => {
  it("round-trips decimal strings, always printing 2 dp", () => {
    expect(Money.of("8634.95").toString()).toBe("8634.95");
    expect(Money.of("1234.5").toString()).toBe("1234.50");
    expect(Money.of("1234").toString()).toBe("1234.00");
    expect(Money.of("0").toString()).toBe("0.00");
    expect(Money.of("-12.3").toString()).toBe("-12.30");
    expect(Money.of("9999999999.99").toString()).toBe("9999999999.99");
  });

  it("round-trips its own output", () => {
    for (const text of ["0.00", "0.01", "8634.95", "-0.50", "1234567.80"]) {
      expect(Money.of(Money.of(text).toString()).toString()).toBe(text);
    }
  });

  it("rejects a JS number (a type error, and a RangeError at run time)", () => {
    // @ts-expect-error money is built from decimal strings only
    expect(() => Money.of(1000)).toThrow(RangeError);
    // @ts-expect-error money is built from decimal strings only
    expect(() => Money.of(0.1)).toThrow(RangeError);
  });

  it("rejects exponent form", () => {
    expect(() => Money.of("1e3")).toThrow(RangeError);
    expect(() => Money.of("1E3")).toThrow(RangeError);
    expect(() => Money.of("1.5e-1")).toThrow(RangeError);
  });

  it("rejects more than 2 dp", () => {
    expect(() => Money.of("1.234")).toThrow(RangeError);
    expect(() => Money.of("0.005")).toThrow(RangeError);
    expect(() => Money.of("1.230")).toThrow(RangeError);
  });

  it("rejects NaN, Infinity and other malformed decimals", () => {
    for (const text of ["NaN", "Infinity", "-Infinity", "", " ", "abc", "1,234.50", " 1.00", "1.00 ", "0x10", "1.", "--1", "1.2.3"]) {
      expect(() => Money.of(text), JSON.stringify(text)).toThrow(RangeError);
    }
  });
});

describe("Money.raw", () => {
  it("keeps full precision until rounded", () => {
    const m = Money.raw(new Decimal("1.005"));
    expect(m.cmp(Money.of("1.00"))).toBe(1);
    expect(m.cmp(Money.of("1.01"))).toBe(-1);
    expect(m.plus(m).toString()).toBe("2.01");
  });

  it("rejects NaN and infinities", () => {
    expect(() => Money.raw(new Decimal(NaN))).toThrow(RangeError);
    expect(() => Money.raw(new Decimal(Infinity))).toThrow(RangeError);
    expect(() => Money.raw(new Decimal(-Infinity))).toThrow(RangeError);
  });

  it("rejects anything that is not a Decimal", () => {
    // @ts-expect-error raw takes a Decimal
    expect(() => Money.raw(1.5)).toThrow(RangeError);
    // @ts-expect-error raw takes a Decimal
    expect(() => Money.raw("1.5")).toThrow(RangeError);
  });
});

describe("Money arithmetic", () => {
  it("adds 0.1 and 0.2 to exactly 0.30", () => {
    const sum = Money.of("0.1").plus(Money.of("0.2"));
    expect(sum.toString()).toBe("0.30");
    expect(sum.cmp(Money.of("0.3"))).toBe(0);
  });

  it("subtracts and negates", () => {
    expect(Money.of("0.3").minus(Money.of("0.1")).toString()).toBe("0.20");
    expect(Money.of("10").minus(Money.of("12.5")).toString()).toBe("-2.50");
    expect(Money.of("12.5").negate().toString()).toBe("-12.50");
    expect(Money.of("-12.5").negate().toString()).toBe("12.50");
  });

  it("never prints a negative zero", () => {
    expect(Money.of("0").negate().toString()).toBe("0.00");
    expect(Money.of("-0").toString()).toBe("0.00");
    expect(Money.of("-0.00").toString()).toBe("0.00");
    expect(Money.raw(new Decimal("-0.001")).roundHalfUp(2).toString()).toBe("0.00");
    expect(Money.raw(new Decimal("-0.001")).toString()).toBe("0.00");
  });

  it("times(percent) is amount x percent / 100", () => {
    expect(Money.of("1000").times(Percent.of("18")).toString()).toBe("180.00");
    expect(Money.of("1000").times(Percent.of("12.5")).toString()).toBe("125.00");
    expect(Money.of("47975").times(Percent.of("3.283")).toString()).toBe("1575.02");
  });

  it("times(percent) keeps full precision", () => {
    // 0.10 x 5% = 0.005 exactly: two of them make 0.01, which a product rounded to 2 dp could not.
    const half = Money.of("0.10").times(Percent.of("5"));
    expect(half.plus(half).cmp(Money.of("0.01"))).toBe(0);
    // 33.33 x 0.001% = 0.0003333
    const tiny = Money.of("33.33").times(Percent.of("0.001"));
    expect(tiny.timesInt(10000000).toString()).toBe("3333.00");
  });

  it("timesInt multiplies by a safe integer", () => {
    expect(Money.of("50").timesInt(3).toString()).toBe("150.00");
    expect(Money.of("0.1").timesInt(3).toString()).toBe("0.30");
    expect(Money.of("50").timesInt(0).toString()).toBe("0.00");
    expect(Money.of("50").timesInt(-2).toString()).toBe("-100.00");
  });

  it("timesInt rejects anything but a safe integer", () => {
    for (const n of [1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => Money.of("50").timesInt(n), String(n)).toThrow(RangeError);
    }
    // @ts-expect-error n is a number
    expect(() => Money.of("50").timesInt("3")).toThrow(RangeError);
  });
});

describe("Money.roundHalfUp", () => {
  it("rounds .005 up at 2 dp", () => {
    expect(Money.raw(new Decimal("1.005")).roundHalfUp(2).toString()).toBe("1.01");
    expect(Money.raw(new Decimal("0.005")).roundHalfUp(2).toString()).toBe("0.01");
    expect(Money.raw(new Decimal("8634.945")).roundHalfUp(2).toString()).toBe("8634.95");
    expect(Money.raw(new Decimal("1.0049999")).roundHalfUp(2).toString()).toBe("1.00");
    expect(Money.of("0.10").times(Percent.of("5")).roundHalfUp(2).toString()).toBe("0.01");
  });

  it("rounds a half away from zero for negative amounts", () => {
    expect(Money.raw(new Decimal("-1.005")).roundHalfUp(2).toString()).toBe("-1.01");
    expect(Money.of("-0.50").roundHalfUp(0).toString()).toBe("-1.00");
  });

  it("rounds to the whole rupee at 0 dp", () => {
    expect(Money.of("2.50").roundHalfUp(0).toString()).toBe("3.00");
    expect(Money.of("2.49").roundHalfUp(0).toString()).toBe("2.00");
    expect(Money.of("0.50").roundHalfUp(0).toString()).toBe("1.00");
    expect(Money.of("8634.95").roundHalfUp(0).toString()).toBe("8635.00");
  });

  it("leaves an already rounded amount unchanged", () => {
    expect(Money.of("8634.95").roundHalfUp(2).toString()).toBe("8634.95");
  });

  it("rejects any other number of decimal places", () => {
    // @ts-expect-error dp is 0 or 2
    expect(() => Money.of("1.00").roundHalfUp(1)).toThrow(RangeError);
    // @ts-expect-error dp is 0 or 2
    expect(() => Money.of("1.00").roundHalfUp(3)).toThrow(RangeError);
  });

  it("toString rounds a full-precision amount HALF_UP to 2 dp", () => {
    expect(Money.raw(new Decimal("1.005")).toString()).toBe("1.01");
    expect(Money.raw(new Decimal("1.004")).toString()).toBe("1.00");
  });
});

describe("Money predicates and comparison", () => {
  it("isZero", () => {
    expect(Money.of("0").isZero()).toBe(true);
    expect(Money.of("0.00").isZero()).toBe(true);
    expect(Money.of("0.01").isZero()).toBe(false);
    expect(Money.raw(new Decimal("0.001")).isZero()).toBe(false);
    expect(Money.of("5").minus(Money.of("5")).isZero()).toBe(true);
  });

  it("isNegative is false for zero", () => {
    expect(Money.of("-0.01").isNegative()).toBe(true);
    expect(Money.of("0.01").isNegative()).toBe(false);
    expect(Money.of("0").isNegative()).toBe(false);
    expect(Money.of("0").negate().isNegative()).toBe(false);
    expect(Money.of("-0").isNegative()).toBe(false);
  });

  it("cmp returns -1, 0 or 1", () => {
    expect(Money.of("1.00").cmp(Money.of("2.00"))).toBe(-1);
    expect(Money.of("2.00").cmp(Money.of("1.00"))).toBe(1);
    expect(Money.of("1.5").cmp(Money.of("1.50"))).toBe(0);
    expect(Money.of("-1").cmp(Money.of("0"))).toBe(-1);
    expect(Money.of("0").negate().cmp(Money.of("0"))).toBe(0);
  });
});

describe("Money immutability", () => {
  it("operations return new values and leave the operands unchanged", () => {
    const a = Money.of("10.00");
    const b = Money.of("2.50");
    a.plus(b);
    a.minus(b);
    a.negate();
    a.times(Percent.of("18"));
    a.timesInt(3);
    Money.raw(new Decimal("10.005")).roundHalfUp(2);
    expect(a.toString()).toBe("10.00");
    expect(b.toString()).toBe("2.50");
  });

  it("is frozen", () => {
    expect(Object.isFrozen(Money.of("1.00"))).toBe(true);
  });

  it("does not depend on the Decimal passed to raw after construction", () => {
    const d = new Decimal("1.005");
    const m = Money.raw(d);
    expect(m.roundHalfUp(2).toString()).toBe("1.01");
    expect(d.toString()).toBe("1.005");
  });
});
