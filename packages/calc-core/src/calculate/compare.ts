// CC-10 calculate: calculateAll, one calculation per comparison column (specs/15 "## CC-10" behaviour 6;
// calc-rules §8).
import type { RoundingPolicyCode } from "../domain/index.js";
import type { QuoteRequest, ValidatedRequest } from "../request/index.js";
import type { CalcResult } from "../result/index.js";
import { calculate } from "./calculate.js";
import type { CalcOptions, TariffBundle } from "./calculate.js";
import { CalcError } from "./errors.js";

export interface CompareColumn {
  insurer_id?: string;
  rounding?: RoundingPolicyCode;
  overrides?: Partial<QuoteRequest["inputs"]>;
}

export type ColumnOutcome = { ok: true; result: CalcResult<ValidatedRequest> } | { ok: false; error: CalcError };

/**
 * Runs `calculate` once per column (2 to 4 columns) with that column's insurer bundle and input overrides. One
 * failing column does not fail the others; nothing is shared between columns. A column without `insurer_id`
 * prices on the base tariff. Only the CalcError family is caught; anything else is a bug and propagates.
 */
export function calculateAll(
  request: QuoteRequest,
  columns: CompareColumn[],
  bundleFor: (insurerId?: string) => TariffBundle,
  options: CalcOptions,
): ColumnOutcome[] {
  return columns.map((column): ColumnOutcome => {
    const { insurer_id: _ignored, ...rest } = request;
    const columnRequest: QuoteRequest = {
      ...rest,
      ...(column.insurer_id !== undefined ? { insurer_id: column.insurer_id } : {}),
      inputs: { ...request.inputs, ...(column.overrides ?? {}) },
    };
    try {
      return { ok: true, result: calculate(columnRequest, bundleFor(column.insurer_id), column.rounding ? { ...options, rounding: column.rounding } : options) };
    } catch (error) {
      if (error instanceof CalcError) return { ok: false, error };
      throw error;
    }
  });
}
