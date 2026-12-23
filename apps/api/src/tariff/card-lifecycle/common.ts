// The tariff module, helpers shared by its card units (TAR-01 rate cards, TAR-02 guidelines,
// TAR-03 insurer overrides): the IST date, the `valid_during` daterange, the derived state of a
// card and the mapping of database refusals to problems. Every card follows the same lifecycle
// `draft → validated → published` (specs/17 TAR-01 rule 1), so the rules are written once.
// (confirm: a module-internal helper beside the units; doc 14 names no shared tariff file)
import { problem } from "../../platform/http/index.js";
import type { ProblemError } from "../../platform/http/index.js";
import { DbConstraintError } from "../../platform/db/index.js";

export type CardStatus = "draft" | "validated" | "published";
/** Derived from `valid_during` against the IST date (doc 06 §8: no activate or retire call). */
export type CardState = "draft" | "validated" | "scheduled" | "active" | "retired";

export interface Validity {
  /** IST date, inclusive. */
  from: string;
  /** IST date, exclusive; null when open ended. */
  to: string | null;
}

export function todayIst(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());
}

const RANGE = /^\[(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})?\)$/;

/** `[2022-06-01,2024-01-05)` → `{from, to}`; `[2025-09-22,)` → `{from, to: null}`; null stays null. */
export function parseValidity(text: string | null): Validity | null {
  if (text === null) return null;
  const match = RANGE.exec(text);
  if (match === null) throw new Error(`tariff: unexpected valid_during ${text}`);
  return { from: match[1] as string, to: match[2] ?? null };
}

/** `{from, to}` → the daterange literal `[from,to)`. */
export function toRange(from: string, to: string | null): string {
  return `[${from},${to ?? ""})`;
}

export function stateOf(status: CardStatus, validity: Validity | null, today: string = todayIst()): CardState {
  if (status !== "published" || validity === null) return status === "published" ? "active" : status;
  if (today < validity.from) return "scheduled";
  if (validity.to !== null && today >= validity.to) return "retired";
  return "active";
}

export function asStatus(value: string): CardStatus {
  if (value === "draft" || value === "validated" || value === "published") return value;
  throw new Error(`tariff: unexpected card status ${value}`);
}

// ---------------------------------------------------------------- problems

export const cardNotDraft = (): ProblemError => problem("card_not_draft", { status: 409, detail: "The card is not a draft; its content is frozen" });
export const cardNotValidated = (): ProblemError => problem("card_not_validated", { status: 409, detail: "Only a validated card can be published" });
export const checksumMismatch = (): ProblemError => problem("checksum_mismatch", { status: 409, detail: "The stored content no longer matches the checksum taken at validation" });
export const makerCheckerViolation = (): ProblemError =>
  problem("maker_checker_violation", { status: 403, detail: "The user who created the card cannot publish it" });
export const validityOverlap = (detail = "The validity overlaps a published card"): ProblemError => problem("validity_overlap", { status: 409, detail });

/** SQLSTATE of the freeze and lifecycle triggers (`raise … using errcode = 'restrict_violation'`). */
function isRestrictViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23001";
}

/**
 * Database refusals of the card tables → problems. The service checks first; this is the
 * backstop of the constraints and triggers (exclusion on overlap, maker ≠ checker, freeze).
 */
export function mapCardError(error: unknown): unknown {
  if (error instanceof DbConstraintError) {
    const name = error.constraintName;
    if (name.startsWith("ex_") && name.endsWith("_no_overlap")) return validityOverlap();
    if (name.startsWith("pk_")) return problem("validation_failed", { errors: { content: ["Duplicate row key"] } });
    if (name.startsWith("uq_")) return problem("conflict", { detail: "The code is already in use" });
    if (name.startsWith("fk_")) return problem("validation_failed", { detail: "A referenced row does not exist", errors: { [name]: ["Unknown reference"] } });
    if (name.startsWith("ck_")) return problem("validation_failed", { detail: "A value is out of range", errors: { [name]: ["Check failed"] } });
    // A trigger rule raised as check_violation (no constraint name), e.g. the guideline gate of
    // an override card.
    return problem("guideline_violation", { status: 422, detail: "The card breaks a rule of its guideline" });
  }
  if (isRestrictViolation(error)) return cardNotDraft();
  if (error && typeof error === "object" && "code" in error) {
    if (error.code === "22003" || error.code === "22001") {
      return problem("validation_failed", { errors: { content: ["A value exceeds its permitted size"] } });
    }
  }
  return error;
}

/** Runs `work` and maps database refusals to problems. */
export async function cardErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw mapCardError(error);
  }
}

/** Splits a validation report of CC-11 into the LLD's `{errors, warnings}`. */
export function splitFindings<F extends { severity: "error" | "warning" }>(findings: readonly F[]): { errors: F[]; warnings: F[] } {
  return {
    errors: findings.filter((f) => f.severity === "error"),
    warnings: findings.filter((f) => f.severity === "warning"),
  };
}

/** Rows to insert in batches, to stay well under the bind-parameter limit of one statement. */
export function* batches<T>(rows: readonly T[], size = 500): Generator<T[]> {
  for (let start = 0; start < rows.length; start += size) yield rows.slice(start, start + size);
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A path id; an id that is not a UUID is simply not found. */
export function idParam(params: Readonly<Record<string, string>>, name = "id"): string {
  const id = params[name] ?? "";
  if (!UUID.test(id)) throw problem("not_found");
  return id.toLowerCase();
}
