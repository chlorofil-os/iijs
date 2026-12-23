/**
 * COM-06 statements (specs/18 "## COM-06"): what finance and partners take out of the ledger: the statement of a partner, the
 * document of an approved payout and the worksheet of a payout. The document is drawn from the frozen snapshot alone, in a job
 * that names the batch only, so the same payout prints the same page for ever and no name waits in the queue.
 */
import { sql } from "kysely";
import { z } from "zod";
import type { Partners } from "../../partners/partners/index.js";
import { partnerIdOf } from "../../partners/partners/index.js";
import type { DataExporter } from "../../iam/privacy/index.js";
import type { Users } from "../../iam/users/index.js";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, principalOf, requireModule } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Documents } from "../../platform/documents/index.js";
import { isoDate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { deadLetterOf, type Jobs } from "../../platform/jobs/index.js";
import type { InvoiceSnapshot, Pdf } from "../../platform/pdf/index.js";
import { type ColumnDef, tableFile } from "../../platform/tabular/index.js";
import type { Booking } from "../../policies/booking/index.js";
import { BOUNCED, type Entries } from "../entries/index.js";
import type { Payouts } from "../payouts/index.js";

const MAX_STATEMENT_ENTRIES = 20_000;
/** The start of the statement in a user's data export: before any commission period the system can hold. */
const EXPORT_FROM = "2000-01-01";
const COLUMNS: ColumnDef[] = [
  { key: "posted_on", header: "Posted on", kind: "date" }, { key: "commission_period_on", header: "Period", kind: "date" }, { key: "entry_kind", header: "Entry" }, { key: "insurer_policy_number", header: "Policy number" },
  { key: "settlement_method", header: "Settled by" }, { key: "commission_amount", header: "Commission", kind: "money" }, { key: "gst_amount", header: "GST", kind: "money" }, { key: "tds_amount", header: "TDS", kind: "money" },
  { key: "payable_amount", header: "Payable", kind: "money" },
];
const WORKSHEET: ColumnDef[] = [
  { key: "serial", header: "Sl. no.", kind: "integer" }, { key: "reporting_on", header: "Date", kind: "date" }, { key: "vehicle_registration_number", header: "Registration number" }, { key: "insured", header: "Insured" },
  { key: "vehicle_model", header: "Model" }, { key: "plan", header: "Plan" }, { key: "own_damage_base_amount", header: "OD premium", kind: "money" }, { key: "third_party_base_amount", header: "TP premium", kind: "money" },
  { key: "net_premium_base_amount", header: "Net premium", kind: "money" }, { key: "insurer_policy_number", header: "Policy number" }, { key: "entry_kind", header: "Entry" }, { key: "commission_amount", header: "Commission", kind: "money" },
  { key: "gst_amount", header: "GST", kind: "money" }, { key: "tds_amount", header: "TDS", kind: "money" }, { key: "payable_amount", header: "Net payout", kind: "money" },
];
/** An entry that owes a bounced payout again: money still due, and no new commission. */
const BOUNCED_AGAIN = sql`coalesce(entry_reason, '') like ${`${BOUNCED}%`}`;
const PLANS: Readonly<Record<string, string>> = { comprehensive: "COMP", liability_only: "SATP", own_damage_only: "SAOD" };

export interface StatementsDeps {
  db: Database;
  jobs: Jobs;
  documents: Documents;
  pdf: Pick<Pdf, "render">;
  entries: Entries;
  payouts: Payouts;
  partners: Partners;
  users: Users;
  booking: Booking;
}

interface StoredInvoice {
  document_kind: InvoiceSnapshot["document_kind"];
  invoice_number: string;
  invoice_date: string;
  financial_year: string;
  reverse_charge: boolean;
  supplier: { legal_name: string; gstin: string | null; state_code: string };
  recipient: { legal_name: string; gstin: string | null; state_code: string };
  sac_code: string;
  period: { from: string; to: string };
  lines: { description: string; taxable_amount: string }[];
  taxes?: InvoiceSnapshot["taxes"];
  commission_amount: string;
  gross_amount: string;
  tds_section: string;
  tds_amount: string;
  payable_amount: string;
}

/** The page of a frozen payout. Everything on it comes from the snapshot. */
export function invoicePage(stored: StoredInvoice): InvoiceSnapshot {
  const party = ({ legal_name, gstin, state_code }: StoredInvoice["supplier"]) => ({ legal_name, state_code, ...(gstin === null ? {} : { gstin }) });
  return {
    invoice_number: stored.invoice_number, invoice_date: stored.invoice_date, financial_year: stored.financial_year, document_kind: stored.document_kind, supplier: party(stored.supplier), recipient: party(stored.recipient),
    place_of_supply_state_code: stored.recipient.state_code, sac_code: stored.sac_code, is_reverse_charge: stored.reverse_charge, period: stored.period,
    lines: stored.lines.map(({ description, taxable_amount }) => ({ description, taxable_amount })), taxable_amount: stored.commission_amount, taxes: stored.taxes ?? [], total_amount: stored.gross_amount,
    deduction: { section: stored.tds_section, amount: stored.tds_amount, payable_amount: stored.payable_amount },
  };
}

export type Statements = ReturnType<typeof createStatements>;

/** Built in both process roles, before `jobs.start()`: the web node queues, the worker draws. */
export function createStatements(deps: StatementsDeps) {
  const { db, jobs, documents, pdf, entries, payouts, partners, users, booking } = deps;
  documents.registerOwnerPolicy("batch", {
    canUpload: async () => false,
    canRead: async (p) => p.roles.some((role) => role === "finance" || role === "super_admin" || role === "partner"),
    canVerify: async () => false,
  });

  const queue = jobs.defineQueue<{ batchId: string }>({
    name: "commission.invoice", schema: z.object({ batchId: z.uuid() }).strict(), retryLimit: 3, retryBackoff: true, exclusive: true, deadLetter: deadLetterOf("commission.invoice"),
    async handler({ batchId }, ctx) {
      const found = await ctx.withTransaction(async (trx) => ((await documents.current(trx, { batchId }, "invoice")) ? undefined : payouts.getBatch(trx, batchId)));
      if (found === undefined) return;
      if (found.invoice_snapshot === null || found.approved_by_user_id === null) throw new Error("a payout without a frozen document cannot be printed");
      const bytes = await pdf.render({ template: "invoice", data: invoicePage(found.invoice_snapshot as unknown as StoredInvoice), locale: "en" });
      const approver = found.approved_by_user_id;
      await ctx.withTransaction(async (trx) => {
        if (await documents.current(trx, { batchId }, "invoice")) return;
        await documents.storeGenerated(trx, { batchId }, "invoice", { bytes, mediaType: "application/pdf" }, approver);
      });
    },
  });
  const requestInvoice = async (trx: Db, batchId: string): Promise<void> => void (await jobs.enqueue(trx, queue, { batchId }, { singletonKey: batchId }));

  /** Sums come from the database; `outstanding` is everything not yet paid, whatever its period. */
  async function buildStatement(trx: Db, partnerId: string, from: string, to: string) {
    const partner = await partners.getPartner(trx, partnerId);
    const person = await users.getUser(trx, partner.userId);
    const { rows: totals } = await sql<Record<string, string>>`select
        coalesce(sum(commission_amount) filter (where settlement_method = 'payout' and not ${BOUNCED_AGAIN}), 0)::numeric(14,2)::text as commission_amount,
        coalesce(sum(cgst_amount + sgst_amount + igst_amount) filter (where settlement_method = 'payout' and not ${BOUNCED_AGAIN}), 0)::numeric(14,2)::text as gst_amount,
        coalesce(sum(tds_amount) filter (where settlement_method = 'payout' and not ${BOUNCED_AGAIN}), 0)::numeric(14,2)::text as tds_amount,
        coalesce(sum(payable_amount) filter (where settlement_method = 'payout' and not ${BOUNCED_AGAIN}), 0)::numeric(14,2)::text as payable_amount,
        coalesce(sum(commission_amount) filter (where settlement_method = 'cut_and_pay'), 0)::numeric(14,2)::text as cut_and_pay_commission_amount,
        coalesce(sum(payable_amount) filter (where ${BOUNCED_AGAIN}), 0)::numeric(14,2)::text as owed_again_amount,
        (select coalesce(sum(b.paid_amount), 0)::numeric(14,2)::text from commission.batches b where b.partner_id = ${partnerId} and b.status in ('paid', 'reconciled') and b.paid_on between ${from}::date and ${to}::date) as paid_amount,
        (select coalesce(sum(w.payable_amount), 0)::numeric(14,2)::text from commission.entries w where w.partner_id = ${partnerId} and w.settlement_method = 'payout' and not exists
          (select 1 from commission.items i join commission.batches b using (batch_id) where i.entry_id = w.entry_id and b.status in ('paid', 'reconciled', 'reversed'))) as outstanding_amount
      from commission.entries where partner_id = ${partnerId} and commission_period_on between ${from}::date and ${to}::date`.execute(trx);
    const lines = await entries.entriesBetween(trx, partnerId, from, to, MAX_STATEMENT_ENTRIES + 1);
    if (lines.length > MAX_STATEMENT_ENTRIES) throw problem("validation_failed", { errors: { to: ["Choose a shorter period"] } });
    const numbers = await booking.numbersOf(trx, lines.flatMap((line) => line.policy_id ?? []));
    const payments = (await payouts.listBatches(trx, { partner: partnerId, limit: 1000 })).filter((batch) => batch.paid_on !== null && batch.paid_on >= from && batch.paid_on <= to);
    return {
      partner: { partner_id: partnerId, partner_code: partner.partnerCode, full_name: person?.fullName ?? null }, period: { from, to }, totals: totals[0] ?? {},
      entries: lines.map((line) => ({ entry_id: line.entry_id, posted_on: line.posted_on, commission_period_on: line.commission_period_on, entry_kind: line.entry_reason?.startsWith(BOUNCED) === true ? "owed_again" : line.entry_kind, settlement_method: line.settlement_method,
        insurer_policy_number: line.policy_id === null ? null : (numbers.get(line.policy_id) ?? null), commission_amount: line.commission_amount, gst_amount: line.gst_amount, tds_amount: line.tds_amount, payable_amount: line.payable_amount })),
      payments: payments.map((batch) => ({ batch_id: batch.batch_id, paid_on: batch.paid_on, reference: batch.utr, invoice_number: batch.invoice_number, paid_amount: batch.paid_amount, status: batch.status })),
    };
  }

  async function worksheet(trx: Db, batchId: string) {
    const rows: Record<string, unknown>[] = [];
    for (const entry of await payouts.itemsOf(trx, batchId)) {
      const policy = entry.policy_id === null ? undefined : await booking.getPolicy(trx, entry.policy_id);
      const holder = policy === undefined ? undefined : await booking.holderOf(trx, policy);
      const [line] = await entries.withGst(trx, [entry]);
      rows.push({ ...policy, ...line, serial: rows.length + 1, reporting_on: policy?.reporting_on ?? entry.commission_period_on, insured: holder?.full_name, plan: policy?.cover_type == null ? "" : PLANS[policy.cover_type] });
    }
    return rows;
  }

  const period = z.object({ from: isoDate, to: isoDate, format: z.enum(["json", "xlsx", "csv"]).default("json") }).refine((value) => value.to >= value.from, { path: ["to"], message: "Must not be before the start" });
  const routes: Route[] = [
    route({ method: "GET", path: "/partners/:id/statement", access: accessFor("GET", "/partners/:id/statement"), query: period,
      handler: async ({ request, params, query, reply }) => {
        const principal = principalOf(request);
        const id = partnerIdOf(principal, params["id"]);
        const statement = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "commissions");
          const built = await buildStatement(trx, id, query.from, query.to);
          if (query.format !== "json") await audit(trx, { action: "statement_exported", entityType: "partner", entityId: id, metadata: { from: query.from, to: query.to, rows: built.entries.length } });
          return built;
        });
        void reply.header("Cache-Control", "private, no-store");
        if (query.format === "json") return statement;
        const file = await tableFile(query.format, COLUMNS, statement.entries);
        void reply.type(file.mediaType).header("Content-Disposition", `attachment; filename="Statement ${statement.partner.partner_code} ${query.from} ${query.to}.${query.format}"`);
        return file.bytes;
      } }),
    route({ method: "GET", path: "/payout-batches/:id/invoice", access: accessFor("GET", "/payout-batches/:id/invoice"),
      handler: async ({ request, params, reply }) => {
        const principal = principalOf(request);
        const id = z.uuid().safeParse(params["id"]);
        if (!id.success) throw problem("not_found");
        const documentId = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "payouts");
          const batch = await payouts.getBatch(trx, id.data);
          if (batch.invoice_number === null) throw problem("conflict", { detail: "The document exists once the payout is approved." });
          const file = await documents.current(trx, { batchId: id.data }, "invoice");
          if (file) return file.document_id;
          const state = await jobs.latestState(trx, queue, id.data);
          if (state === "failed") throw problem("pdf_failed", { status: 409, detail: "The document could not be made. Contact support." });
          if (state !== "pending") await requestInvoice(trx, id.data);
          return undefined;
        });
        void reply.header("Cache-Control", "private, no-store");
        if (documentId === undefined) {
          void reply.code(202).header("Retry-After", "2");
          return { status: "rendering" };
        }
        return documents.signedDownload(principal, documentId);
      } }),
  ];
  /**
   * IAM-10 `DataExporter` (doc 14 §6; specs/16 "## IAM-10" behaviour 4): the statement of the user's partner over its
   * whole history, read as the system actor; empty when the user is no partner. (confirm: "statements" in the export is
   * the one statement from the first possible day to today (IST); a book over the statement's entry cap fails the export)
   */
  const exporter: DataExporter = {
    name: "statement",
    export: (userId) => db.withTransaction({ kind: "system" }, async (trx) => {
      const partner = await partners.findByUser(trx, userId);
      if (partner === undefined) return {};
      const { rows } = await sql<{ today: string }>`select (now() at time zone 'Asia/Kolkata')::date::text as today`.execute(trx);
      return buildStatement(trx, partner.partnerId, EXPORT_FROM, rows[0]?.today ?? "");
    }),
  };

  return { requestInvoice, buildStatement, worksheet, worksheetColumns: WORKSHEET, routes, queue, exporter };
}
