/**
 * RPT-01 reports (specs/18 "## RPT-01"): one definition per figure, worked out by the database. The one unit that reads the
 * tables of other modules, and it writes none. It runs as the caller, so row level security keeps a partner to its own rows;
 * `partnerId` repeats that in the query.
 */
import { sql, type RawBuilder } from "kysely";
import type { RoleName } from "../../platform/authz/index.js";
import type { Db } from "../../platform/db/index.js";

export interface Period {
  from: string;
  to: string;
}
export interface Scope extends Period {
  partnerId?: string | undefined;
}
interface Column {
  key: string;
  label: string;
}
export interface Report {
  roles: readonly RoleName[];
  columns: readonly Column[];
  query: (scope: Scope) => RawBuilder<Record<string, unknown>>;
}

const OPS_FIN: readonly RoleName[] = ["operations", "finance", "super_admin"];
const FIN: readonly RoleName[] = ["finance", "super_admin"];
const own = (scope: Scope, column: string) => (scope.partnerId === undefined ? sql`true` : sql`${sql.ref(column)} = ${scope.partnerId}::uuid`);
const within = (scope: Scope, column: string) => sql`${sql.ref(column)} between ${scope.from}::date and ${scope.to}::date`;
const columns = (...pairs: [string, string][]): Column[] => pairs.map(([key, label]) => ({ key, label }));
const TODAY = sql`(now() at time zone 'Asia/Kolkata')::date`;
/** A bounced payout is owed again by an entry that is no new commission. */
const NEW_COMMISSION = sql`coalesce(e.entry_reason, '') not like 'payout_reversed:%'`;

export const REPORTS = {
  "business-summary": {
    roles: [...OPS_FIN, "partner"],
    columns: columns(["partner_code", "Partner"], ["insurer_name", "Insurer"], ["line_of_business", "Line"], ["vehicle_class", "Vehicle class"], ["policy_count", "Policies"], ["net_premium_amount", "Net premium"]),
    query: (scope) => sql`select r.partner_code, i.insurer_name, p.line_of_business, c.vehicle_class_label as vehicle_class, count(*)::text as policy_count, sum(p.net_premium_amount)::text as net_premium_amount
      from policies.policies p join partners.partners r using (partner_id) join catalog.insurers i using (insurer_id) left join policies.motor m using (policy_id) left join catalog.vehicle_classes c using (vehicle_class_code)
      where p.status = 'booked' and ${within(scope, "p.reporting_on")} and ${own(scope, "p.partner_id")}
      group by 1, 2, 3, 4 order by sum(p.net_premium_amount) desc, 1, 2, 3, 4`,
  },
  "commission-register": {
    roles: [...FIN, "partner"],
    columns: columns(["posted_on", "Posted on"], ["partner_code", "Partner"], ["insurer_policy_number", "Policy number"], ["entry_kind", "Entry"], ["own_damage_base_amount", "OD premium"], ["third_party_base_amount", "TP premium"],
      ["net_premium_base_amount", "Net premium"], ["commission_amount", "Commission"], ["gst_amount", "GST"], ["tds_amount", "TDS"], ["payable_amount", "Payable"], ["settlement", "Payment"]),
    query: (scope) => sql`select e.posted_on::text, r.partner_code, p.insurer_policy_number, e.entry_kind, e.own_damage_base_amount::text, e.third_party_base_amount::text, e.net_premium_base_amount::text, e.commission_amount::text,
      (e.cgst_amount + e.sgst_amount + e.igst_amount)::text as gst_amount, e.tds_amount::text, e.payable_amount::text,
      case when exists (select 1 from commission.entries x where x.reversed_entry_id = e.entry_id) then 'reversed' when b.status in ('paid', 'reconciled') then 'paid' when b.batch_id is not null then 'in payout' else 'waiting' end as settlement
      from commission.entries e join partners.partners r using (partner_id) left join policies.policies p on p.policy_id = e.policy_id left join commission.items t on t.entry_id = e.entry_id left join commission.batches b on b.batch_id = t.batch_id
      where ${within(scope, "e.commission_period_on")} and ${own(scope, "e.partner_id")} order by e.entry_id`,
  },
  "tds-register": {
    roles: FIN,
    columns: columns(["tax_year", "Tax year"], ["partner_code", "Partner"], ["tds_section", "Section"], ["tds_rate_percent", "Rate"], ["entry_count", "Entries"], ["tds_base_amount", "Commission"], ["tds_amount", "TDS"]),
    query: (scope) => sql`select e.tax_year, r.partner_code, e.tds_section, e.tds_rate_percent::text, count(*)::text as entry_count, sum(e.tds_base_amount)::text as tds_base_amount, sum(e.tds_amount)::text as tds_amount
      from commission.entries e join partners.partners r using (partner_id) where e.entry_kind <> 'no_rule' and ${NEW_COMMISSION} and ${within(scope, "e.posted_on")} and ${own(scope, "e.partner_id")}
      group by 1, 2, 3, 4 order by 1, 2, 3, 4`,
  },
  "gst-register": {
    roles: FIN,
    columns: columns(["invoice_number", "Invoice"], ["partner_code", "Partner"], ["gstin", "GSTIN"], ["taxable_amount", "Taxable value"], ["cgst_amount", "CGST"], ["sgst_amount", "SGST"], ["igst_amount", "IGST"], ["reversed_taxable_amount", "Of it reversed"], ["status", "Payout"]),
    query: (scope) => sql`select b.invoice_number, r.partner_code, b.invoice_snapshot -> 'supplier' ->> 'gstin' as gstin, b.invoice_snapshot ->> 'commission_amount' as taxable_amount, b.invoice_snapshot ->> 'cgst_amount' as cgst_amount,
      b.invoice_snapshot ->> 'sgst_amount' as sgst_amount, b.invoice_snapshot ->> 'igst_amount' as igst_amount,
      case when b.status = 'reversed' then b.invoice_snapshot ->> 'commission_amount' else '0.00' end as reversed_taxable_amount, b.status
      from commission.batches b join partners.partners r using (partner_id) where b.invoice_snapshot ->> 'document_kind' = 'tax_invoice' and (b.invoice_snapshot ->> 'invoice_date')::date between ${scope.from}::date and ${scope.to}::date
      and ${own(scope, "b.partner_id")} order by b.invoice_number, r.partner_code`,
  },
  "kyc-expiry": {
    roles: OPS_FIN,
    columns: columns(["partner_code", "Partner"], ["status", "Status"], ["licence_expires_on", "Licence valid until"], ["days_left_count", "Days left"]),
    query: () => sql`select r.partner_code, r.status, k.licence_expires_on::text, (k.licence_expires_on - ${TODAY})::text as days_left_count from partners.kyc k join partners.partners r using (partner_id)
      where r.status <> 'terminated' and k.licence_expires_on <= ${TODAY} + 60 order by k.licence_expires_on, r.partner_code`,
  },
  "renewals-due": {
    roles: [...OPS_FIN, "partner"],
    columns: columns(["policy_end_on", "Ends on"], ["days_left_count", "Days left"], ["insurer_policy_number", "Policy number"], ["insurer_name", "Insurer"], ["partner_code", "Partner"], ["net_premium_amount", "Net premium"], ["renewal", "Renewal"]),
    query: (scope) => sql`select p.policy_end_on::text, (p.policy_end_on - ${TODAY})::text as days_left_count, p.insurer_policy_number, i.insurer_name, r.partner_code, p.net_premium_amount::text, s.state as renewal
      from policies.policies p join policies.renewal_states s using (policy_id) join partners.partners r on r.partner_id = p.partner_id join catalog.insurers i using (insurer_id)
      where p.policy_end_on between ${TODAY} and ${TODAY} + 60 and ${own(scope, "p.partner_id")} order by p.policy_end_on, p.policy_id`,
  },
  "quote-funnel": {
    roles: [...OPS_FIN, "tariff_admin"],
    columns: columns(["quoted_on", "Date"], ["vehicle_class", "Vehicle class"], ["quote_count", "Quotes"], ["converted_count", "Became policies"], ["premium_amount", "Quoted total"]),
    query: (scope) => sql`select (q.created_at at time zone 'Asia/Kolkata')::date::text as quoted_on, c.vehicle_class_label as vehicle_class, count(*)::text as quote_count,
      count(*) filter (where exists (select 1 from policies.policies p where p.source_quote_id = q.quote_id))::text as converted_count, sum(q.final_premium_amount)::text as premium_amount
      from quotes.quotes q join catalog.vehicle_classes c using (vehicle_class_code) where (q.created_at at time zone 'Asia/Kolkata')::date between ${scope.from}::date and ${scope.to}::date group by 1, 2 order by 1 desc, 2`,
  },
  "duplicate-policies": {
    roles: OPS_FIN,
    columns: columns(["insurer_name", "Insurer"], ["insurer_policy_number", "Policy number"], ["partner_codes", "Partners"], ["policy_count", "Policies"]),
    query: () => sql`select i.insurer_name, p.insurer_policy_number, string_agg(r.partner_code, ', ' order by r.partner_code) as partner_codes, count(*)::text as policy_count
      from policies.policies p join partners.partners r using (partner_id) join catalog.insurers i using (insurer_id) group by i.insurer_id, i.insurer_name, p.insurer_policy_number having count(distinct p.partner_id) > 1 order by 1, 2`,
  },
} satisfies Record<string, Report>;
export type ReportName = keyof typeof REPORTS;

export async function runReport(trx: Db, name: ReportName, scope: Scope, limit: number, offset: number): Promise<Record<string, unknown>[]> {
  const report: Report = REPORTS[name];
  return (await sql<Record<string, unknown>>`${report.query(scope)} limit ${limit} offset ${offset}`.execute(trx)).rows;
}

interface Tile {
  key: string;
  label: string;
  value: string;
  unit: "amount" | "count" | "percent";
}
interface Series {
  key: string;
  label: string;
  unit: "amount" | "count";
  points: { period: string; value: string }[];
}
export interface Dashboard {
  tiles: Tile[];
  series: Series[];
}

const LONG_PERIOD_DAYS = 62;

/** Every bucket of the period, empty ones as zero: days up to two months, calendar months beyond. */
async function trend(trx: Db, scope: Scope, source: RawBuilder<unknown>): Promise<Series["points"]> {
  const days = (Date.parse(scope.to) - Date.parse(scope.from)) / 86_400_000;
  const [unit, step, format] = days > LONG_PERIOD_DAYS ? ["month", "1 month", "YYYY-MM"] : ["day", "1 day", "YYYY-MM-DD"];
  return (await sql<{ period: string; value: string }>`with found as (${source}), buckets as (
      select generate_series(date_trunc(${unit}, ${scope.from}::timestamp), ${scope.to}::timestamp, ${step}::interval) as start)
    select to_char(b.start, ${format}) as period, coalesce(sum(f.value), 0)::text as value from buckets b left join found f on date_trunc(${unit}, f.day::timestamp) = b.start group by b.start order by b.start`.execute(trx)).rows;
}
const first = async (trx: Db, query: RawBuilder<unknown>) => ((await sql<Record<string, string>>`${query}`.execute(trx)).rows[0] ?? {});

export const DASHBOARDS = {
  business: {
    roles: [...OPS_FIN, "partner"] as readonly RoleName[],
    async build(trx: Db, scope: Scope): Promise<Dashboard> {
      const found = sql`from policies.policies p where ${within(scope, "p.reporting_on")} and ${own(scope, "p.partner_id")}`;
      const sums = await first(trx, sql`select coalesce(sum(net_premium_amount) filter (where status = 'booked'), 0)::numeric(14,2)::text as premium, count(*) filter (where status = 'booked')::text as booked,
        count(*) filter (where status = 'cancelled')::text as cancelled, count(distinct partner_id) filter (where status = 'booked')::text as selling ${found}`);
      const due = await first(trx, sql`select count(*)::text as due from policies.policies p where p.status = 'booked' and p.policy_end_on between ${TODAY} and ${TODAY} + 30 and ${own(scope, "p.partner_id")}`);
      return {
        tiles: [{ key: "premium", label: "Net premium", value: sums["premium"] ?? "0.00", unit: "amount" }, { key: "booked", label: "Policies booked", value: sums["booked"] ?? "0", unit: "count" },
          { key: "cancelled", label: "Cancelled", value: sums["cancelled"] ?? "0", unit: "count" }, { key: "due", label: "Ending within 30 days", value: due["due"] ?? "0", unit: "count" },
          ...(scope.partnerId === undefined ? [{ key: "selling", label: "Partners who sold", value: sums["selling"] ?? "0", unit: "count" } as const] : [])],
        series: [{ key: "premium", label: "Net premium", unit: "amount", points: await trend(trx, scope, sql`select p.reporting_on as day, p.net_premium_amount as value ${found} and p.status = 'booked'`) }],
      };
    },
  },
  quotes: {
    roles: [...OPS_FIN, "tariff_admin"] as readonly RoleName[],
    async build(trx: Db, scope: Scope): Promise<Dashboard> {
      const day = sql`(q.created_at at time zone 'Asia/Kolkata')::date`;
      const found = sql`from quotes.quotes q where ${day} between ${scope.from}::date and ${scope.to}::date`;
      const converted = sql`exists (select 1 from policies.policies p where p.source_quote_id = q.quote_id)`;
      const sums = await first(trx, sql`select count(*)::text as saved, count(*) filter (where ${converted})::text as converted, (case when count(*) = 0 then 0 else 100.0 * count(*) filter (where ${converted}) / count(*) end)::numeric(7,1)::text as share ${found}`);
      return {
        tiles: [{ key: "saved", label: "Quotes saved", value: sums["saved"] ?? "0", unit: "count" }, { key: "converted", label: "Became policies", value: sums["converted"] ?? "0", unit: "count" }, { key: "share", label: "Converted share", value: sums["share"] ?? "0", unit: "percent" }],
        series: [{ key: "saved", label: "Quotes saved", unit: "count", points: await trend(trx, scope, sql`select ${day} as day, 1 as value ${found}`) }],
      };
    },
  },
  finance: {
    roles: [...FIN, "partner"] as readonly RoleName[],
    async build(trx: Db, scope: Scope): Promise<Dashboard> {
      const found = sql`from commission.entries e where ${within(scope, "e.posted_on")} and ${NEW_COMMISSION} and ${own(scope, "e.partner_id")}`;
      const sums = await first(trx, sql`select coalesce(sum(commission_amount), 0)::numeric(14,2)::text as commission, coalesce(sum(tds_amount), 0)::numeric(14,2)::text as tds, coalesce(sum(cgst_amount + sgst_amount + igst_amount), 0)::numeric(14,2)::text as gst,
        count(*) filter (where entry_kind = 'no_rule')::text as unmatched ${found}`);
      const waiting = await first(trx, sql`select coalesce(sum(e.payable_amount), 0)::numeric(14,2)::text as waiting from commission.entries e where e.settlement_method = 'payout' and ${own(scope, "e.partner_id")}
        and not exists (select 1 from commission.items i join commission.batches b using (batch_id) where i.entry_id = e.entry_id and b.status in ('paid', 'reconciled', 'reversed'))`);
      const paid = await first(trx, sql`select coalesce(sum(b.paid_amount), 0)::numeric(14,2)::text as paid from commission.batches b where b.status in ('paid', 'reconciled') and ${within(scope, "b.paid_on")} and ${own(scope, "b.partner_id")}`);
      return {
        tiles: [{ key: "commission", label: "Commission", value: sums["commission"] ?? "0.00", unit: "amount" }, { key: "gst", label: "GST", value: sums["gst"] ?? "0.00", unit: "amount" }, { key: "tds", label: "TDS", value: sums["tds"] ?? "0.00", unit: "amount" },
          { key: "paid", label: "Paid out", value: paid["paid"] ?? "0.00", unit: "amount" }, { key: "waiting", label: "Still to pay", value: waiting["waiting"] ?? "0.00", unit: "amount" }, { key: "unmatched", label: "Without commission", value: sums["unmatched"] ?? "0", unit: "count" }],
        series: [{ key: "commission", label: "Commission", unit: "amount", points: await trend(trx, scope, sql`select e.posted_on as day, e.commission_amount as value ${found}`) }],
      };
    },
  },
};
export type DashboardName = keyof typeof DASHBOARDS;
