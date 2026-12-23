// AP-14 pdf, formatting helpers (specs/16 "## AP-14", behaviour 5): amounts with Indian digit
// grouping and the amount in words for invoices. Money arrives as decimal strings (doc 06 §1,
// 2 dp) and is formatted as text: no floats on the way (CONTRIBUTING.md: money is never a float).

const DECIMAL = /^(-)?([0-9]+)(?:\.([0-9]+))?$/;

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);
}

/** Groups the integer digits the Indian way: the last three, then pairs (12,34,567). */
function groupIndian(digits: string): string {
  const trimmed = digits.replace(/^0+(?=[0-9])/, "");
  if (trimmed.length <= 3) return trimmed;
  const last = trimmed.slice(-3);
  let rest = trimmed.slice(0, -3);
  const pairs: string[] = [];
  while (rest.length > 2) {
    pairs.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest.length > 0) pairs.unshift(rest);
  return `${pairs.join(",")},${last}`;
}

/**
 * `"1234567.5"` → `"12,34,567.50"`. Pads or keeps the fraction to 2 places; a value with more
 * places is refused (the snapshot is already rounded by its declared policy, doc 03 §6).
 */
export function formatAmount(value: string): string {
  const match = DECIMAL.exec(value.trim());
  if (match === null) throw new TypeError("amount is not a decimal string");
  const [, sign, whole = "0", fraction = ""] = match;
  if (fraction.length > 2) throw new TypeError("amount has more than 2 decimal places");
  return `${sign ?? ""}${groupIndian(whole)}.${fraction.padEnd(2, "0")}`;
}

/** With the rupee sign, the glyph the embedded font must contain (behaviour 3). */
export function formatRupees(value: string): string {
  const formatted = formatAmount(value);
  return formatted.startsWith("-") ? `-₹${formatted.slice(1)}` : `₹${formatted}`;
}

/** A percentage string as given (`"18"`, `"1.260"`), trailing zeros of the fraction dropped. */
export function formatPercent(value: string): string {
  const match = DECIMAL.exec(value.trim());
  if (match === null) throw new TypeError("percentage is not a decimal string");
  const [, sign, whole = "0", fraction = ""] = match;
  const kept = fraction.replace(/0+$/, "");
  return `${sign ?? ""}${whole}${kept === "" ? "" : `.${kept}`}%`;
}

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(n: number): string {
  if (n < 20) return ONES[n] ?? "";
  const tens = TENS[Math.floor(n / 10)] ?? "";
  const ones = n % 10;
  return ones === 0 ? tens : `${tens} ${ONES[ones] ?? ""}`;
}

function belowThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundreds > 0) parts.push(`${ONES[hundreds] ?? ""} Hundred`);
  if (rest > 0) parts.push(belowHundred(rest));
  return parts.join(" ");
}

/** Whole number (as digits) in the Indian system: crore, lakh, thousand, hundred. */
function wholeInWords(digits: string): string {
  const trimmed = digits.replace(/^0+/, "");
  if (trimmed === "") return "Zero";
  // Above 99 crore the crore count is itself spelt in the same system ("One Hundred Crore").
  if (trimmed.length > 9) {
    const crores = trimmed.slice(0, -7);
    const rest = trimmed.slice(-7);
    const restWords = Number(rest) === 0 ? "" : ` ${wholeInWords(rest)}`;
    return `${wholeInWords(crores)} Crore${restWords}`;
  }
  let n = Number(trimmed);
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  n %= 10_000_000;
  const lakh = Math.floor(n / 100_000);
  n %= 100_000;
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (crore > 0) parts.push(`${belowHundred(crore)} Crore`);
  if (lakh > 0) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${belowHundred(thousand)} Thousand`);
  if (n > 0) parts.push(belowThousand(n));
  return parts.join(" ");
}

/** `"8634.95"` → `"Rupees Eight Thousand Six Hundred Thirty Four and Ninety Five Paise Only"`. */
export function amountInWords(value: string): string {
  const match = DECIMAL.exec(value.trim());
  if (match === null) throw new TypeError("amount is not a decimal string");
  const [, sign, whole = "0", fraction = ""] = match;
  if (fraction.length > 2) throw new TypeError("amount has more than 2 decimal places");
  const paise = Number(fraction.padEnd(2, "0"));
  const rupees = `Rupees ${wholeInWords(whole)}`;
  const words = paise === 0 ? `${rupees} Only` : `${rupees} and ${belowHundred(paise)} Paise Only`;
  return sign === "-" ? `Minus ${words}` : words;
}

/** An ISO date `YYYY-MM-DD` (or instant) as `DD-MM-YYYY`, the Indian document convention. (confirm) */
export function formatDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match === null) throw new TypeError("not an ISO date");
  return `${match[3] ?? ""}-${match[2] ?? ""}-${match[1] ?? ""}`;
}
