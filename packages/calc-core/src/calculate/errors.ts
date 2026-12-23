// CC-10 calculate: the error family (specs/15 "## CC-10"; doc 03 §11).
import { GuidelineViolationError } from "../guideline/index.js";
import type { FieldError } from "../request/index.js";
import { MissingTariffError } from "../tariff/index.js";

export { GuidelineViolationError, MissingTariffError };

/**
 * The typed errors of `calculate`; anything else is a bug and is not caught.
 * (confirm) MissingTariffError (CC-03) and GuidelineViolationError (CC-04) are thrown by units below this one and
 * so cannot extend this class (specs/14 §3.1). They have the same shape (an Error with a `code`), and
 * `instanceof CalcError` is made true for them too.
 */
export abstract class CalcError extends Error {
  abstract readonly code: string;

  static override [Symbol.hasInstance](value: unknown): boolean {
    if (this !== CalcError) return Function.prototype[Symbol.hasInstance].call(this, value);
    return (
      Function.prototype[Symbol.hasInstance].call(CalcError, value) ||
      value instanceof MissingTariffError ||
      value instanceof GuidelineViolationError
    );
  }
}

function summary(errors: readonly FieldError[]): string {
  return errors.map((e) => `${e.field || "request"}: ${e.message}`).join("; ");
}

/** `validation_failed`: field errors keyed by field path. */
export class ValidationError extends CalcError {
  readonly code = "validation_failed";
  readonly errors: readonly FieldError[];

  constructor(errors: readonly FieldError[]) {
    super(`validation failed: ${summary(errors)}`);
    this.name = "ValidationError";
    this.errors = Object.freeze([...errors]);
  }
}

/** `unsupported_combination`: a zone / variant / class combination the capability excludes (e.g. zone C for 2W). */
export class UnsupportedCombinationError extends CalcError {
  readonly code = "unsupported_combination";
  readonly errors: readonly FieldError[];

  constructor(errors: readonly FieldError[]) {
    super(`unsupported combination: ${summary(errors)}`);
    this.name = "UnsupportedCombinationError";
    this.errors = Object.freeze([...errors]);
  }
}
