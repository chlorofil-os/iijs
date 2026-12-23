// WEB-05 quoting: sums and comparisons of rupee amounts held as decimal strings (doc 05 §0:
// money is never a float). Amounts are turned into whole paise as BigInt, added or compared, and
// written back with two decimals. Pure. A string that is not an amount is skipped (`undefined`).

const AMOUNT = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

/** `amount` in paise, or undefined when it is not a decimal of at most 2 places. */
export function toPaise(amount: unknown): bigint | undefined {
  if (typeof amount !== "string") return undefined;
  const match = AMOUNT.exec(amount.trim());
  if (match === null) return undefined;
  const paise = BigInt(match[2] ?? "0") * 100n + BigInt((match[3] ?? "").padEnd(2, "0") || "0");
  return match[1] === "-" ? -paise : paise;
}

/** Paise as an amount string with two decimals. */
export function fromPaise(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const whole = abs / 100n;
  const fraction = (abs % 100n).toString().padStart(2, "0");
  return `${negative ? "-" : ""}${whole.toString()}.${fraction}`;
}

/** The sum of the amounts among `values` (others skipped); "0.00" for none. */
export function sumAmounts(values: readonly unknown[]): string {
  let total = 0n;
  for (const value of values) total += toPaise(value) ?? 0n;
  return fromPaise(total);
}

/** `a - b`, or undefined when either is not an amount. */
export function subtractAmounts(a: unknown, b: unknown): string | undefined {
  const x = toPaise(a);
  const y = toPaise(b);
  return x === undefined || y === undefined ? undefined : fromPaise(x - y);
}

/** The smallest and the largest of the amounts among `values`, if any. */
export function amountRange(values: readonly unknown[]): { min: string; max: string } | undefined {
  let min: bigint | undefined;
  let max: bigint | undefined;
  for (const value of values) {
    const paise = toPaise(value);
    if (paise === undefined) continue;
    if (min === undefined || paise < min) min = paise;
    if (max === undefined || paise > max) max = paise;
  }
  return min === undefined || max === undefined ? undefined : { min: fromPaise(min), max: fromPaise(max) };
}

/** Whether two amounts are equal in value ("100" and "100.00" are). */
export function sameAmount(a: unknown, b: unknown): boolean {
  const x = toPaise(a);
  return x !== undefined && x === toPaise(b);
}
