/**
 * RPT-01 the policy list as a file (specs/18 "## RPT-01", doc 06 §6 `GET /policies/export`): the filters of the POL-02 list, one
 * row per policy in its order, with the partner, the insurer and the customer by name. It runs as the caller, so row level
 * security keeps a partner to its own policies; `partnerId` repeats that in the query.
 */
import { sql, type RawBuilder } from "kysely";
import type { Db } from "../../platform/db/index.js";
import type { ColumnDef } from "../../platform/tabular/index.js";

/** The filters of `GET /policies` by field name (POL-02 `policyListFilters`). */
export interface PolicyFilters {
  partner?: string | undefined;
  insurer?: string | undefined;
  lob?: string | undefined;
  vehicle_class?: string | undefined;
  cover_type?: string | undefined;
  status?: string | undefined;
  report_from?: string | undefined;
  report_to?: string | undefined;
  start_from?: string | undefined;
  start_to?: string | undefined;
  q?: string | undefined;
}

/** The columns of the file, in order. (confirm: the columns, and the vehicle class and cover as codes) */
export const POLICY_COLUMNS: ColumnDef[] = [
  { key: "insurer_policy_number", header: "Policy number" }, { key: "status", header: "Status" }, { key: "partner_code", header: "Partner" },
  { key: "insurer_name", header: "Insurer" }, { key: "policyholder_name", header: "Customer" }, { key: "line_of_business", header: "Line of business" },
  { key: "vehicle_class_code", header: "Vehicle class" }, { key: "cover_type", header: "Cover" }, { key: "vehicle_registration_number", header: "Registration number" },
  { key: "vehicle_make", header: "Make" }, { key: "vehicle_model", header: "Model" }, { key: "reporting_on", header: "Reporting date", kind: "date" },
  { key: "policy_start_on", header: "Start", kind: "date" }, { key: "policy_end_on", header: "End", kind: "date" },
  { key: "own_damage_premium_amount", header: "OD premium", kind: "money" }, { key: "third_party_premium_amount", header: "TP premium", kind: "money" },
  { key: "net_premium_amount", header: "Net premium", kind: "money" },
];

/** The conditions of the list (POL-02 `listPolicies`), on the same columns. */
function conditions(filters: PolicyFilters, partnerId: string | undefined): RawBuilder<unknown>[] {
  const where: RawBuilder<unknown>[] = [];
  if (partnerId !== undefined) where.push(sql`p.partner_id = ${partnerId}::uuid`);
  if (filters.partner !== undefined) where.push(sql`p.partner_id = ${filters.partner}::uuid`);
  if (filters.insurer !== undefined) where.push(sql`p.insurer_id = ${filters.insurer}::uuid`);
  if (filters.lob !== undefined) where.push(sql`p.line_of_business = ${filters.lob}`);
  if (filters.status !== undefined) where.push(sql`p.status = ${filters.status}`);
  if (filters.vehicle_class !== undefined) where.push(sql`m.vehicle_class_code = ${filters.vehicle_class}`);
  if (filters.cover_type !== undefined) where.push(sql`m.cover_type = ${filters.cover_type}`);
  if (filters.report_from !== undefined) where.push(sql`p.reporting_on >= ${filters.report_from}::date`);
  if (filters.report_to !== undefined) where.push(sql`p.reporting_on <= ${filters.report_to}::date`);
  if (filters.start_from !== undefined) where.push(sql`p.policy_start_on >= ${filters.start_from}::date`);
  if (filters.start_to !== undefined) where.push(sql`p.policy_start_on <= ${filters.start_to}::date`);
  if (filters.q !== undefined) {
    const text = filters.q.toUpperCase();
    const plate = text.replace(/[\s-]+/g, "");
    where.push(sql`(strpos(p.insurer_policy_number, ${text}) > 0 or strpos(m.vehicle_registration_number, ${plate}) > 0 or strpos(upper(h.full_name), ${text}) > 0)`);
  }
  return where;
}

/**
 * Up to `limit` policies the filters choose, newest first as the list orders them. The names are joined on the left, so a name
 * the caller may not read leaves its cell empty and never drops the policy.
 */
export async function policyRows(trx: Db, filters: PolicyFilters, partnerId: string | undefined, limit: number): Promise<Record<string, unknown>[]> {
  const where = conditions(filters, partnerId);
  return (await sql<Record<string, unknown>>`select p.insurer_policy_number, p.status, r.partner_code, i.insurer_name, h.full_name as policyholder_name, p.line_of_business,
      m.vehicle_class_code, m.cover_type, m.vehicle_registration_number, m.vehicle_make, m.vehicle_model, p.reporting_on::text, p.policy_start_on::text, p.policy_end_on::text,
      m.own_damage_premium_amount::text, m.third_party_premium_amount::text, p.net_premium_amount::text
    from policies.policies p left join policies.motor m on m.policy_id = p.policy_id left join partners.partners r on r.partner_id = p.partner_id
      left join catalog.insurers i on i.insurer_id = p.insurer_id left join policies.policyholders h on h.policyholder_id = p.policyholder_id
    where ${where.length === 0 ? sql`true` : sql.join(where, sql` and `)} order by p.policy_id desc limit ${limit}`.execute(trx)).rows;
}
