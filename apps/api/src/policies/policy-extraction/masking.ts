/**
 * POL-04 policy-extraction, masking (specs/18 "## POL-04" behaviours 3 and 4). The text the reader
 * (the `pdfprep` sidecar) took from a policy file is masked here, in our code, before AP-19 sends any
 * of it to a model: identifiers the booking does not need never leave the process.
 *
 *  - Aadhaar: twelve digits, the first 2 to 9, in groups of four or not, that pass the Verhoeff check.
 *    Twelve digits that fail it are another number (a policy or an engine number) and are kept here.
 *  - PAN: five letters, four digits, a letter; the fourth letter is the holder type.
 *  - IFSC: four letters, `0`, six letters or digits, anywhere.
 *  - Bank account: a run of 9 to 18 digits on a line that names an account or a bank, or on the line
 *    after such a label.
 *  - Nominee details: a line that names a nominee, an appointee or a relationship, and the line after it.
 *
 * Masking fails closed: after the replacements the text is checked again, and an identifier still
 * found is a `MaskingError`, so nothing is sent. Every rule, including the line rules, is (confirm),
 * OQ-94.
 */

export class MaskingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MaskingError";
  }
}

export interface MaskCounts {
  aadhaar: number;
  pan: number;
  ifsc: number;
  account: number;
  nominee: number;
}

const D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
  [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
  [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
] as const;
const P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
] as const;
const INV = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9] as const;

function step(check: number, position: number, digit: number): number {
  return D[check]?.[P[position % 8]?.[digit] ?? 0] ?? 0;
}

/** Whether a string of digits ends in its Verhoeff check digit. */
export function verhoeffValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false;
  let check = 0;
  [...digits].reverse().forEach((digit, index) => { check = step(check, index, Number(digit)); });
  return check === 0;
}

/** The Verhoeff check digit of a string of digits (for fixtures). */
export function verhoeffCheckDigit(digits: string): string {
  if (!/^\d+$/.test(digits)) throw new TypeError("digits only");
  let check = 0;
  [...digits].reverse().forEach((digit, index) => { check = step(check, index + 1, Number(digit)); });
  return String(INV[check]);
}

const AADHAAR = /(?<!\d)[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}(?!\d)/g;
const PAN = /(?<![A-Za-z0-9])[A-Za-z]{3}[PCHFATBLJGpchfatbljg][A-Za-z]\d{4}[A-Za-z](?![A-Za-z0-9])/g;
const IFSC = /(?<![A-Za-z0-9])[A-Za-z]{4}0[A-Za-z0-9]{6}(?![A-Za-z0-9])/g;
const ACCOUNT_DIGITS = /(?<![\d.])\d{9,18}(?!\d|\.\d)/g;
const ACCOUNT_LABEL = /\b(?:a\/c|acc(?:oun)?t|account|bank)\b/i;
const NOMINEE_LABEL = /\b(?:nominee|appointee|relationship|relation)\b/i;

const isAadhaar = (match: string): boolean => verhoeffValid(match.replace(/[ -]/g, ""));

/** The text with the identifiers replaced, and how many of each were found. Throws a MaskingError when one is left. */
export function maskDocumentText(text: string): { text: string; counts: MaskCounts } {
  if (typeof text !== "string") throw new MaskingError("the text to mask is not a string");
  const counts: MaskCounts = { aadhaar: 0, pan: 0, ifsc: 0, account: 0, nominee: 0 };
  const lines = text.split(/\r?\n/);
  let nomineeNext = false;
  let accountNext = false;
  const out = lines.map((raw) => {
    let line = raw;
    const blank = line.trim() === "";
    if (NOMINEE_LABEL.test(line) || (nomineeNext && !blank)) {
      counts.nominee += 1;
      nomineeNext = NOMINEE_LABEL.test(line);
      accountNext = false;
      return "[nominee details removed]";
    }
    line = line.replace(AADHAAR, (match) => {
      if (!isAadhaar(match)) return match;
      counts.aadhaar += 1;
      return "[aadhaar]";
    });
    line = line.replace(PAN, () => { counts.pan += 1; return "[pan]"; });
    line = line.replace(IFSC, () => { counts.ifsc += 1; return "[ifsc]"; });
    const labelled = ACCOUNT_LABEL.test(line);
    if (labelled || (accountNext && !blank)) {
      let found = false;
      line = line.replace(ACCOUNT_DIGITS, () => { counts.account += 1; found = true; return "[account]"; });
      accountNext = labelled && !found;
    }
    return line;
  });
  const masked = out.join("\n");
  const left = leftover(masked);
  if (left !== null) throw new MaskingError(`an identifier is still in the text after masking (${left})`);
  return { text: masked, counts };
}

/** The kind of the first identifier the text holds, or null. */
function leftover(text: string): keyof MaskCounts | null {
  for (const match of text.matchAll(AADHAAR)) if (isAadhaar(match[0])) return "aadhaar";
  if (new RegExp(PAN.source).test(text)) return "pan";
  if (new RegExp(IFSC.source).test(text)) return "ifsc";
  return null;
}

/** Whether a value the model returned carries an identifier the booking does not need (it is then discarded). */
export function containsIdentifier(value: string): boolean {
  return leftover(value) !== null || /\[(?:aadhaar|pan|ifsc|account|nominee details removed)\]/.test(value) || NOMINEE_LABEL.test(value);
}
