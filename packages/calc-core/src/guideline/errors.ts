// CC-04 guideline: GuidelineViolationError (specs/15 "## CC-04" Errors; doc 03 §11 `guideline_violation`).
// (confirm) Defined here on `Error`, like the CC-03 errors, because CC-10 (which declares the CalcError family)
// is above this unit; CC-10 re-exports it and counts it as a CalcError.
import type { TargetKind } from "./guideline.js";

export interface Violation {
  readonly vehicleClass: string;
  readonly targetKind: TargetKind;
  readonly targetKey: string;
  readonly mutability: "locked" | "bounded" | "overridable";
  /** The value the override sets (3 dp), when it has one. */
  readonly value?: string;
  readonly min?: string;
  readonly max?: string;
  readonly message: string;
}

/** An insurer override targets a locked item or leaves the guideline bounds (`guideline_violation`). */
export class GuidelineViolationError extends Error {
  readonly code = "guideline_violation";
  readonly targetKind: TargetKind;
  readonly targetKey: string;
  readonly min: string | undefined;
  readonly max: string | undefined;

  constructor(violation: Violation) {
    super(violation.message);
    this.name = "GuidelineViolationError";
    this.targetKind = violation.targetKind;
    this.targetKey = violation.targetKey;
    this.min = violation.min;
    this.max = violation.max;
  }
}
