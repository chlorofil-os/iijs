/** COM-05 the routes of doc 06 §7 for payouts. Approving, and recording or clearing a reference, ask for a fresh confirmation of who is there. */
import { z } from "zod";
import { accessFor, actorOf, principalOf, requireModule, stepUpFor } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { filterShape, filtersOf, formatInstant, isoDate, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { audit } from "../../platform/audit/index.js";
import { type ColumnDef, tableFile } from "../../platform/tabular/index.js";
import type { Partners } from "../../partners/partners/index.js";
import type { Batch, CompanyDetails, Payouts } from "./service.js";

const createBody = z.strictObject({ partner_id: z.uuid(), period_from: isoDate, period_to: isoDate }).refine((value) => value.period_to >= value.period_from, { path: ["period_to"], message: "Must not be before the start" });
const referenceBody = z.strictObject({ reference: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9 ./_-]{2,63}$/, "3 to 64 letters, digits, spaces, dots, slashes or hyphens"), paid_on: isoDate });
const reasonBody = z.strictObject({ reason: z.string().trim().min(1).max(500) });
const STATUSES = ["draft", "approved", "paid", "reconciled", "failed", "reversed", "cancelled"] as const;
const idOf = (value: string | undefined): string => {
  const id = z.uuid().safeParse(value);
  if (!id.success) throw problem("not_found");
  return id.data;
};
const json = ({ invoice_snapshot: _snapshot, utr, paid_amount: _amount, payment_mode: _mode, ...batch }: Batch, partnerCode: string | undefined) => ({ ...batch, reference: utr, partner_code: partnerCode ?? null, created_at: formatInstant(new Date(batch.created_at)), updated_at: formatInstant(new Date(batch.updated_at)) });

/** `worksheet` is the table finance works from, made by COM-06. */
export interface PayoutRoutesDeps {
  db: Database;
  payouts: Payouts;
  partners: Partners;
  company: () => Promise<CompanyDetails>;
  worksheet: { columns: ColumnDef[]; rows: (trx: Db, batchId: string) => Promise<Record<string, unknown>[]> };
}

export function payoutRoutes({ db, payouts, partners, company, worksheet }: PayoutRoutesDeps): Route[] {
  const answer = async (trx: Db, batch: Batch) => json(batch, (await partners.codesOf(trx, [batch.partner_id])).get(batch.partner_id));
  return [
    route({ method: "GET", path: "/payout-batches", access: accessFor("GET", "/payout-batches"), query: z.object({ ...pageShape, ...filterShape({ partner: z.uuid(), status: z.enum(STATUSES) }) }),
      handler: ({ request, query }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "payouts");
        const page = pageOf(query);
        const { partner, status } = filtersOf(query);
        const before = page.after === undefined ? undefined : z.uuid().safeParse(page.after.id);
        if (before?.success === false) throw problem("bad_request");
        const rows = await payouts.listBatches(trx, { limit: page.limit, ...(partner === undefined ? {} : { partner }), ...(status === undefined ? {} : { status }), ...(before === undefined ? {} : { before: before.data }) });
        const result = paginate(rows, page, (row) => ({ id: row.batch_id }));
        const codes = await partners.codesOf(trx, result.data.map((row) => row.partner_id));
        return { data: result.data.map((row) => json(row, codes.get(row.partner_id))), meta: result.meta };
      }) }),
    route({ method: "POST", path: "/payout-batches", access: accessFor("POST", "/payout-batches"), body: createBody,
      handler: async ({ request, reply, body }) => {
        const batch = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "payouts");
          return answer(trx, await payouts.createBatch(trx, principalOf(request).userId, { partnerId: body.partner_id, from: body.period_from, to: body.period_to }));
        });
        void reply.code(201);
        return batch;
      } }),
    route({ method: "GET", path: "/payout-batches/:id", access: accessFor("GET", "/payout-batches/:id"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "payouts");
        const batch = await payouts.getBatch(trx, idOf(params["id"]));
        return { ...(await answer(trx, batch)), invoice: batch.invoice_snapshot, items: await payouts.itemsOf(trx, batch.batch_id) };
      }) }),
    route({ method: "POST", path: "/payout-batches/:id/approve", access: accessFor("POST", "/payout-batches/:id/approve"), stepUp: stepUpFor("POST", "/payout-batches/:id/approve"),
      handler: async ({ request, params }) => {
        const details = await company();
        return db.withTransaction({ kind: "system" }, async (trx) => {
          await requireModule(trx, "payouts");
          return answer(trx, await payouts.approveBatch(trx, principalOf(request).userId, idOf(params["id"]), details));
        });
      } }),
    route({ method: "POST", path: "/payout-batches/:id/reference", access: accessFor("POST", "/payout-batches/:id/reference"), stepUp: stepUpFor("POST", "/payout-batches/:id/reference"), body: referenceBody,
      handler: ({ request, params, body }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "payouts");
        const { batch, warnings } = await payouts.setReference(trx, idOf(params["id"]), { reference: body.reference, paidOn: body.paid_on });
        return { ...(await answer(trx, batch)), warnings };
      }) }),
    route({ method: "POST", path: "/payout-batches/:id/clear-reference", access: accessFor("POST", "/payout-batches/:id/clear-reference"), stepUp: stepUpFor("POST", "/payout-batches/:id/clear-reference"), body: reasonBody,
      handler: ({ request, params, body }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "payouts");
        return answer(trx, await payouts.clearReference(trx, idOf(params["id"]), body.reason));
      }) }),
    route({ method: "POST", path: "/payout-batches/:id/cancel", access: accessFor("POST", "/payout-batches/:id/cancel"), body: reasonBody,
      handler: ({ request, params, body }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "payouts");
        return answer(trx, await payouts.cancelBatch(trx, idOf(params["id"]), body.reason));
      }) }),
    route({ method: "GET", path: "/payout-batches/:id/export", access: accessFor("GET", "/payout-batches/:id/export"),
      query: z.object({ format: z.enum(["xlsx", "csv"]).default("xlsx") }),
      handler: async ({ request, params, query, reply }) => {
        const id = idOf(params["id"]);
        void reply.header("Cache-Control", "no-store");
        const { rows, batch } = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "payouts");
          await audit(trx, { action: "payout_exported", entityType: "payout_batch", entityId: id, metadata: { format: query.format } });
          return { batch: await payouts.getBatch(trx, id), rows: await worksheet.rows(trx, id) };
        });
        const file = await tableFile(query.format, worksheet.columns, rows);
        void reply.type(file.mediaType).header("Content-Disposition", `attachment; filename="Payout_Report ${batch.period_start_on} ${batch.period_end_on}.${query.format}"`);
        return file.bytes;
      } }),
  ];
}
