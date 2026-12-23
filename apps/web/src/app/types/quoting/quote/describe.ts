// WEB-05 quoting: the words the `quote` and `comparison` types' `describe` give the assistant
// (spec 02-card-types §1, 08-assistant §3: at most 2 KB UTF-8). The inputs are summarised, never
// dumped as JSON, so a long add-on list cannot push the text past the limit. Pure.
import type { QuoteInputs } from "@calc-v2/calc-core";

/** The framework's `describe` limit is 2 KB of UTF-8; this stays below it with room to spare. */
export const DESCRIBE_MAX_BYTES = 2000;

const ELLIPSIS = "…";

/** The UTF-8 length of the code point `cp`. */
function utf8Bytes(cp: number): number {
  if (cp < 0x80) return 1;
  if (cp < 0x800) return 2;
  if (cp < 0x10000) return 3;
  return 4;
}

/**
 * `text` when its UTF-8 form fits `maxBytes`, else its longest prefix of whole code points that
 * fits with "…" after it. Iterating by code point never splits a surrogate pair.
 */
export function capUtf8(text: string, maxBytes = DESCRIBE_MAX_BYTES): string {
  let total = 0;
  for (const ch of text) total += utf8Bytes(ch.codePointAt(0) ?? 0);
  if (total <= maxBytes) return text;
  const budget = maxBytes - utf8Bytes(ELLIPSIS.codePointAt(0) ?? 0);
  let used = 0;
  let out = "";
  for (const ch of text) {
    const size = utf8Bytes(ch.codePointAt(0) ?? 0);
    if (used + size > budget) break;
    used += size;
    out += ch;
  }
  return out + ELLIPSIS;
}

/**
 * The inputs in words: IDV (or sum insured) and NCB when set, and how many add-ons are chosen
 * (an add-on key present in `inputs.addons`). Other inputs (zone, age, covers) are left out.
 */
export function describeInputs(inputs: Partial<QuoteInputs>): string {
  const parts: string[] = [];
  if (inputs.insured_value !== undefined) parts.push(`IDV ${inputs.insured_value}`);
  if (inputs.ncb_pct !== undefined) parts.push(`NCB ${String(inputs.ncb_pct)}%`);
  const addons = Object.values(inputs.addons ?? {}).filter((addon) => addon !== undefined).length;
  parts.push(addons === 1 ? "1 add-on" : `${String(addons)} add-ons`);
  return parts.join(", ");
}
