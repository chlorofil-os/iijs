/**
 * COM-01 tax-rates (specs/18 "## COM-01"): every statutory rate, section and threshold of commission as dated rows that
 * finance enters. Nothing is seeded and no value is in code. A missing row is the caller's error, never a zero rate.
 */
import { sql } from "kysely";
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, requireModule, stepUpFor } from "../../platform/authz/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { isoDate, money, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";

/** A percentage from 0 to 100 with at most three decimals, as text. */
export const percent = z.string().regex(/^(100(\.0{1,3})?|\d{1,2}(\.\d{1,3})?)$/, "Expected a percentage like 12.5");
export const TAX_CATEGORIES = ["individual", "company", "huf", "other"] as const;
export const PAN_STATUSES = ["valid", "invalid", "missing"] as const;
export type GstComponent = "cgst" | "sgst" | "igst";

export interface TaxRate {
  taxRateId: string;
  ratePercent: string;
  annualThresholdAmount: string | null;
  isCatchUpOnCrossing: boolean;
}

const lookup = (trx: Db, on: string) => trx.selectFrom("commission.tax_rates")
  .select(["tax_rate_id", "rate_percent", "annual_threshold_amount", "is_catch_up_on_threshold"]).where(sql<boolean>`valid_during @> ${on}::date`);
const toRate = (row: Awaited<ReturnType<ReturnType<typeof lookup>["executeTakeFirst"]>>): TaxRate | undefined => row && {
  taxRateId: row.tax_rate_id, ratePercent: row.rate_percent, annualThresholdAmount: row.annual_threshold_amount, isCatchUpOnCrossing: row.is_catch_up_on_threshold };

export const findTdsRate = async (trx: Db, q: { section: string; category: string; panStatus: string; on: string }) => toRate(await lookup(trx, q.on)
  .where("tax_kind", "=", "tds").where("tax_section", "=", q.section).where("tax_category", "=", q.category).where("pan_status", "=", q.panStatus).executeTakeFirst());
export const findGstRate = async (trx: Db, q: { component: GstComponent; on: string }) => toRate(await lookup(trx, q.on)
  .where("tax_kind", "=", "commission_gst").where("gst_component", "=", q.component).executeTakeFirst());
export const sectionExists = async (trx: Db, section: string, on: string): Promise<boolean> =>
  (await lookup(trx, on).where("tax_kind", "=", "tds").where("tax_section", "=", section).limit(1).executeTakeFirst()) !== undefined;

const addBody = z.discriminatedUnion("tax_kind", [
  z.strictObject({ tax_kind: z.literal("tds"), tax_section: z.string().trim().min(1).max(40).regex(/^[^-]/), tax_category: z.enum(TAX_CATEGORIES), pan_status: z.enum(PAN_STATUSES),
    rate_percent: percent, annual_threshold_amount: money.nullable(), is_catch_up_on_threshold: z.boolean().default(true), valid_from: isoDate }),
  z.strictObject({ tax_kind: z.literal("commission_gst"), gst_component: z.enum(["cgst", "sgst", "igst"]), rate_percent: percent, valid_from: isoDate }),
]);
const closeBody = z.strictObject({ valid_to: isoDate });

/** Closes the open row of the same key at the new start and adds the new one, so a key has one rate on every date. */
async function addRate(trx: Db, body: z.output<typeof addBody>): Promise<string> {
  const key = body.tax_kind === "tds" ? { tax_section: body.tax_section, tax_category: body.tax_category, pan_status: body.pan_status, gst_component: "-" }
    : { tax_section: "-", tax_category: "-", pan_status: "-", gst_component: body.gst_component };
  let open = trx.updateTable("commission.tax_rates").set({ valid_during: sql`daterange(lower(valid_during), ${body.valid_from}::date)` })
    .where("tax_kind", "=", body.tax_kind).where(sql<boolean>`upper_inf(valid_during) and lower(valid_during) < ${body.valid_from}::date`);
  for (const [column, value] of Object.entries(key)) open = open.where(column as "tax_section", "=", value);
  await open.execute();
  try {
    const row = await trx.insertInto("commission.tax_rates").values({ tax_kind: body.tax_kind, ...key, rate_percent: body.rate_percent,
      annual_threshold_amount: body.tax_kind === "tds" ? body.annual_threshold_amount : null, is_catch_up_on_threshold: body.tax_kind === "tds" && body.is_catch_up_on_threshold,
      valid_during: sql`daterange(${body.valid_from}::date, null)` }).returning("tax_rate_id").executeTakeFirstOrThrow();
    await audit(trx, { action: "tax_rate_added", entityType: "tax_rate", entityId: row.tax_rate_id, metadata: { ...body } });
    return row.tax_rate_id;
  } catch (error) {
    if (error instanceof DbConstraintError && error.constraintName === "ex_tax_rates_no_overlap") throw problem("rate_overlap", { status: 409, detail: "A rate for this key already covers that date." });
    throw error;
  }
}

const list = (trx: Db) => trx.selectFrom("commission.tax_rates").select(["tax_rate_id", "tax_kind", "tax_section", "tax_category", "pan_status", "gst_component", "rate_percent",
  "annual_threshold_amount", "is_catch_up_on_threshold", sql<string>`lower(valid_during)::text`.as("valid_from"), sql<string | null>`upper(valid_during)::text`.as("valid_to")])
  .orderBy("tax_kind").orderBy("tax_section").orderBy("tax_category").orderBy("pan_status").orderBy("gst_component").orderBy(sql`lower(valid_during)`, "desc").execute();

export function taxRateRoutes(db: Database): Route[] {
  return [
    route({ method: "GET", path: "/tax-rates", access: accessFor("GET", "/tax-rates"),
      handler: ({ request }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "commissions");
        return { data: await list(trx) };
      }) }),
    route({ method: "POST", path: "/tax-rates", access: accessFor("POST", "/tax-rates"), stepUp: stepUpFor("POST", "/tax-rates"), body: addBody,
      handler: async ({ request, reply, body }) => {
        const id = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "commissions");
          return addRate(trx, body);
        });
        void reply.code(201);
        return { tax_rate_id: id };
      } }),
    route({ method: "POST", path: "/tax-rates/:id/close", access: accessFor("POST", "/tax-rates/:id/close"), body: closeBody,
      handler: ({ request, params, body }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "commissions");
        const id = z.uuid().safeParse(params["id"]);
        if (!id.success) throw problem("not_found");
        const closed = await trx.updateTable("commission.tax_rates").set({ valid_during: sql`daterange(lower(valid_during), ${body.valid_to}::date)` })
          .where("tax_rate_id", "=", id.data).where(sql<boolean>`upper_inf(valid_during) and lower(valid_during) < ${body.valid_to}::date`).executeTakeFirst();
        if (closed.numUpdatedRows === 0n) throw problem("conflict", { detail: "Only an open rate can be closed, after its start." });
        await audit(trx, { action: "tax_rate_closed", entityType: "tax_rate", entityId: id.data, metadata: { valid_to: body.valid_to } });
        return { tax_rate_id: id.data, valid_to: body.valid_to };
      }) }),
  ];
}
