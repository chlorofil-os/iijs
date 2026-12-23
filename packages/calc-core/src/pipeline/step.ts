// CC-09 pipeline: the Step interface (specs/15 "## CC-09"; doc 03 §1, §4).
import type { StepCode } from "../capability/index.js";
import type { Context } from "./context.js";

export type { StepCode };

/** One calculation step. Order and formulas are code; every number is data (ADR-02). */
export interface Step {
  readonly code: StepCode;
  /** Capability, variant and inputs decide whether the step runs. */
  applies(c: Context): boolean;
  /** Appends lines through `makeLine` (CC-08) and updates the accumulators. */
  run(c: Context): void;
}
