// AP-12 numbering: gapless numbers from platform.number_sequences (specs/16 "## AP-12"; doc 04 §5;
// CGST Rule 46). Public interface: nextNumber, formatInvoiceNumber, financialYearOf, NumberFormatError.
import { sql } from "kysely";
import type { Db } from "../db/index.js";

/** The formatted number would break CGST Rule 46 (> 16 characters or a character outside the set). 500. */
export class NumberFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NumberFormatError";
  }
}

/**
 * No number could be issued: the caller's transaction is not under the `system` actor (row
 * level security lets only `system` reach number_sequences, behaviour 4), or the scope or year
 * is malformed. A programming error of the caller (500).
 * (confirm: the LLD names NumberFormatError only)
 */
export class NumberingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NumberingError";
  }
}

const SCOPE = /^[a-z][a-z0-9_]*(:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/;
const FINANCIAL_YEAR = /^([0-9]{4})-([0-9]{2})$/;
const MAX_INVOICE_NUMBER_LENGTH = 16; // CGST Rule 46
const INVOICE_NUMBER_CHARACTERS = /^[A-Za-z0-9/-]+$/;

function checkFinancialYear(financialYear: string): RegExpExecArray {
  const match = FINANCIAL_YEAR.exec(financialYear);
  if (match === null || (Number(match[1]) + 1) % 100 !== Number(match[2])) {
    throw new NumberingError(`financial year must be YYYY-YY with consecutive years: ${financialYear}`);
  }
  return match;
}

/**
 * Issues the next number of `scope` in `financialYear` (behaviour 1), inside the caller's
 * transaction: a rollback releases the number, so there is no gap, and the row lock serialises
 * concurrent callers until they commit.
 *
 * The counter row is created on first use with last_issued_number 0 (the database refuses any
 * other start), then advanced by exactly 1. The first number of a scope and year is 1.
 *
 * Scope: `invoice:<partner_id>` for invoices (per supplier, behaviour 2). The caller's
 * transaction must be under the `system` actor (behaviour 4).
 */
export async function nextNumber(trx: Db, scope: string, financialYear: string): Promise<number> {
  if (!SCOPE.test(scope)) throw new NumberingError(`malformed sequence scope: ${scope}`);
  checkFinancialYear(financialYear);
  await trx
    .insertInto("platform.number_sequences")
    .values({ sequence_scope: scope, financial_year: financialYear, last_issued_number: 0 })
    .onConflict((conflict) => conflict.columns(["sequence_scope", "financial_year"]).doNothing())
    .execute();
  const row = await trx
    .updateTable("platform.number_sequences")
    .set({ last_issued_number: sql<string>`last_issued_number + 1` })
    .where("sequence_scope", "=", scope)
    .where("financial_year", "=", financialYear)
    .returning("last_issued_number")
    .executeTakeFirst();
  if (row === undefined) {
    throw new NumberingError("no number issued: number_sequences is reachable by the system actor only");
  }
  const issued = Number(row.last_issued_number);
  if (!Number.isSafeInteger(issued) || issued < 1) throw new NumberingError(`unexpected counter value for ${scope}`);
  return issued;
}

/**
 * `<prefix>/<YY-YY>/<NNNNNN>` (behaviour 3), for example `CM/26-27/000001`. The serial is padded to
 * six digits and grows beyond them if needed; the total length is checked against 16 and the
 * characters against letters, digits, `-` and `/`.
 */
export function formatInvoiceNumber(prefix: string, financialYear: string, n: number): string {
  if (!/^[A-Za-z0-9]{1,3}$/.test(prefix)) {
    throw new NumberFormatError("invoice prefix must be 1 to 3 letters or digits");
  }
  if (!Number.isSafeInteger(n) || n < 1) throw new NumberFormatError("invoice serial must be a positive integer");
  const match = checkFinancialYear(financialYear);
  const years = `${match[1]!.slice(2)}-${match[2]!}`;
  const formatted = `${prefix}/${years}/${String(n).padStart(6, "0")}`;
  if (formatted.length > MAX_INVOICE_NUMBER_LENGTH) {
    throw new NumberFormatError(`invoice number longer than ${MAX_INVOICE_NUMBER_LENGTH} characters`);
  }
  if (!INVOICE_NUMBER_CHARACTERS.test(formatted)) {
    throw new NumberFormatError("invoice number holds a character outside letters, digits, - and /");
  }
  return formatted;
}

const IST_OFFSET_MS = 330 * 60 * 1000; // Asia/Kolkata, no daylight saving

/**
 * The Indian financial year (April to March) of an instant, in IST: `YYYY-YY`, the format of
 * platform.number_sequences.financial_year. (confirm: the period date the caller passes; doc 04
 * §5 numbers by the commission period, never the download date)
 */
export function financialYearOf(instant: Date): string {
  const ist = new Date(instant.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  const start = ist.getUTCMonth() >= 3 ? year : year - 1; // month 3 = April
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}
