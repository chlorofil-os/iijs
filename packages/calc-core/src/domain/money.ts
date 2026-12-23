// CC-01 domain: Money, an immutable amount that wraps a Decimal and never exposes a number (specs/15 "## CC-01").
import { Decimal } from "decimal.js";
import type { Percent } from "./percent.js";

// The one place decimal.js is configured (behaviour 1): precision 40, HALF_UP.
// (confirm) The configuration is applied to a private clone of the Decimal constructor rather than with a
// global Decimal.set, so it neither changes nor depends on the settings of any other user of decimal.js.
const MoneyDecimal = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

// Plain decimal notation only: no exponent, no NaN or Infinity, no blanks, at most 2 dp.
// (confirm) The specs do not say whether "+1", ".5" or "1." are decimals; they are rejected.
const MONEY_PATTERN = /^-?\d+(?:\.\d{1,2})?$/;

export class Money {
  readonly #amount: Decimal;

  private constructor(amount: Decimal) {
    this.#amount = amount;
    Object.freeze(this);
  }

  /** Builds an amount from a decimal string with at most 2 dp, such as "1234.5". Throws RangeError on anything else. */
  static of(value: string): Money {
    // (confirm) A JS number is a type error; at run time it is refused with the RangeError of a malformed decimal.
    if (typeof value !== "string" || !MONEY_PATTERN.test(value)) {
      throw new RangeError(`Money.of: not a decimal string with at most 2 dp: ${JSON.stringify(value)}`);
    }
    return new Money(new MoneyDecimal(value));
  }

  /** Builds an amount at full precision (used inside END_HALF_UP). Throws RangeError unless `d` is a finite Decimal. */
  static raw(d: Decimal): Money {
    if (!Decimal.isDecimal(d) || !d.isFinite()) {
      throw new RangeError(`Money.raw: not a finite Decimal: ${String(d)}`);
    }
    return new Money(new MoneyDecimal(d));
  }

  plus(m: Money): Money {
    return new Money(this.#amount.plus(m.#amount));
  }

  minus(m: Money): Money {
    return new Money(this.#amount.minus(m.#amount));
  }

  negate(): Money {
    return new Money(this.#amount.negated());
  }

  /** amount × percent / 100, at full precision (not rounded). */
  times(p: Percent): Money {
    // A Percent prints exactly its value (at most 3 dp), so the string carries it without loss.
    return new Money(this.#amount.times(new MoneyDecimal(p.toString())).dividedBy(100));
  }

  /** amount × n. Throws RangeError unless `n` is a safe integer. */
  timesInt(n: number): Money {
    if (!Number.isSafeInteger(n)) {
      throw new RangeError(`Money.timesInt: not a safe integer: ${String(n)}`);
    }
    return new Money(this.#amount.times(n));
  }

  /** Rounds HALF_UP (a half goes away from zero) to 2 dp or to the whole rupee. */
  roundHalfUp(dp: 0 | 2): Money {
    if (dp !== 0 && dp !== 2) {
      throw new RangeError(`Money.roundHalfUp: dp must be 0 or 2: ${String(dp)}`);
    }
    return new Money(this.#amount.toDecimalPlaces(dp, Decimal.ROUND_HALF_UP));
  }

  isZero(): boolean {
    return this.#amount.isZero();
  }

  /** True only below zero; a zero is never negative. */
  isNegative(): boolean {
    return this.#amount.isNegative() && !this.#amount.isZero();
  }

  cmp(m: Money): -1 | 0 | 1 {
    const order = this.#amount.comparedTo(m.#amount);
    return order < 0 ? -1 : order > 0 ? 1 : 0;
  }

  /** Always 2 dp, e.g. "8634.95" (a full-precision amount is printed rounded HALF_UP). Serialisation uses this string. */
  toString(): string {
    const rounded = this.#amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    // A zero prints without a sign, whatever sign the arithmetic left on it.
    return rounded.isZero() ? "0.00" : rounded.toFixed(2);
  }
}
