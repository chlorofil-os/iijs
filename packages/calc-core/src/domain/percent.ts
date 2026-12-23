// CC-01 domain: Percent, an immutable percentage built from a decimal string (specs/15 "## CC-01").
// A percentage carries at most 3 dp (doc 05 §0: `*_percent` numeric(7,3)), so its 3 dp string is exact.

// Plain decimal notation only: no exponent, no NaN or Infinity, no blanks, at most 3 dp.
// (confirm) The specs do not say whether "+1", ".5" or "1." are decimals; they are rejected.
// (confirm) A leading minus is accepted, as for Money; the 0 to 100 range of doc 05 §0 is not checked here
// (request and tariff input is validated in CC-06 and CC-11).
const PERCENT_PATTERN = /^(-?)(\d+)(?:\.(\d{1,3}))?$/;

export class Percent {
  readonly #text: string;

  private constructor(text: string) {
    this.#text = text;
    Object.freeze(this);
  }

  /** Builds a percentage from a decimal string such as "12.5". Throws RangeError on anything else. */
  static of(value: string): Percent {
    // (confirm) A JS number is a type error; at run time it is refused with the RangeError of a malformed decimal.
    const match = typeof value === "string" ? PERCENT_PATTERN.exec(value) : null;
    if (match === null) {
      throw new RangeError(`Percent.of: not a decimal string with at most 3 dp: ${JSON.stringify(value)}`);
    }
    const whole = (match[2] ?? "").replace(/^0+(?=\d)/, "");
    const fraction = (match[3] ?? "").padEnd(3, "0");
    const isZero = /^0+$/.test(whole + fraction);
    const sign = match[1] === "-" && !isZero ? "-" : "";
    return new Percent(`${sign}${whole}.${fraction}`);
  }

  /** Always 3 dp, e.g. "12.500". Serialisation uses this string. */
  toString(): string {
    return this.#text;
  }
}
