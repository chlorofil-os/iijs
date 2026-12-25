/**
 * COM-05 payouts (specs/18 "## COM-05"): works out what a partner is owed in a batch that one finance user makes and another
 * approves. No money moves here: calc keeps the reference of the payment. Approval runs as `system`, the only actor that may draw a number; the approver is a column of the batch and
 * stands in the audit entry. A statement is no tax invoice, so it counts and is written differently. From approval on the total, the invoice number and the invoice are frozen; the database holds that too.
 */
import { sql } from "kysely";
import type { Kyc } from "../../partners/kyc/index.js";
import type { Partners } from "../../partners/partners/index.js";
import { getProfileOn } from "../../partners/tax-profiles/index.js";
import type { Users } from "../../iam/users/index.js";
import { audit } from "../../platform/audit/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { problem } from "../../platform/http/index.js";
import { financialYearOf, formatInvoiceNumber, nextNumber } from "../../platform/numbering/index.js";
import type { Booking } from "../../policies/booking/index.js";
import { BOUNCED, RECOVERY } from "../entries/index.js";
import type { Entries, Entry } from "../entries/index.js";
import { isPositive } from "../tax-calc/index.js";

export type BatchStatus = "draft" | "approved" | "paid" | "reconciled" | "failed" | "reversed" | "cancelled";

/**
 * Everything else is `invalid_transition`. Items leave a batch only when a draft is cancelled. `paid` means that calc holds the
 * reference of the payment, which another system made. `reconciled`, `failed` and `reversed` are read from older rows, never set.
 */
export const BATCH_MOVES: Readonly<Record<BatchStatus, readonly BatchStatus[]>> = {
  draft: ["approved", "cancelled"], approved: ["paid"], paid: ["approved"], reconciled: ["approved"], failed: ["approved"], reversed: [], cancelled: [],
};

/** The company as it appears on an invoice, read from the settings before the transaction. */
export interface CompanyDetails {
  legalName: string | null;
  gstin: string | null;
  stateCode: string;
  sacCode: string;
  isReverseCharge: boolean;
  invoicePrefix: string | null;
}

const COLUMNS = ["batch_id", "partner_id", "period_start_on", "period_end_on", "status", "created_by_user_id", "approved_by_user_id", "total_payable_amount", "paid_amount", "payment_mode", "utr", "paid_on",
  "invoice_number", "invoice_financial_year", "invoice_snapshot", "created_at", "updated_at"] as const;
const select = (trx: Db) => trx.selectFrom("commission.batches").select(COLUMNS);
export type Batch = Omit<Awaited<ReturnType<ReturnType<typeof select>["executeTakeFirstOrThrow"]>>, "status"> & { status: BatchStatus };

export interface PayoutsDeps {
  entries: Entries;
  partners: Partners;
  kyc: Kyc;
  users: Users;
  booking: Booking;
  events: Events;
  requestInvoice: (trx: Db, batchId: string) => Promise<void>;
}

/** What an entry is called on the document. */
function describe(entry: Entry, numbers: ReadonlyMap<string, string>): string {
  if (entry.entry_reason?.startsWith(RECOVERY) === true) return "Cut-and-pay recovery";
  if (entry.policy_id === null) return entry.entry_reason?.startsWith(BOUNCED) === true ? "Earlier payout sent again" : "Adjustment";
  const number = numbers.get(entry.policy_id) ?? "";
  return entry.entry_kind === "reversal" ? `Commission taken back on policy ${number}` : `Commission on policy ${number}`;
}

export type Payouts = ReturnType<typeof createPayouts>;

export function createPayouts({ entries, partners, kyc, users, booking, events, requestInvoice }: PayoutsDeps) {
  async function find(trx: Db, batchId: string, forUpdate = false): Promise<Batch> {
    let query = select(trx).where("batch_id", "=", batchId);
    if (forUpdate) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    if (row === undefined) throw problem("not_found");
    return row as Batch;
  }

  async function open(trx: Db, batchId: string, to: BatchStatus): Promise<Batch> {
    const batch = await find(trx, batchId, true);
    if (!BATCH_MOVES[batch.status].includes(to)) throw problem("invalid_transition", { status: 409, detail: `A payout that is ${batch.status} cannot become ${to}.` });
    return batch;
  }

  async function move(trx: Db, batch: Batch, to: BatchStatus, set: Record<string, unknown>, metadata: Record<string, string>): Promise<Batch> {
    await trx.updateTable("commission.batches").set({ status: to, ...set } as never).where("batch_id", "=", batch.batch_id).execute();
    await audit(trx, { action: `payout_${to}`, entityType: "payout_batch", entityId: batch.batch_id, fieldChanges: { status: { before: batch.status, after: to } }, metadata });
    return find(trx, batch.batch_id);
  }

  /** A payout is made only to a bank account whose passbook is verified for the details on record (OQ-83). */
  async function assertBankVerified(trx: Db, partnerId: string): Promise<void> {
    if (!(await kyc.kycGates(trx, partnerId)).bank) throw problem("bank_not_verified", { status: 409, detail: "The partner's bank account is not verified." });
  }

  const itemsOf = async (trx: Db, batchId: string): Promise<Entry[]> => {
    const rows = await trx.selectFrom("commission.items").select("entry_id").where("batch_id", "=", batchId).orderBy("entry_id").execute();
    const found: Entry[] = [];
    for (const row of rows) found.push(await entries.getEntry(trx, row.entry_id));
    return found;
  };

  const sums = async (trx: Db, batchId: string) => (await sql<Record<"commission" | "cgst" | "sgst" | "igst" | "tds" | "payable" | "gross", string>>`
    select coalesce(sum(commission_amount), 0)::numeric(12,2)::text as commission, coalesce(sum(cgst_amount), 0)::numeric(12,2)::text as cgst, coalesce(sum(sgst_amount), 0)::numeric(12,2)::text as sgst,
           coalesce(sum(igst_amount), 0)::numeric(12,2)::text as igst, coalesce(sum(tds_amount), 0)::numeric(12,2)::text as tds, coalesce(sum(payable_amount), 0)::numeric(12,2)::text as payable,
           coalesce(sum(commission_amount + cgst_amount + sgst_amount + igst_amount), 0)::numeric(12,2)::text as gross
      from commission.items join commission.entries using (entry_id) where batch_id = ${batchId}`.execute(trx)).rows[0]
    ?? { commission: "0.00", cgst: "0.00", sgst: "0.00", igst: "0.00", tds: "0.00", payable: "0.00", gross: "0.00" };

  return {
    getBatch: (trx: Db, batchId: string) => find(trx, batchId),
    itemsOf,

    async createBatch(trx: Db, createdBy: string, input: { partnerId: string; from: string; to: string }): Promise<Batch> {
      await sql`select pg_advisory_xact_lock(hashtext(${`commission.payout:${input.partnerId}`}))`.execute(trx);
      await partners.assertCanBePaid(trx, input.partnerId);
      await assertBankVerified(trx, input.partnerId);
      const waiting = await select(trx).where("partner_id", "=", input.partnerId).where("status", "in", ["draft", "approved", "failed"]).limit(1).executeTakeFirst();
      if (waiting !== undefined) throw problem("conflict", { detail: "This partner already has a payout in progress." });
      const items = await entries.unbatchedEntries(trx, input.partnerId, input.to);
      if (items.length === 0) throw problem("nothing_payable", { status: 422, detail: "Nothing is waiting to be paid for this period." });
      const from = items.reduce((first, entry) => (entry.commission_period_on < first ? entry.commission_period_on : first), input.from);
      const { batch_id: batchId } = await trx.insertInto("commission.batches").values({ partner_id: input.partnerId, period_start_on: from, period_end_on: input.to, created_by_user_id: createdBy })
        .returning("batch_id").executeTakeFirstOrThrow();
      await trx.insertInto("commission.items").values(items.map((entry) => ({ batch_id: batchId, entry_id: entry.entry_id }))).execute();
      const { payable } = await sums(trx, batchId);
      if (!isPositive(payable)) throw problem("nothing_payable", { status: 422, detail: "The deductions exceed the commission. They stay for a later payout." });
      await trx.updateTable("commission.batches").set({ total_payable_amount: payable }).where("batch_id", "=", batchId).execute();
      await audit(trx, { action: "payout_created", entityType: "payout_batch", entityId: batchId, metadata: { partner_id: input.partnerId, items: items.length } });
      return find(trx, batchId);
    },

    async approveBatch(trx: Db, approverId: string, batchId: string, company: CompanyDetails): Promise<Batch> {
      const batch = await find(trx, batchId, true);
      if (batch.status !== "draft") throw problem("invalid_transition", { status: 409, detail: `A payout that is ${batch.status} cannot be approved.` });
      if (batch.created_by_user_id === approverId) throw problem("maker_checker_violation", { status: 409, detail: "Another person must approve this payout." });
      await partners.assertCanBePaid(trx, batch.partner_id);
      await assertBankVerified(trx, batch.partner_id);
      if (company.legalName === null || company.invoicePrefix === null) throw problem("settings_incomplete", { status: 409, detail: "Set the company's legal name and the invoice prefix first." });
      const total = await sums(trx, batchId);
      if (!isPositive(total.payable)) throw problem("nothing_payable", { status: 422, detail: "The deductions exceed the commission. They stay for a later payout." });

      const today = (await sql<{ today: string }>`select (now() at time zone 'Asia/Kolkata')::date::text as today`.execute(trx)).rows[0]?.today ?? "";
      const partner = await partners.getPartner(trx, batch.partner_id);
      const person = await users.getUser(trx, partner.userId);
      const profile = await getProfileOn(trx, batch.partner_id, today);
      if (profile === undefined || person === null) throw problem("tax_profile_missing", { status: 409, detail: "The partner has no tax profile on this date." });
      const details = await kyc.getKycMasked(trx, batch.partner_id);
      const year = financialYearOf(new Date(`${today}T12:00:00+05:30`));
      const taxInvoice = profile.isGstRegistered;
      const issued = formatInvoiceNumber(company.invoicePrefix, year, await nextNumber(trx, `${taxInvoice ? "invoice" : "statement"}:${batch.partner_id}`, year));
      const number = taxInvoice ? issued : issued.replaceAll("/", "-");
      const items = await itemsOf(trx, batchId);
      const numbers = await booking.numbersOf(trx, items.flatMap((entry) => entry.policy_id ?? []));
      const { rows: taxes } = await sql<{ name: string; rate: string; amount: string }>`select t.name, t.rate::text, sum(t.amount)::text as amount from commission.items join commission.entries e using (entry_id)
        cross join lateral (values ('CGST', e.gst_rate_percent / 2, e.cgst_amount), ('SGST', e.gst_rate_percent / 2, e.sgst_amount), ('IGST', e.gst_rate_percent, e.igst_amount)) t(name, rate, amount)
        where batch_id = ${batchId} and t.amount <> 0 group by t.name, t.rate order by t.name, t.rate`.execute(trx);
      const legalName = person.organisationName ?? person.fullName;
      const snapshot = {
        schema_version: 1, legal_name: legalName, reverse_charge: company.isReverseCharge, document_kind: taxInvoice ? "tax_invoice" : "commission_statement", invoice_number: number, invoice_date: today, financial_year: year,
        supplier: { legal_name: legalName, partner_code: partner.partnerCode, gstin: profile.gstin, state_code: profile.stateCode }, recipient: { legal_name: company.legalName, gstin: company.gstin, state_code: company.stateCode },
        sac_code: company.sacCode, period: { from: batch.period_start_on, to: batch.period_end_on },
        lines: items.map((entry) => ({ entry_id: entry.entry_id, kind: entry.entry_kind, description: describe(entry, numbers), taxable_amount: entry.commission_amount })),
        commission_amount: total.commission, taxes, cgst_amount: total.cgst, sgst_amount: total.sgst, igst_amount: total.igst, tds_section: profile.tdsSection, tds_amount: total.tds, gross_amount: total.gross, payable_amount: total.payable,
        bank: { account_masked: details.bank_account_masked, ifsc_code: details.ifsc_code, account_holder_name: details.account_holder_name },
      };
      const approved = await move(trx, batch, "approved", { approved_by_user_id: approverId, total_payable_amount: total.payable, invoice_number: number, invoice_financial_year: year, invoice_snapshot: JSON.stringify(snapshot) },
        { approved_by_user_id: approverId, invoice_number: number });
      await requestInvoice(trx, batchId);
      await events.publish(trx, { name: "PayoutBatchApproved", batchId });
      return approved;
    },

    async setReference(trx: Db, batchId: string, input: { reference: string; paidOn: string }): Promise<{ batch: Batch; warnings: string[] }> {
      const batch = await open(trx, batchId, "paid");
      const { rows } = await sql<{ possible: boolean }>`select ${input.paidOn}::date between (${batch.updated_at}::timestamptz at time zone 'Asia/Kolkata')::date and (now() at time zone 'Asia/Kolkata')::date as possible`.execute(trx);
      if (rows[0]?.possible !== true) throw problem("validation_failed", { errors: { paid_on: ["Must be between the approval and today"] } });
      const elsewhere = await trx.selectFrom("commission.batches").select("batch_id").where("utr", "=", input.reference).where("partner_id", "!=", batch.partner_id).limit(1).executeTakeFirst();
      try {
        const paid = await move(trx, batch, "paid", { utr: input.reference, paid_on: input.paidOn, paid_amount: batch.total_payable_amount }, { reference: input.reference });
        await events.publish(trx, { name: "PayoutPaid", batchId, partnerId: batch.partner_id });
        return { batch: paid, warnings: elsewhere === undefined ? [] : ["reference_used_for_another_partner"] };
      } catch (error) {
        if (error instanceof DbConstraintError && error.constraintName === "uq_batches_partner_id_utr") throw problem("duplicate_reference", { status: 409, detail: "This reference is already recorded for another payout of this partner." });
        throw error;
      }
    },

    async clearReference(trx: Db, batchId: string, reason: string): Promise<Batch> {
      const batch = await find(trx, batchId, true);
      if (batch.status !== "paid" && batch.status !== "reconciled") throw problem("invalid_transition", { status: 409, detail: "This payout has no reference." });
      return move(trx, batch, "approved", { utr: null, paid_on: null, paid_amount: null, payment_mode: null }, { reason, reference: batch.utr ?? "" });
    },

    async cancelBatch(trx: Db, batchId: string, reason: string): Promise<Batch> {
      const batch = await open(trx, batchId, "cancelled");
      await trx.deleteFrom("commission.items").where("batch_id", "=", batchId).execute();
      return move(trx, batch, "cancelled", {}, { reason });
    },

    async listBatches(trx: Db, query: { partner?: string; status?: string; before?: string; limit: number }): Promise<Batch[]> {
      let rows = select(trx);
      if (query.partner !== undefined) rows = rows.where("partner_id", "=", query.partner);
      if (query.status !== undefined) rows = rows.where("status", "=", query.status);
      if (query.before !== undefined) rows = rows.where("batch_id", "<", query.before);
      return (await rows.orderBy("batch_id", "desc").limit(query.limit).execute()) as Batch[];
    },
  };
}
