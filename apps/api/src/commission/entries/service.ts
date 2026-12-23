/**
 * COM-04 entries (specs/18 "## COM-04"): the signed, append-only commission ledger. A row is never changed: a correction
 * is an exact reversal and a new entry. Posting asks what the ledger should say about a policy now and writes only the
 * difference, so an event delivered twice, or late, posts nothing more.
 *
 * Postings of one partner and tax year run one after another under a lock, because each reads the running total. The entry
 * that crosses the TDS threshold carries the catch-up for the year; once it is reversed the next posting carries it. A payout
 * takes everything that waits up to the end of its period: leaving out anything older would pay a correction by halves. The
 * sweep never pays for a policy sold without authority; only a person may decide that.
 *
 * Cut and pay (rule 2, OQ-21, OQ-40): the entry accrues in full and is never batched. What it leaves the partner owing is a
 * recoverable (`posting.ts`), posted in the same transaction: an offset entry the next payout takes it off, or a receivable of
 * the partner, as the setting said when it was posted.
 */
import { sql } from "kysely";
import type { Partners } from "../../partners/partners/index.js";
import { getProfileOn, type TaxProfile } from "../../partners/tax-profiles/index.js";
import { audit } from "../../platform/audit/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { problem } from "../../platform/http/index.js";
import type { Booking, CommissionInputs } from "../../policies/booking/index.js";
import { termsOf, type Rules } from "../rules/index.js";
import { computeCommission, computeGst, computePayable, computeTds, difference, type GstAmounts, isPositive, negated } from "../tax-calc/index.js";
import { findGstRate, findTdsRate } from "../tax-rates/index.js";
import { recoverableOf, recoverableState, recoveryEntryOf, type RecoverableKind, type RecoverableState, type RecoveryMode } from "./posting.js";

/** The company's side of GST, and how cut-and-pay debts are recovered, read from the settings before the transaction. */
export interface CompanyTax {
  stateCode: string;
  isReverseCharge: boolean;
  /** From `mis.cut_and_pay_config.offset_mode`; offset when absent, as that setting's default. */
  recovery?: RecoveryMode;
}

/** Marks the adjustment that owes a bounced payout again. Its tax was settled by the entries of that payout, so it bears none and counts in no yearly total. */
export const BOUNCED = "payout_reversed:";

/** Marks the payout entry that offsets a cut-and-pay recoverable, followed by the id of the entry it comes from. No new commission: it bears no tax and counts in no yearly total. */
export const RECOVERY = "cut_and_pay_recovery:";
/** Entries that are new commission, the ones the tax-year totals add up. */
const NEW_COMMISSION = sql<boolean>`coalesce(entry_reason, '') not like ${`${BOUNCED}%`} and coalesce(entry_reason, '') not like ${`${RECOVERY}%`}`;

/** What a cut-and-pay entry leaves the partner owing (positive) or owed (negative), with its derived state. */
export interface Recoverable {
  recoverable_id: string;
  partner_id: string;
  source_entry_id: string;
  recoverable_kind: RecoverableKind;
  recovery_mode: RecoveryMode;
  recoverable_amount: string;
  offset_entry_id: string | null;
  created_at: string;
  /** IST date a receivable was settled outside the payouts; null until then, and for an offset. */
  settled_on: string | null;
  state: RecoverableState;
}

/**
 * Why the ledger looks at a policy. An event follows the policy and the rules; `sweep` repairs what an event missed and nothing
 * else, so a rule approved later does not re-price settled policies; `force` is finance working one out again.
 */
export type PostMode = "event" | "sweep" | "force";

export type PostResult = "accrued" | "no_rule" | "reversed" | "unchanged";
type Kind = "accrual" | "no_rule" | "reversal" | "adjustment";

const NONE: GstAmounts = { cgst: "0.00", sgst: "0.00", igst: "0.00" };
const COLUMNS = ["entry_id", "partner_id", "policy_id", "entry_kind", "reversed_entry_id", "rule_id", "settlement_method", "commission_period_on", "financial_year", "posted_on", "tax_year",
  "own_damage_base_amount", "third_party_base_amount", "net_premium_base_amount", "commission_amount", "cgst_amount", "sgst_amount", "igst_amount", "gst_rate_percent", "tds_section",
  "tds_rate_percent", "tds_base_amount", "tds_amount", "tds_cumulative_before_amount", "payable_amount", "entry_reason", "created_at"] as const;
const select = (trx: Db) => trx.selectFrom("commission.entries as e").select(COLUMNS.map((column) => `e.${column}` as const));
export type Entry = Awaited<ReturnType<ReturnType<typeof select>["executeTakeFirstOrThrow"]>>;

export interface EntriesDeps {
  booking: Booking;
  partners: Partners;
  rules: Rules;
  events: Events;
}

export type Entries = ReturnType<typeof createEntries>;

export function createEntries({ booking, partners, rules, events }: EntriesDeps) {
  async function openLedger(trx: Db, partnerId: string): Promise<string> {
    const { rows } = await sql<{ today: string; year: string }>`select d::text as today, platform.financial_year(d) as year from (select (now() at time zone 'Asia/Kolkata')::date as d) t`.execute(trx);
    const day = rows[0];
    if (day === undefined) throw new Error("no date from the database");
    await sql`select pg_advisory_xact_lock(hashtextextended(${`commission.tds:${partnerId}:${day.year}`}, 0))`.execute(trx);
    return day.today;
  }

  async function insert(trx: Db, partnerId: string, kind: Kind, values: Record<string, unknown>): Promise<Entry> {
    const { entry_id: id } = await trx.insertInto("commission.entries").values({ partner_id: partnerId, entry_kind: kind, ...values } as never).returning("entry_id").executeTakeFirstOrThrow();
    await events.publish(trx, { name: "CommissionComputed", entryId: id, partnerId, kind });
    return select(trx).where("e.entry_id", "=", id).executeTakeFirstOrThrow();
  }

  async function taxes(trx: Db, partnerId: string, on: string, commission: string, company: CompanyTax) {
    const profile: TaxProfile | undefined = await getProfileOn(trx, partnerId, on);
    if (profile === undefined) throw problem("tax_profile_missing", { status: 409, detail: "The partner has no tax profile on this date." });
    const missing = (what: string) => problem("tax_rate_missing", { status: 409, detail: `No ${what} rate is recorded for this date.` });
    const tdsRate = await findTdsRate(trx, { section: profile.tdsSection, category: profile.taxCategory, panStatus: profile.panStatus, on });
    if (tdsRate === undefined) throw missing("TDS");

    const { rows } = await sql<{ commission: string; tds: string }>`select coalesce(sum(commission_amount), 0)::numeric(12,2)::text as commission, coalesce(sum(tds_amount), 0)::numeric(12,2)::text as tds
      from commission.entries where partner_id = ${partnerId} and tax_year = platform.financial_year(${on}::date) and ${NEW_COMMISSION}`.execute(trx);
    const year = rows[0] ?? { commission: "0.00", tds: "0.00" };
    const crossed = await sql<{ yes: boolean }>`select exists (select 1 from commission.entries e where e.partner_id = ${partnerId} and e.tax_year = platform.financial_year(${on}::date)
      and e.entry_kind in ('accrual', 'adjustment') and coalesce(e.entry_reason, '') not like ${`${BOUNCED}%`} and coalesce(e.entry_reason, '') not like ${`${RECOVERY}%`} and e.tds_cumulative_before_amount <= ${tdsRate.annualThresholdAmount ?? "0"}::numeric
      and e.tds_cumulative_before_amount + e.commission_amount > ${tdsRate.annualThresholdAmount ?? "0"}::numeric
      and not exists (select 1 from commission.entries r where r.reversed_entry_id = e.entry_id)) as yes`.execute(trx);
    const lower = profile.lowerDeduction;
    let certificate: { ratePercent: string; remainingLimit: string } | undefined;
    if (lower !== null && lower.validFrom <= on && on <= lower.validTo) {
      const used = await sql<{ base: string }>`select coalesce(sum(tds_base_amount), 0)::numeric(12,2)::text as base from commission.entries
        where partner_id = ${partnerId} and tds_rate_percent = ${lower.ratePercent}::numeric and posted_on between ${lower.validFrom}::date and ${lower.validTo}::date`.execute(trx);
      certificate = { ratePercent: lower.ratePercent, remainingLimit: difference(lower.limitAmount, used.rows[0]?.base ?? "0.00") };
    }
    const tds = computeTds({ commissionAmount: commission, cumulativeBefore: year.commission, tdsSoFar: year.tds, thresholdCrossed: crossed.rows[0]?.yes === true, ...(certificate === undefined ? {} : { certificate }),
      rate: { ratePercent: tdsRate.ratePercent, thresholdAmount: tdsRate.annualThresholdAmount, catchUpOnCrossing: tdsRate.isCatchUpOnCrossing } });

    let gst = NONE;
    let gstRate = "0";
    if (profile.isGstRegistered && !company.isReverseCharge) {
      const [cgst, sgst, igst] = [await findGstRate(trx, { component: "cgst", on }), await findGstRate(trx, { component: "sgst", on }), await findGstRate(trx, { component: "igst", on })];
      if (cgst === undefined || sgst === undefined || igst === undefined) throw missing("GST");
      gst = computeGst({ commissionAmount: commission, isGstRegistered: true, partnerStateCode: profile.stateCode, companyStateCode: company.stateCode, rates: { cgst: cgst.ratePercent, sgst: sgst.ratePercent, igst: igst.ratePercent } });
      const sum = await sql<{ total: string }>`select (${cgst.ratePercent}::numeric + ${sgst.ratePercent}::numeric)::text as total`.execute(trx);
      gstRate = profile.stateCode === company.stateCode ? (sum.rows[0]?.total ?? "0") : igst.ratePercent;
    }
    return { cgst_amount: gst.cgst, sgst_amount: gst.sgst, igst_amount: gst.igst, gst_rate_percent: gstRate, tds_section: profile.tdsSection, tds_rate_percent: tds.ratePercent, tds_base_amount: tds.baseAmount,
      tds_amount: tds.tdsAmount, tds_cumulative_before_amount: isPositive(year.commission) ? year.commission : "0.00", payable_amount: computePayable(commission, gst, tds.tdsAmount) };
  }

  /**
   * Posts what a cut-and-pay accrual or reversal leaves owing. The partner kept the money of a policy once, on its first
   * cut-and-pay accrual. Runs under the partner's lock, in the transaction of the entry, so it is posted once with it.
   */
  async function recover(trx: Db, entry: Entry, company: CompanyTax): Promise<void> {
    if (entry.settlement_method !== "cut_and_pay" || entry.policy_id === null) return;
    const earlier = entry.entry_kind !== "accrual" ? undefined : await trx.selectFrom("commission.entries").select("entry_id").where("policy_id", "=", entry.policy_id)
      .where("entry_kind", "=", "accrual").where("settlement_method", "=", "cut_and_pay").where("entry_id", "!=", entry.entry_id).limit(1).executeTakeFirst();
    const owed = recoverableOf(entry, entry.entry_kind === "accrual" && earlier === undefined);
    if (owed === undefined) return;
    const mode: RecoveryMode = company.recovery ?? "offset";
    const offset = mode === "receivable" ? null : await insert(trx, entry.partner_id, "adjustment", { policy_id: null, settlement_method: "payout", posted_on: entry.posted_on,
      commission_period_on: entry.commission_period_on, own_damage_base_amount: "0.00", third_party_base_amount: "0.00", net_premium_base_amount: "0.00", ...recoveryEntryOf(owed.amount),
      entry_reason: `${RECOVERY}${entry.entry_id}` });
    await trx.insertInto("commission.recoverables").values({ partner_id: entry.partner_id, source_entry_id: entry.entry_id, recoverable_kind: owed.kind, recovery_mode: mode,
      recoverable_amount: owed.amount, offset_entry_id: offset?.entry_id ?? null }).execute();
  }

  async function reverse(trx: Db, entry: Entry, today: string, reason: string, company: CompanyTax): Promise<Entry> {
    const mirrored = Object.fromEntries((["own_damage_base_amount", "third_party_base_amount", "net_premium_base_amount", "commission_amount", "cgst_amount", "sgst_amount", "igst_amount",
      "tds_base_amount", "tds_amount", "payable_amount"] as const).map((column) => [column, negated(entry[column])]));
    const reversal = await insert(trx, entry.partner_id, "reversal", { ...mirrored, policy_id: entry.policy_id, reversed_entry_id: entry.entry_id, settlement_method: entry.settlement_method, posted_on: today,
      commission_period_on: entry.commission_period_on, gst_rate_percent: entry.gst_rate_percent, tds_section: entry.tds_section, tds_rate_percent: entry.tds_rate_percent, entry_reason: reason });
    await recover(trx, reversal, company);
    return reversal;
  }

  const recoverables = (trx: Db) => trx.selectFrom("commission.recoverables as r").leftJoin("commission.items as i", "i.entry_id", "r.offset_entry_id").leftJoin("commission.batches as b", "b.batch_id", "i.batch_id")
    .leftJoin("commission.recoverable_settlements as s", "s.recoverable_id", "r.recoverable_id")
    .select(["r.recoverable_id", "r.partner_id", "r.source_entry_id", "r.recoverable_kind", "r.recovery_mode", "r.recoverable_amount", "r.offset_entry_id", "r.created_at", "b.status as batch_status", "s.settled_on"]);
  const recoverableOfRow = ({ batch_status: status, ...row }: Awaited<ReturnType<ReturnType<typeof recoverables>["executeTakeFirstOrThrow"]>>): Recoverable => ({ ...row,
    recoverable_kind: row.recoverable_kind as RecoverableKind, recovery_mode: row.recovery_mode as RecoveryMode, state: recoverableState(row.recovery_mode as RecoveryMode, status, row.settled_on !== null) });

  async function recoverableTotals(trx: Db, partnerId: string): Promise<{ outstandingAmount: string; receivableAmount: string }> {
    const { rows } = await sql<{ outstanding: string; receivable: string }>`select
        coalesce(sum(r.recoverable_amount) filter (where (r.recovery_mode = 'receivable' and s.recoverable_id is null)
          or (r.recovery_mode = 'offset' and (b.status is null or b.status not in ('paid', 'reconciled', 'reversed')))), 0)::numeric(12,2)::text as outstanding,
        coalesce(sum(r.recoverable_amount) filter (where r.recovery_mode = 'receivable' and s.recoverable_id is null), 0)::numeric(12,2)::text as receivable
      from commission.recoverables r left join commission.items i on i.entry_id = r.offset_entry_id left join commission.batches b on b.batch_id = i.batch_id
        left join commission.recoverable_settlements s on s.recoverable_id = r.recoverable_id
      where r.partner_id = ${partnerId}`.execute(trx);
    return { outstandingAmount: rows[0]?.outstanding ?? "0.00", receivableAmount: rows[0]?.receivable ?? "0.00" };
  }

  const liveAccrual = (trx: Db, policyId: string) => select(trx).where("e.policy_id", "=", policyId).where("e.entry_kind", "=", "accrual")
    .where(sql<boolean>`not exists (select 1 from commission.entries r where r.reversed_entry_id = e.entry_id)`).executeTakeFirst();

  function basesOf(inputs: CommissionInputs) {
    return { policy_id: inputs.policyId, settlement_method: inputs.paymentType === "cut_and_pay" ? "cut_and_pay" : "payout", commission_period_on: inputs.reportingOn,
      own_damage_base_amount: inputs.motor?.own_damage_premium_amount ?? "0.00", third_party_base_amount: inputs.motor?.third_party_premium_amount ?? "0.00", net_premium_base_amount: inputs.netPremiumAmount };
  }

  return {
    async settlePolicy(trx: Db, policyId: string, company: CompanyTax, reason: string, mode: PostMode = "event"): Promise<PostResult> {
      const { partnerId } = await booking.getCommissionInputs(trx, policyId);
      const today = await openLedger(trx, partnerId);
      const inputs = await booking.getCommissionInputs(trx, policyId);
      const live = await liveAccrual(trx, policyId);
      if (inputs.status !== "booked") {
        if (live === undefined) return "unchanged";
        await reverse(trx, live, today, reason, company);
        return "reversed";
      }
      const refused = live === undefined ? await select(trx).where("e.policy_id", "=", policyId).where("e.entry_kind", "=", "no_rule").orderBy("e.entry_id", "desc").limit(1).executeTakeFirst() : undefined;
      if (mode === "sweep") {
        if (live !== undefined && new Date(inputs.updatedAt) <= new Date(live.created_at)) return "unchanged";
        if (refused?.entry_reason === "not_authorised") return "unchanged";
      }
      const resolution = await rules.resolve(trx, inputs, live !== undefined);
      if (resolution.kind === "tie") {
        throw problem("rule_tie", { status: 409, detail: `Two commission rules fit this policy equally well: ${resolution.rules.map((rule) => rule.rule_id).join(" and ")}.` });
      }
      const bases = basesOf(inputs);
      if (resolution.kind === "no_rule") {
        if (live !== undefined) await reverse(trx, live, today, reason, company);
        else if (refused !== undefined) return "unchanged";
        await insert(trx, partnerId, "no_rule", { ...bases, posted_on: today, commission_amount: "0.00", payable_amount: "0.00", entry_reason: resolution.reason });
        return "no_rule";
      }
      const same = live !== undefined && live.rule_id === resolution.rule.rule_id && (Object.keys(bases) as (keyof typeof bases)[]).every((key) => live[key] === bases[key]);
      if (same && mode !== "force") return "unchanged";
      if (live !== undefined) await reverse(trx, live, today, reason, company);
      const commission = computeCommission(termsOf(resolution.rule), { ownDamage: bases.own_damage_base_amount, thirdParty: bases.third_party_base_amount, netPremium: bases.net_premium_base_amount });
      const accrual = await insert(trx, partnerId, "accrual", { ...bases, posted_on: today, rule_id: resolution.rule.rule_id, commission_amount: commission, ...(await taxes(trx, partnerId, today, commission, company)) });
      await recover(trx, accrual, company);
      return "accrued";
    },

    async postAdjustment(trx: Db, createdBy: string, input: { partnerId: string; amount: string; reason: string }, company: CompanyTax): Promise<Entry> {
      await partners.getPartner(trx, input.partnerId);
      const today = await openLedger(trx, input.partnerId);
      const entry = await insert(trx, input.partnerId, "adjustment", { policy_id: null, settlement_method: "payout", posted_on: today, commission_period_on: today, own_damage_base_amount: "0.00",
        third_party_base_amount: "0.00", net_premium_base_amount: "0.00", commission_amount: input.amount, ...(await taxes(trx, input.partnerId, today, input.amount, company)), entry_reason: input.reason, created_by_user_id: createdBy });
      await audit(trx, { action: "commission_adjusted", entityType: "commission_entry", entityId: entry.entry_id, metadata: { amount: input.amount, reason: input.reason } });
      return entry;
    },

    async unbatchedEntries(trx: Db, partnerId: string, to: string): Promise<Entry[]> {
      return select(trx).where("e.partner_id", "=", partnerId).where("e.settlement_method", "=", "payout").where("e.entry_kind", "!=", "no_rule").where("e.commission_period_on", "<=", to)
        .where(sql<boolean>`not exists (select 1 from commission.items i where i.entry_id = e.entry_id)`).orderBy("e.entry_id").execute();
    },

    async withGst(trx: Db, rows: readonly Entry[]): Promise<(Entry & { gst_amount: string })[]> {
      if (rows.length === 0) return [];
      const { rows: sums } = await sql<{ entry_id: string; gst: string }>`select entry_id, (cgst_amount + sgst_amount + igst_amount)::text as gst from commission.entries where entry_id = any (${rows.map((row) => row.entry_id)}::uuid[])`.execute(trx);
      const byId = new Map(sums.map((row) => [row.entry_id, row.gst]));
      return rows.map((row) => ({ ...row, gst_amount: byId.get(row.entry_id) ?? "0.00" }));
    },

    async entriesBetween(trx: Db, partnerId: string, from: string, to: string, limit: number): Promise<(Entry & { gst_amount: string })[]> {
      return this.withGst(trx, await select(trx).where("e.partner_id", "=", partnerId).where("e.commission_period_on", ">=", from).where("e.commission_period_on", "<=", to).orderBy("e.entry_id").limit(limit).execute());
    },

    /** What cut and pay left the partner owing, newest first; a partner reads its own only (RLS). */
    async listRecoverables(trx: Db, query: { partner?: string; before?: string; limit: number }): Promise<Recoverable[]> {
      let rows = recoverables(trx);
      if (query.partner !== undefined) rows = rows.where("r.partner_id", "=", query.partner);
      if (query.before !== undefined) rows = rows.where("r.recoverable_id", "<", query.before);
      return (await rows.orderBy("r.recoverable_id", "desc").limit(query.limit).execute()).map(recoverableOfRow);
    },

    /**
     * Finance records a receivable settled outside the payouts: the partner paid what it owed, or was paid what it was owed, in
     * another system. Once only; from then on it is no longer owed, against the cut-and-pay limit either. An offset is settled by
     * its payout and cannot be recorded here. (confirm: the specs name the receivable, not how it is settled; no step-up asked)
     */
    async settleReceivable(trx: Db, settledBy: string, input: { recoverableId: string; settledOn: string; reference: string }): Promise<Recoverable> {
      const owed = await recoverables(trx).where("r.recoverable_id", "=", input.recoverableId).executeTakeFirst();
      if (owed === undefined) throw problem("not_found");
      await openLedger(trx, owed.partner_id);
      if (owed.recovery_mode !== "receivable") throw problem("conflict", { detail: "This amount is taken off a payout; it is settled by that payout." });
      const { rows } = await sql<{ possible: boolean }>`select ${input.settledOn}::date between (${owed.created_at}::timestamptz at time zone 'Asia/Kolkata')::date and (now() at time zone 'Asia/Kolkata')::date as possible`.execute(trx);
      if (rows[0]?.possible !== true) throw problem("validation_failed", { errors: { settled_on: ["Must be between the day it was owed and today"] } });
      const done = await trx.insertInto("commission.recoverable_settlements").values({ recoverable_id: owed.recoverable_id, partner_id: owed.partner_id, settled_on: input.settledOn,
        settlement_reference: input.reference, settled_by_user_id: settledBy }).onConflict((conflict) => conflict.column("recoverable_id").doNothing()).returning("recoverable_settlement_id").executeTakeFirst();
      if (done === undefined) throw problem("conflict", { detail: "This receivable is settled already." });
      await audit(trx, { action: "cut_and_pay_receivable_settled", entityType: "commission_recoverable", entityId: owed.recoverable_id,
        metadata: { partner_id: owed.partner_id, amount: owed.recoverable_amount, settled_on: input.settledOn } });
      return recoverableOfRow(await recoverables(trx).where("r.recoverable_id", "=", owed.recoverable_id).executeTakeFirstOrThrow());
    },

    /** What the partner still owes from cut and pay (not yet recovered or settled, receivables included), and how much of it is a receivable not yet settled. */
    recoverableTotals,

    /** Port `CutAndPayExposure` of POL-02: what the partner still owes from cut and pay. */
    cutAndPayExposure: async (trx: Db, partnerId: string): Promise<string> => (await recoverableTotals(trx, partnerId)).outstandingAmount,

    async getEntry(trx: Db, entryId: string): Promise<Entry> {
      const entry = await select(trx).where("e.entry_id", "=", entryId).executeTakeFirst();
      if (entry === undefined) throw problem("not_found");
      return entry;
    },

    async listEntries(trx: Db, query: { partner?: string; kind?: string; state?: string; fy?: string; policy?: string; before?: string; limit: number }) {
      const state = sql<string>`case when exists (select 1 from commission.entries r where r.reversed_entry_id = e.entry_id) then 'reversed'
        when b.status in ('paid', 'reconciled') then 'paid' when b.batch_id is not null then 'in_batch' else 'unbatched' end`;
      let rows = select(trx).leftJoin("commission.items as i", "i.entry_id", "e.entry_id").leftJoin("commission.batches as b", "b.batch_id", "i.batch_id").select(state.as("settlement_state"));
      if (query.partner !== undefined) rows = rows.where("e.partner_id", "=", query.partner);
      if (query.policy !== undefined) rows = rows.where("e.policy_id", "=", query.policy);
      if (query.kind !== undefined) rows = rows.where("e.entry_kind", "=", query.kind);
      if (query.fy !== undefined) rows = rows.where("e.financial_year", "=", query.fy);
      if (query.state !== undefined) rows = rows.where(sql<boolean>`${state} = ${query.state}`);
      if (query.before !== undefined) rows = rows.where("e.entry_id", "<", query.before);
      return rows.orderBy("e.entry_id", "desc").limit(query.limit).execute();
    },

  };
}
