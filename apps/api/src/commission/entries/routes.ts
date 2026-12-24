/** COM-04 the routes of doc 06 §7: the ledger, an adjustment and a forced recompute; what cut and pay left owing (with the partner code), and a receivable settled. */
import { z } from "zod";
import { accessFor, actorOf, isStaff, principalOf, requireModule } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { filterShape, filtersOf, formatInstant, isoDate, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { BOUNCED, RECOVERY } from "./service.js";
import type { CompanyTax, Entries, Recoverable } from "./service.js";

const listQuery = z.object({ ...pageShape, ...filterShape({ partner: z.uuid(), policy: z.uuid(), kind: z.enum(["accrual", "no_rule", "reversal", "adjustment"]),
  state: z.enum(["unbatched", "in_batch", "paid", "reversed"]), fy: z.string().regex(/^\d{4}-\d{2}$/) }) });
const adjustmentBody = z.strictObject({ partner_id: z.uuid(), reason: z.string().trim().min(1).max(500).refine((value) => !value.startsWith(BOUNCED) && !value.startsWith(RECOVERY), "Reserved"),
  amount: z.string().regex(/^-?(0|[1-9]\d{0,9})\.\d{2}$/, "Expected an amount like -250.00").refine((value) => !/^-?0\.00$/.test(value), "Must not be zero") });

const recoverablesQuery = z.object({ ...pageShape, ...filterShape({ partner: z.uuid() }) });
const settleBody = z.strictObject({ settled_on: isoDate, reference: z.string().trim().min(1).max(100) });

/** A recoverable as answered: with the partner code it is recognised by, and its instant in UTC. */
function recoverableOut(row: Recoverable, partnerCode: string) {
  return { ...row, partner_code: partnerCode, created_at: formatInstant(new Date(row.created_at)) };
}

/** The partner code and policy number of each row, so a ledger line can be recognised. */
export type Describe = (trx: Db, rows: readonly { partner_id: string; policy_id: string | null }[]) => Promise<(row: { partner_id: string; policy_id: string | null }) => { partner_code: string; insurer_policy_number: string | null }>;

export function entryRoutes({ db, entries, company, describe }: { db: Database; entries: Entries; company: () => Promise<CompanyTax>; describe: Describe }): Route[] {
  return [
    route({ method: "GET", path: "/commission-entries", access: accessFor("GET", "/commission-entries"), query: listQuery,
      handler: ({ request, query }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "commissions");
        const page = pageOf(query);
        const filters = Object.fromEntries(Object.entries(filtersOf(query)).filter(([, value]) => value !== undefined));
        const before = page.after === undefined ? undefined : z.uuid().safeParse(page.after.id);
        if (before?.success === false) throw problem("bad_request");
        const rows = await entries.listEntries(trx, { ...filters, limit: page.limit, ...(before === undefined ? {} : { before: before.data }) });
        const staff = isStaff(principalOf(request));
        const result = paginate(rows, page, (row) => ({ id: row.entry_id }));
        const names = await describe(trx, result.data);
        return { data: result.data.map((row) => ({ ...row, ...names(row), entry_reason: staff ? row.entry_reason : null, created_at: formatInstant(new Date(row.created_at)) })), meta: result.meta };
      }) }),
    route({ method: "POST", path: "/commission-entries/adjustments", access: accessFor("POST", "/commission-entries/adjustments"), body: adjustmentBody,
      handler: async ({ request, reply, body }) => {
        const tax = await company();
        const entry = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "commissions");
          return entries.postAdjustment(trx, principalOf(request).userId, { partnerId: body.partner_id, amount: body.amount, reason: body.reason }, tax);
        });
        void reply.code(201);
        return entry;
      } }),
    route({ method: "GET", path: "/commission-recoverables", access: accessFor("GET", "/commission-recoverables"), query: recoverablesQuery,
      handler: ({ request, query }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "commissions");
        const page = pageOf(query);
        const { partner } = filtersOf(query);
        const before = page.after === undefined ? undefined : z.uuid().safeParse(page.after.id);
        if (before?.success === false) throw problem("bad_request");
        const rows = await entries.listRecoverables(trx, { ...(partner === undefined ? {} : { partner }), limit: page.limit, ...(before === undefined ? {} : { before: before.data }) });
        const result = paginate(rows, page, (row) => ({ id: row.recoverable_id }));
        const names = await describe(trx, result.data.map((row) => ({ partner_id: row.partner_id, policy_id: null })));
        return { data: result.data.map((row) => recoverableOut(row, names({ partner_id: row.partner_id, policy_id: null }).partner_code)), meta: result.meta };
      }) }),
    route({ method: "POST", path: "/commission-recoverables/:id/settle", access: accessFor("POST", "/commission-recoverables/:id/settle"), body: settleBody,
      handler: ({ request, params, body }) => {
        const id = z.uuid().safeParse(params["id"]);
        if (!id.success) throw problem("not_found");
        return db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "commissions");
          const settled = await entries.settleReceivable(trx, principalOf(request).userId, { recoverableId: id.data, settledOn: body.settled_on, reference: body.reference });
          const who = { partner_id: settled.partner_id, policy_id: null };
          return recoverableOut(settled, (await describe(trx, [who]))(who).partner_code);
        });
      } }),
    route({ method: "POST", path: "/commission-entries/:id/recompute", access: accessFor("POST", "/commission-entries/:id/recompute"),
      handler: async ({ request, params }) => {
        const id = z.uuid().safeParse(params["id"]);
        if (!id.success) throw problem("not_found");
        const tax = await company();
        return db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "commissions");
          const { policy_id: policyId } = await entries.getEntry(trx, id.data);
          if (policyId === null) throw problem("conflict", { detail: "An adjustment has no policy to recompute from." });
          return { result: await entries.settlePolicy(trx, policyId, tax, "recomputed", "force") };
        });
      } }),
  ];
}
