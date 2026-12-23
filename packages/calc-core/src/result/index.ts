// CC-08 result: public interface (specs/15 "## CC-08" HLD). Other units import only from this file.
export type { CalcResult, DisclosureSectionTotal, Line, Meta, TaxGroupAmount, Totals } from "./types.js";
export type { LineCode, LineCodeEntry } from "./line-codes.js";
export { LINE_CODES, PAYABLE_SECTION, ROUND_OFF, addonLineCode, isLineCode } from "./line-codes.js";
export type { LineContext, LineSpec } from "./totals.js";
export { buildTotals, makeLine } from "./totals.js";
export type { SerialisedCalcResult, SerialisedLine } from "./serialise.js";
export { serialise } from "./serialise.js";
