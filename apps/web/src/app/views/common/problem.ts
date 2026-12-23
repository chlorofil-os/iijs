// Shared by the first-party views: a failed call (always a ProblemError, WEB-02) as the text a
// person reads. Codes of doc 06 §2 and doc 03 §11 have their own wording; any other problem shows
// the server's title. Messages never tell whether an account exists (S1).
import { isProblem, ProblemError } from "../../api-client";
import { type StringKey, t, tf } from "../../strings";

const CODE_TEXTS: Readonly<Record<string, StringKey>> = {
  network: "problem.network",
  invalid_credentials: "problem.invalidCredentials",
  challenge_expired: "problem.challengeExpired",
  same_browser_required: "problem.sameBrowserRequired",
  step_up_required: "problem.stepUpRequired",
  second_factor_required: "problem.secondFactorRequired",
  session_expired: "problem.sessionExpired",
  refresh_reuse_detected: "problem.sessionExpired",
  last_factor: "problem.lastFactor",
  maker_checker_violation: "problem.makerChecker",
  card_not_draft: "problem.cardNotDraft",
  card_not_validated: "problem.cardNotValidated",
  checksum_mismatch: "problem.checksumMismatch",
  validity_overlap: "problem.validityOverlap",
  guideline_violation: "problem.guidelineViolation",
  validation_failed: "problem.validationFailed",
  not_found: "problem.notFound",
};

/** Seconds from a problem's `retry_after` member, when it has one. (confirm: member name) */
function retryAfter(error: ProblemError): number | undefined {
  const value = error.extensions["retry_after"];
  return typeof value === "number" && value > 0 ? Math.ceil(value) : undefined;
}

/** The message for `error`: a ProblemError by its code, anything else as a generic failure. */
export function problemMessage(error: unknown): string {
  if (!(error instanceof ProblemError)) return t("problem.generic");
  if (error.code === "too_many_attempts" || error.status === 429) {
    const wait = retryAfter(error);
    return wait === undefined ? t("problem.tooManyAttempts") : tf("problem.tooManyAttemptsWait", { s: wait });
  }
  const key = CODE_TEXTS[error.code];
  if (key !== undefined) return t(key);
  if (error.status === 403) return t("problem.forbidden");
  if (error.status === 404) return t("problem.notFound");
  if ((error.status === 409 || error.status === 422) && error.detail !== undefined) return error.detail;
  return error.message === "" ? t("problem.generic") : error.message;
}

/** The field errors of `error` for `field` (behaviour 3 of WEB-02: passed on unchanged). */
export function fieldErrors(error: unknown, field: string): readonly string[] {
  return isProblem(error) ? (error.errors?.[field] ?? []) : [];
}

/** True when `error` says the caller may not see or do this (`403` other than a step-up). */
export function isForbidden(error: unknown): boolean {
  return isProblem(error) && error.status === 403 && error.code !== "step_up_required";
}
