/**
 * POL-01 policyholders (specs/18 "## POL-01"): the insured person of a policy, owned by one partner and found again by
 * mobile within that partner only. The same person under two partners is two rows: nothing is looked up across partners.
 */
import { sql } from "kysely";
import { z } from "zod";
import { normaliseMobile } from "../../iam/users/index.js";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, requireModule } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { filterShape, filtersOf, formatInstant, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
export { POLICYHOLDERS_RETAINED, policyholderAnonymiser, policyholderExporter } from "./privacy.js";

export const policyholderSchema = z.strictObject({
  full_name: z.string().trim().max(200).regex(/^[\p{L}][\p{L}\s.-]*$/u, "Letters, spaces, hyphens and full stops only"),
  mobile_number: z.string().regex(/^[6-9][0-9]{9}$/, "Expected a 10-digit mobile"),
  email_address: z.string().max(254).email().nullable().optional(),
  postal_address: z.string().trim().min(1).max(191).nullable().optional(),
});
export type PolicyholderInput = z.output<typeof policyholderSchema>;

const COLUMNS = ["policyholder_id", "partner_id", "full_name", "mobile_number", "email_address", "postal_address", "anonymised_at", "created_at"] as const;

export async function getPolicyholder(trx: Db, policyholderId: string) {
  const row = await trx.selectFrom("policies.policyholders").select(COLUMNS).where("policyholder_id", "=", policyholderId).executeTakeFirst();
  if (row === undefined) throw problem("not_found");
  return row;
}

/** An existing person keeps the name on record; `nameDiffers` lets the caller warn about it. */
export async function findOrCreate(trx: Db, partnerId: string, input: PolicyholderInput): Promise<{ policyholderId: string; created: boolean; nameDiffers: boolean }> {
  const mobile = normaliseMobile(input.mobile_number);
  if (mobile === undefined) throw problem("validation_failed", { errors: { "policyholder.mobile_number": ["Expected a 10-digit mobile"] } });
  const made = await trx.insertInto("policies.policyholders").values({ partner_id: partnerId, full_name: input.full_name, mobile_number: mobile,
    email_address: input.email_address ?? null, postal_address: input.postal_address ?? null })
    .onConflict((conflict) => conflict.columns(["partner_id", "mobile_number"]).doNothing()).returning("policyholder_id").executeTakeFirst();
  if (made !== undefined) {
    await audit(trx, { action: "policyholder_created", entityType: "policyholder", entityId: made.policyholder_id });
    return { policyholderId: made.policyholder_id, created: true, nameDiffers: false };
  }
  const found = await trx.selectFrom("policies.policyholders").select(["policyholder_id", "full_name"])
    .where("partner_id", "=", partnerId).where("mobile_number", "=", mobile).executeTakeFirstOrThrow();
  return { policyholderId: found.policyholder_id, created: false, nameDiffers: found.full_name.toLowerCase() !== input.full_name.toLowerCase() };
}

export async function updatePolicyholder(trx: Db, policyholderId: string, patch: Partial<Omit<PolicyholderInput, "mobile_number">>): Promise<void> {
  const set = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
  if (Object.keys(set).length === 0) return;
  await trx.updateTable("policies.policyholders").set(set).where("policyholder_id", "=", policyholderId).where("anonymised_at", "is", null).execute();
  await audit(trx, { action: "policyholder_updated", entityType: "policyholder", entityId: policyholderId,
    fieldChanges: Object.fromEntries(Object.keys(set).map((field) => [field, "changed" as const])) });
}

/** Replaces the personal values in place: the row stays for the policies that point to it. */
export async function anonymisePolicyholder(trx: Db, policyholderId: string): Promise<void> {
  const changed = await trx.updateTable("policies.policyholders").set({ full_name: "Anonymised", mobile_number: `anonymised:${policyholderId}`,
    email_address: null, postal_address: null, anonymised_at: sql`now()` }).where("policyholder_id", "=", policyholderId).where("anonymised_at", "is", null).executeTakeFirst();
  if (changed.numUpdatedRows > 0n) await audit(trx, { action: "policyholder_anonymised", entityType: "policyholder", entityId: policyholderId });
}

const listQuery = z.object({ ...pageShape, ...filterShape({ partner: z.uuid(), q: z.string().trim().min(2).max(100) }) });
const json = (row: Awaited<ReturnType<typeof getPolicyholder>>) => ({ ...row, anonymised_at: undefined, is_anonymised: row.anonymised_at !== null, created_at: formatInstant(new Date(row.created_at)) });

export function policyholderRoutes(db: Database): Route[] {
  return [
    route({ method: "GET", path: "/policyholders", access: accessFor("GET", "/policyholders"), query: listQuery,
      handler: ({ request, query }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "policies");
        const page = pageOf(query);
        const { partner, q } = filtersOf(query);
        let rows = trx.selectFrom("policies.policyholders").select(COLUMNS).where("anonymised_at", "is", null);
        if (partner !== undefined) rows = rows.where("partner_id", "=", partner);
        if (q !== undefined) rows = rows.where(sql<boolean>`(strpos(lower(full_name), lower(${q})) > 0 or strpos(mobile_number, ${q}) > 0)`);
        if (page.after !== undefined) {
          const after = z.uuid().safeParse(page.after.id);
          if (!after.success) throw problem("bad_request");
          rows = rows.where("policyholder_id", "<", after.data);
        }
        const result = paginate(await rows.orderBy("policyholder_id", "desc").limit(page.limit).execute(), page, (row) => ({ id: row.policyholder_id }));
        return { data: result.data.map(json), meta: result.meta };
      }) }),
    route({ method: "GET", path: "/policyholders/:id", access: accessFor("GET", "/policyholders/:id"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "policies");
        if (!z.uuid().safeParse(params["id"]).success) throw problem("not_found");
        return json(await getPolicyholder(trx, params["id"] ?? ""));
      }) }),
  ];
}
