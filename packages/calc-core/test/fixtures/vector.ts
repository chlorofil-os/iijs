// CC-13 vectors: the fixture format (specs/15 "## CC-13" LLD `Vector`) and its reader. The format is reused by
// the QUO-01 API tests and the assistant eval set (doc 13 §9).
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { IsoDate, QuoteRequest, RoundingPolicyCode, SerialisedCalcResult } from "../../src/index.js";

export interface Vector {
  id: string;
  as_of: IsoDate;
  rate_card: string;
  rounding: RoundingPolicyCode;
  request: QuoteRequest;
  expected: { lines: Array<{ code: string; amount: string }>; totals: Record<string, string> };
}

const VECTORS_DIR = new URL("../vectors/", import.meta.url);

/** Every `test/vectors/*.json`, in file-name order. The file name is the vector id. */
export function loadVectors(): Vector[] {
  const dir = fileURLToPath(VECTORS_DIR);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const vector = JSON.parse(readFileSync(fileURLToPath(new URL(name, VECTORS_DIR)), "utf8")) as Vector;
      const id = name.slice(0, -".json".length);
      if (vector.id !== id) throw new Error(`vector file ${name} carries id ${JSON.stringify(vector.id)}`);
      return vector;
    });
}

/**
 * Every total of a serialised result as one flat record (the `expected.totals` of a vector):
 * `total_od`, `total_tp`, `net_premium`, `gst_total`, `final_premium`, one `gst.<group>` per tax group and one
 * `section.<code>` per disclosure section.
 * (confirm) The LLD types `totals` as `Record<string, string>` without naming its keys; these are the totals of
 * CC-08 `Totals`, the nested lists flattened by their codes.
 */
export function totalsRecord(totals: SerialisedCalcResult["totals"]): Record<string, string> {
  const record: Record<string, string> = {
    total_od: totals.total_od,
    total_tp: totals.total_tp,
    net_premium: totals.net_premium,
    gst_total: totals.gst_total,
    final_premium: totals.final_premium,
  };
  for (const g of totals.gst) record[`gst.${g.group}`] = g.amount;
  for (const s of totals.disclosure_sections) record[`section.${s.code}`] = s.amount;
  return record;
}

/** The lines of a serialised result as a vector states them: code and amount, in result order. */
export function linesOf(result: SerialisedCalcResult): Array<{ code: string; amount: string }> {
  return result.lines.map((l) => ({ code: l.code, amount: l.amount }));
}
