/** PRT-03 tax-profiles (specs/18 "## PRT-03"): the dated tax facts of a partner that decide TDS and GST. Written by finance only. */
import { sql } from "kysely";
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, principalOf, requireModule } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { isoDate, money, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { partnerIdOf, type Partners } from "../partners/index.js";

export interface TaxProfile {
  taxCategory: string;
  panStatus: string;
  tdsSection: string;
  isGstRegistered: boolean;
  gstin: string | null;
  stateCode: string;
  lowerDeduction: { ratePercent: string; limitAmount: string; validFrom: string; validTo: string } | null;
}

/** COM-01's check that a section has a TDS rate on a date, handed in because commission is the higher module. */
export type SectionExists = (trx: Db, section: string, on: string) => Promise<boolean>;

const CHECK_CODE = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The last character of a GSTIN proves the other fourteen (weights 1 and 2, base 36). */
export function gstinIsSound(gstin: string): boolean {
  let sum = 0;
  for (let index = 0; index < 14; index += 1) {
    const product = CHECK_CODE.indexOf(gstin.charAt(index)) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return gstin.length === 15 && CHECK_CODE.charAt((36 - (sum % 36)) % 36) === gstin.charAt(14);
}

/** The Indian tax year (April to March) of a date, by its first calendar year. */
const taxYearOf = (date: string): number => Number(date.slice(0, 4)) - (date.slice(5, 7) < "04" ? 1 : 0);

const body = z.strictObject({
  valid_from: isoDate, tax_category: z.enum(["individual", "company", "huf", "other"]), pan_status: z.enum(["valid", "invalid", "missing"]), tds_section: z.string().trim().min(1).max(40),
  state_code: z.string().regex(/^[0-9]{2}$/, "Expected the two-digit GST state code"), is_gst_registered: z.boolean(),
  gstin: z.string().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, "Not a GSTIN").nullable().optional(),
  lower_deduction: z.strictObject({ certificate_number: z.string().trim().min(1).max(50), rate_percent: z.string().regex(/^(100(\.0{1,3})?|\d{1,2}(\.\d{1,3})?)$/), valid_from: isoDate, valid_to: isoDate,
    limit_amount: money }).nullable().optional(),
}).superRefine((value, ctx) => {
  const bad = (path: string[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (value.is_gst_registered !== (value.gstin != null)) bad(["gstin"], value.is_gst_registered ? "Required for a registered partner" : "Only a registered partner has one");
  if (value.gstin != null && !gstinIsSound(value.gstin)) bad(["gstin"], "The check character does not match");
  if (value.gstin != null && value.gstin.slice(0, 2) !== value.state_code) bad(["state_code"], "Differs from the state in the GSTIN");
  const lower = value.lower_deduction;
  if (lower != null && (lower.valid_to < lower.valid_from || taxYearOf(lower.valid_from) !== taxYearOf(lower.valid_to))) bad(["lower_deduction", "valid_to"], "Must lie within one tax year");
  if (lower?.limit_amount === "0.00") bad(["lower_deduction", "limit_amount"], "Must be above zero");
});

const COLUMNS = ["tax_profile_id", "tax_category", "pan_status", "tds_section", "is_gst_registered", "gstin", "state_code", "lower_deduction_certificate_number", "lower_deduction_rate_percent",
  "lower_deduction_limit_amount"] as const;
const select = (trx: Db, partnerId: string) => trx.selectFrom("partners.tax_profiles").select([...COLUMNS, sql<string>`lower(valid_during)::text`.as("valid_from"), sql<string | null>`upper(valid_during)::text`.as("valid_to"),
  sql<string | null>`lower(lower_deduction_valid_during)::text`.as("lower_deduction_valid_from"), sql<string | null>`(upper(lower_deduction_valid_during) - 1)::text`.as("lower_deduction_valid_to")])
  .where("partner_id", "=", partnerId);

/** The profile in force on a date; undefined when there is none, which stops a posting rather than guess. */
export async function getProfileOn(trx: Db, partnerId: string, date: string): Promise<TaxProfile | undefined> {
  const row = await select(trx, partnerId).where(sql<boolean>`valid_during @> ${date}::date`).executeTakeFirst();
  return row && { taxCategory: row.tax_category, panStatus: row.pan_status, tdsSection: row.tds_section, isGstRegistered: row.is_gst_registered, gstin: row.gstin, stateCode: row.state_code,
    lowerDeduction: row.lower_deduction_rate_percent === null ? null : { ratePercent: row.lower_deduction_rate_percent, limitAmount: row.lower_deduction_limit_amount ?? "0.00",
      validFrom: row.lower_deduction_valid_from ?? "", validTo: row.lower_deduction_valid_to ?? "" } };
}

export function taxProfileRoutes({ db, partners, sectionExists }: { db: Database; partners: Partners; sectionExists: SectionExists }): Route[] {
  return [
    route({ method: "GET", path: "/partners/:id/tax-profile", access: accessFor("GET", "/partners/:id/tax-profile"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "partners");
        return { data: await select(trx, partnerIdOf(principalOf(request), params["id"])).orderBy(sql`lower(valid_during)`, "desc").execute() };
      }) }),
    route({ method: "PUT", path: "/partners/:id/tax-profile", access: accessFor("PUT", "/partners/:id/tax-profile"), body,
      handler: ({ request, params, body: input }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "partners");
        const { partnerId } = await partners.getPartner(trx, partnerIdOf(principalOf(request), params["id"]));
        await sql`select pg_advisory_xact_lock(hashtext(${`partners.tax:${partnerId}`}))`.execute(trx);
        if (!(await sectionExists(trx, input.tds_section, input.valid_from))) {
          throw problem("unknown_tds_section", { status: 422, detail: "No TDS rate exists for this section on that date.", errors: { tds_section: ["No rate for this section on that date"] } });
        }
        const latest = await select(trx, partnerId).orderBy(sql`lower(valid_during)`, "desc").limit(1).executeTakeFirst();
        if (latest !== undefined && (input.valid_from <= latest.valid_from || (latest.valid_to !== null && input.valid_from < latest.valid_to))) {
          throw problem("profile_overlap", { status: 409, detail: "A later profile must start after the current one." });
        }
        await trx.updateTable("partners.tax_profiles").set({ valid_during: sql`daterange(lower(valid_during), ${input.valid_from}::date)` })
          .where("partner_id", "=", partnerId).where(sql<boolean>`upper_inf(valid_during)`).execute();
        const lower = input.lower_deduction ?? null;
        const { tax_profile_id: id } = await trx.insertInto("partners.tax_profiles").values({
          partner_id: partnerId, valid_during: sql`daterange(${input.valid_from}::date, null)`, tax_category: input.tax_category, pan_status: input.pan_status, tds_section: input.tds_section,
          is_gst_registered: input.is_gst_registered, gstin: input.gstin ?? null, state_code: input.state_code, lower_deduction_certificate_number: lower?.certificate_number ?? null,
          lower_deduction_rate_percent: lower?.rate_percent ?? null, lower_deduction_limit_amount: lower?.limit_amount ?? null,
          lower_deduction_valid_during: lower === null ? null : sql`daterange(${lower.valid_from}::date, ${lower.valid_to}::date, '[]')`,
        }).returning("tax_profile_id").executeTakeFirstOrThrow();
        await audit(trx, { action: "partner_tax_profile_added", entityType: "partner", entityId: partnerId, metadata: { tax_profile_id: id, valid_from: input.valid_from } });
        return select(trx, partnerId).where("tax_profile_id", "=", id).executeTakeFirstOrThrow();
      }) }),
  ];
}
