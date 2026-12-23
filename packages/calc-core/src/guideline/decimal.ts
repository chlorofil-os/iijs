// CC-04 guideline: exact decimal helpers for bounds and OD discounts (internal, not re-exported by index.ts).
// Values are held as whole thousandths in a bigint, so no float and no rounding mode is involved.

const DECIMAL_3DP_PATTERN = /^(-?)(\d+)(?:\.(\d{1,3}))?$/;

/** A decimal string with at most 3 dp as whole thousandths; null when it is not one. */
export function toThousandths(value: unknown): bigint | null {
  const match = typeof value === "string" ? DECIMAL_3DP_PATTERN.exec(value) : null;
  if (match === null) return null;
  const magnitude = BigInt((match[2] ?? "") + (match[3] ?? "").padEnd(3, "0"));
  return match[1] === "-" ? -magnitude : magnitude;
}

/** Thousandths as a fixed-scale string with 3 dp. */
export function fromThousandths(thousandths: bigint): string {
  const negative = thousandths < 0n;
  const digits = (negative ? -thousandths : thousandths).toString().padStart(4, "0");
  const text = `${digits.slice(0, -3)}.${digits.slice(-3)}`;
  return negative && thousandths !== 0n ? `-${text}` : text;
}

/** `a / b` rounded HALF_UP (a half goes away from zero) to a whole number; `b` must be positive. */
export function divideHalfUp(a: bigint, b: bigint): bigint {
  const negative = a < 0n;
  const magnitude = negative ? -a : a;
  const quotient = (magnitude * 2n + b) / (2n * b);
  return negative ? -quotient : quotient;
}
