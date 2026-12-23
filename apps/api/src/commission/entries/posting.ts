/**
 * COM-04 cut and pay (specs/18 "## COM-04" rule 2, doc 04 §3.5 and §6, OQ-21, OQ-40): what a cut-and-pay entry leaves the
 * partner owing, as pure functions over exact decimals. A cut-and-pay entry accrues in full but is never batched: the partner
 * kept the money out of the premium. What the ledger says the partner earns and what the partner kept differ by a recoverable,
 * positive when the partner owes it, negative when it is owed to the partner:
 *
 *   recoverable = kept − payable
 *
 * The partner keeps the commission and its GST of a policy once, on its first cut-and-pay accrual *(confirm: the partner keeps
 * commission plus GST, so what is left is the TDS the company deposits but never deducted)*. On that accrual the recoverable is
 * its TDS (`unpaid_tds`); on a reversal it is what the ledger no longer owes (`clawback`), so a cancelled policy recovers exactly
 * what was kept; on a later accrual of the same policy, priced again, it is the new payable owed to the partner (`repriced`).
 *
 * A clawback or a repriced amount may have either sign: an entry that crosses the TDS threshold catches up on the year, so its
 * TDS may exceed its commission and GST and its payable is negative. Its reversal then gives the partner back what the ledger
 * deducted, and a re-priced one leaves the partner owing.
 */
import { Money } from "@calc-v2/calc-core";

export type RecoverableKind = "unpaid_tds" | "clawback" | "repriced";
/** `offset`: taken off the partner's next payouts; `receivable`: flagged as owed by the partner, outside the payouts. */
export type RecoveryMode = "offset" | "receivable";
/** Derived, never stored: a receivable stays one until finance records it settled; an offset follows the payout of its entry. */
export type RecoverableState = "receivable" | "settled" | "unbatched" | "in_batch" | "recovered";

/** The parts of a ledger entry the arithmetic reads. */
export interface PostedAmounts {
  entry_kind: string;
  settlement_method: string;
  commission_amount: string;
  cgst_amount: string;
  sgst_amount: string;
  igst_amount: string;
  tds_amount: string;
  payable_amount: string;
}

const money = (value: string): Money => Money.of(value);
const text = (value: Money): string => (value.isZero() ? "0.00" : value.roundHalfUp(2).toString());

/**
 * What a cut-and-pay entry leaves owing, or nothing. `kept` is true for the first cut-and-pay accrual of its policy only: the
 * partner took the money out of the premium once.
 */
export function recoverableOf(entry: PostedAmounts, kept: boolean): { kind: RecoverableKind; amount: string } | undefined {
  if (entry.settlement_method !== "cut_and_pay" || (entry.entry_kind !== "accrual" && entry.entry_kind !== "reversal")) return undefined;
  const withheld = kept && entry.entry_kind === "accrual"
    ? money(entry.commission_amount).plus(money(entry.cgst_amount)).plus(money(entry.sgst_amount)).plus(money(entry.igst_amount)) : money("0.00");
  const amount = withheld.minus(money(entry.payable_amount));
  if (amount.isZero()) return undefined;
  const kind: RecoverableKind = entry.entry_kind === "reversal" ? "clawback" : kept ? "unpaid_tds" : "repriced";
  return { kind, amount: text(amount) };
}

/**
 * The payout entry that offsets a recoverable: the amount owed taken off (or, when negative, paid with) the next payout. It is
 * no commission (doc 04 §6) and bears no tax: the tax stands on the cut-and-pay entry it comes from. Its amount is in the
 * payable alone, so a payout's tax invoice, a statement and a report see no taxable value in it (`RECOVERY` reason; migration
 * 0045 allows the payable identity this one exception).
 */
export function recoveryEntryOf(amount: string) {
  const payable = text(money(amount).negate());
  return { commission_amount: "0.00", cgst_amount: "0.00", sgst_amount: "0.00", igst_amount: "0.00", gst_rate_percent: "0", tds_rate_percent: "0", tds_base_amount: "0.00",
    tds_amount: "0.00", tds_cumulative_before_amount: "0.00", payable_amount: payable };
}

/**
 * The state of a recoverable from its mode, the status of the payout its offset entry sits in (null: in none) and, for a
 * receivable, whether finance recorded it settled outside the payouts.
 */
export function recoverableState(mode: RecoveryMode, batchStatus: string | null, settled = false): RecoverableState {
  if (mode === "receivable") return settled ? "settled" : "receivable";
  if (batchStatus === null || batchStatus === "cancelled") return "unbatched";
  return batchStatus === "paid" || batchStatus === "reconciled" || batchStatus === "reversed" ? "recovered" : "in_batch";
}

/** What is still owed: every recoverable not yet recovered or settled, receivables included. Negative when the partner is owed. */
export function outstandingOf(rows: readonly { amount: string; state: RecoverableState }[]): string {
  return text(rows.filter((row) => row.state !== "recovered" && row.state !== "settled").reduce((sum, row) => sum.plus(money(row.amount)), money("0.00")));
}
