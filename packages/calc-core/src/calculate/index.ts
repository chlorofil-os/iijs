// CC-10 calculate: public interface (specs/15 "## CC-10" HLD). Other units import only from this file.
export type { CalcOptions, TariffBundle } from "./calculate.js";
export { calculate, optionsFor, resolveRounding } from "./calculate.js";
export type { ColumnOutcome, CompareColumn } from "./compare.js";
export { calculateAll } from "./compare.js";
export { CalcError, UnsupportedCombinationError, ValidationError } from "./errors.js";
export { optionListsOf } from "./option-lists.js";
export { ENGINE_VERSION } from "./version.js";
// The result types callers of `calculate` need (CC-08), and its serialiser.
export type { CalcResult, DisclosureSectionTotal, Line, Meta, Totals } from "../result/index.js";
export { serialise } from "../result/index.js";
export type { SerialisedCalcResult } from "../result/index.js";
