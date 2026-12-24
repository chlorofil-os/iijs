/**
 * POL-02 booking (specs/18 "## POL-02"): the MIS entry of a policy and the corrections that follow. The only writer of
 * `policies.policies` and `policies.motor`. Runs in the caller's transaction and actor.
 */
import { sql } from "kysely";
import { findInsurer } from "../../catalog/catalog/index.js";
import type { Partners } from "../../partners/partners/index.js";
import { audit } from "../../platform/audit/index.js";
import type { FieldChange } from "../../platform/audit/index.js";
import { isStaff, type Principal } from "../../platform/authz/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { problem } from "../../platform/http/index.js";
import { findQuote, findQuoteSubject } from "../../quotes/quotes/index.js";
import { findOrCreate, getPolicyholder, updatePolicyholder } from "../policyholders/index.js";
import { brokenRules, type BookingInput, type MotorInput, type PolicyFacts, type PolicyPatch } from "./rules.js";

/** The switches a booking depends on, read before the transaction. */
export interface BookingRulesInForce {
  selfBooking: boolean;
  cutAndPay: boolean;
  /** The partners allowed cut and pay, each with the most it may owe from cut and pay (`mis.cut_and_pay_partners`); none when absent. */
  cutAndPayPartners?: Readonly<Record<string, { cap_amount: string }>>;
  quoteConversion: boolean;
  quoteValidityDays: number;
}

/** What a quote already knows of the policy that follows from it. Holds personal data. */
export interface PolicyDraft {
  source_quote_id: string;
  vehicle_class: string;
  cover_type: string;
  total_od: string;
  total_tp: string;
  net_premium: string;
  insurer_id?: string;
  insured_name?: string;
  vehicle_no?: string;
}

/** Whether the prices of a quote are past their validity today in India. */
async function isExpired(trx: Db, pricingOn: string, rules: BookingRulesInForce): Promise<boolean> {
  const { rows } = await sql<{ expired: boolean }>`select ${pricingOn}::date + ${rules.quoteValidityDays}::int < (now() at time zone 'Asia/Kolkata')::date as expired`.execute(trx);
  return rows[0]?.expired === true;
}

/**
 * Port (specs/14 §6) implemented by COM-04 and registered by AP-00: what the partner still owes from cut and pay, a 2-dp
 * amount (negative when owed to the partner). Booking asks it before a policy becomes cut and pay (doc 04 §2.2, OQ-21).
 */
export type CutAndPayExposure = (trx: Db, partnerId: string) => Promise<string>;

/** `rejected` gives the caller no cause; it is a value so that the note to operations is committed. */
export type BookOutcome = { ok: true; policyId: string; warnings: string[] } | { ok: false };

export interface CommissionInputs {
  policyId: string;
  partnerId: string;
  insurerId: string;
  lineOfBusiness: string;
  product: string | null;
  paymentType: string;
  status: string;
  reportingOn: string;
  policyStartOn: string;
  updatedAt: string;
  netPremiumAmount: string;
  motor: Omit<MotorInput, "vehicle_registration_number" | "vehicle_model"> | null;
}

export interface ListQuery {
  partner?: string;
  insurer?: string;
  lob?: "motor" | "health" | "non_motor";
  vehicleClass?: string;
  coverType?: string;
  status?: "booked" | "cancelled";
  reportFrom?: string;
  reportTo?: string;
  startFrom?: string;
  startTo?: string;
  q?: string;
  before?: string;
  limit: number;
}

const FACTS = ["insurer_policy_number", "product", "net_premium_amount", "payment_type", "policy_start_on", "policy_end_on", "issued_on", "sum_insured_amount"] as const;
const MOTOR = ["cover_type", "vehicle_class_code", "vehicle_subtype", "fuel_type", "vehicle_registration_number", "vehicle_make", "vehicle_model", "seat_count",
  "engine_capacity_cc", "own_damage_premium_amount", "third_party_premium_amount"] as const;
/** A change to one of these re-computes the commission (COM-04). */
const COMMISSION_INPUTS: ReadonlySet<string> = new Set(["product", "net_premium_amount", "payment_type", "reporting_on", "policy_start_on", "vehicle_make", "cover_type", "vehicle_class_code", "vehicle_subtype",
  "fuel_type", "seat_count", "engine_capacity_cc", "own_damage_premium_amount", "third_party_premium_amount"]);

const selectPolicies = (trx: Db) => trx.selectFrom("policies.policies as p").leftJoin("policies.motor as m", "m.policy_id", "p.policy_id")
  .select(["p.policy_id", "p.partner_id", "p.insurer_id", "p.policyholder_id", "p.insurer_policy_number", "p.line_of_business", "p.product", "p.net_premium_amount",
    "p.payment_type", "p.policy_start_on", "p.policy_end_on", "p.issued_on", "p.reporting_on", "p.sum_insured_amount", "p.status", "p.cancelled_on", "p.source_quote_id", "p.renewal_of_policy_id",
    "p.created_at", "p.updated_at", "m.cover_type", "m.vehicle_class_code", "m.vehicle_subtype", "m.fuel_type", "m.vehicle_registration_number", "m.vehicle_make",
    "m.vehicle_model", "m.seat_count", "m.engine_capacity_cc", "m.own_damage_premium_amount", "m.third_party_premium_amount", sql<string>`greatest(p.updated_at, m.updated_at)`.as("changed_at")]);
export type PolicyRow = Awaited<ReturnType<ReturnType<typeof selectPolicies>["executeTakeFirstOrThrow"]>>;

function motorOf(row: PolicyRow): MotorInput | undefined {
  return row.cover_type === null ? undefined : (Object.fromEntries(MOTOR.map((key) => [key, row[key]])) as unknown as MotorInput);
}

export type Booking = ReturnType<typeof createBooking>;

export function createBooking({ partners, events }: { partners: Partners; events: Events }) {
  let exposure: CutAndPayExposure | undefined;

  /**
   * A policy may become cut and pay only for a partner allowed it whose cut-and-pay debt is below its cap. Without the port
   * registered nobody is allowed (fails closed). The global switch is checked by `check` (off by default, OQ-40).
   */
  async function assertCutAndPay(trx: Db, partnerId: string, rules: BookingRulesInForce): Promise<void> {
    const cap = rules.cutAndPayPartners?.[partnerId]?.cap_amount;
    const refuse = (message: string) => problem("validation_failed", { errors: { payment_type: [message] } });
    if (cap === undefined || exposure === undefined) throw refuse("Not available for this partner");
    const owed = await exposure(trx, partnerId);
    const { rows } = await sql<{ under: boolean }>`select ${owed}::numeric < ${cap}::numeric as under`.execute(trx);
    if (rows[0]?.under !== true) throw refuse("The partner owes its cut-and-pay limit already");
  }

  async function find(trx: Db, policyId: string): Promise<PolicyRow> {
    const row = await selectPolicies(trx).where("p.policy_id", "=", policyId).executeTakeFirst();
    if (row === undefined) throw problem("not_found");
    return row;
  }

  function check(policy: PolicyFacts, rules: BookingRulesInForce): void {
    const errors = brokenRules(policy);
    if (policy.payment_type === "cut_and_pay" && !rules.cutAndPay) errors["payment_type"] = ["Not available"];
    if (Object.keys(errors).length > 0) throw problem("validation_failed", { errors });
  }

  const takenElsewhere = async (trx: Db, insurerId: string, number: string, partnerId: string): Promise<boolean> =>
    (await sql<{ taken: boolean }>`select policies.policy_number_taken_elsewhere(${insurerId}::uuid, ${number}, ${partnerId}::uuid) as taken`.execute(trx)).rows[0]?.taken === true;

  async function stored<T>(work: Promise<T>): Promise<T> {
    try {
      return await work;
    } catch (error) {
      if (error instanceof DbConstraintError && error.constraintName === "uq_policies_partner_id_insurer_id_insurer_policy_number") {
        throw problem("duplicate_policy_number", { status: 409, detail: "This partner has already booked this policy number." });
      }
      if (error instanceof DbConstraintError && error.constraintName === "uq_policies_partner_id_renewal_of_policy_id") throw problem("already_renewed", { status: 409, detail: "This policy has been renewed already." });
      throw error;
    }
  }

  async function edit(trx: Db, policyId: string, patch: PolicyPatch, rules: BookingRulesInForce, note: Record<string, string> = {}): Promise<{ ok: boolean }> {
    await trx.selectFrom("policies.policies").select("policy_id").where("policy_id", "=", policyId).forUpdate().execute();
    const before = await find(trx, policyId);
    if (before.status !== "booked") throw problem("invalid_transition", { status: 409, detail: "A cancelled policy cannot be changed." });
    const { motor: motorPatch, policyholder, ...facts } = patch;
    const motor = motorOf(before);
    const after = { line_of_business: before.line_of_business, ...Object.fromEntries(FACTS.map((key) => [key, before[key]])), ...facts,
      ...(motor === undefined && motorPatch === undefined ? {} : { motor: { ...motor, ...motorPatch } }) } as PolicyFacts;
    check(after, rules);
    if (after.payment_type === "cut_and_pay" && before.payment_type !== "cut_and_pay") await assertCutAndPay(trx, before.partner_id, rules);
    if (after.insurer_policy_number !== before.insurer_policy_number && (await takenElsewhere(trx, before.insurer_id, after.insurer_policy_number, before.partner_id))) {
      await audit(trx, { action: "policy_number_cross_partner", entityType: "policy", entityId: policyId, metadata: { insurer_id: before.insurer_id } });
      return { ok: false };
    }

    const changes: Record<string, FieldChange> = {};
    const differing = <K extends string>(keys: readonly K[], from: Record<string, unknown>, to: Record<string, unknown>) =>
      Object.fromEntries(keys.filter((key) => to[key] !== undefined && to[key] !== from[key]).map((key) => {
        changes[key] = key === "vehicle_registration_number" ? "changed" : { before: from[key] as string, after: to[key] as string };
        return [key, to[key]];
      }));
    const policySet: Record<string, unknown> = differing(FACTS, before, after);
    const motorSet = after.motor === undefined ? {} : differing(MOTOR, before, after.motor);
    if (policyholder !== undefined) {
      const holder = await getPolicyholder(trx, before.policyholder_id);
      const { mobile_number: mobile, ...rest } = policyholder;
      if (mobile !== undefined && `+91${mobile}` !== holder.mobile_number) {
        const target = await findOrCreate(trx, before.partner_id, { full_name: holder.full_name, email_address: holder.email_address, postal_address: holder.postal_address, ...rest, mobile_number: mobile });
        policySet["policyholder_id"] = target.policyholderId;
        changes["policyholder_id"] = { before: before.policyholder_id, after: target.policyholderId };
      } else {
        await updatePolicyholder(trx, before.policyholder_id, rest);
      }
    }
    if (Object.keys(policySet).length > 0) await stored(trx.updateTable("policies.policies").set(policySet).where("policy_id", "=", policyId).execute());
    if (Object.keys(motorSet).length > 0) await trx.updateTable("policies.motor").set(motorSet).where("policy_id", "=", policyId).execute();
    if (Object.keys(changes).length === 0 && Object.keys(note).length === 0) return { ok: true };
    await audit(trx, { action: note["effective_on"] === undefined ? "policy_edited" : "policy_endorsed", entityType: "policy", entityId: policyId, fieldChanges: changes, metadata: note });
    const now = await find(trx, policyId);
    const changedFields = [...Object.keys(changes), ...(now.reporting_on === before.reporting_on ? [] : ["reporting_on"])].filter((field) => COMMISSION_INPUTS.has(field));
    if (changedFields.length > 0) await events.publish(trx, { name: "PolicyEdited", policyId, changedFields });
    return { ok: true };
  }

  return {
    getPolicy: find,

    /** AP-00 registers COM-04's answer here (port `CutAndPayExposure`). */
    registerCutAndPayExposure(port: CutAndPayExposure): void {
      exposure = port;
    },

    async draftFromQuote(trx: Db, actor: Principal, quoteId: string, rules: BookingRulesInForce): Promise<PolicyDraft> {
      if (!rules.quoteConversion) throw problem("conversion_disabled", { status: 403, detail: "Booking a policy from a quote is switched off." });
      if (!isStaff(actor)) {
        if (actor.partnerId === undefined) throw problem("forbidden");
        await partners.assertCanBook(trx, actor.partnerId, actor, rules.selfBooking);
      }
      const quote = await findQuote(trx, quoteId, isStaff(actor) ? { anyOwner: true } : { ownerUserId: actor.userId });
      if (quote === undefined) throw problem("not_found");
      if (await isExpired(trx, quote.pricing_on, rules)) throw problem("quote_expired", { status: 409, detail: "This quote is no longer valid. Calculate it again first." });
      const subject = await findQuoteSubject(trx, quoteId);
      return {
        source_quote_id: quote.quote_id, vehicle_class: quote.vehicle_class_code, cover_type: quote.cover_type,
        total_od: quote.total_own_damage_amount, total_tp: quote.total_third_party_amount, net_premium: quote.net_premium_amount,
        ...(quote.insurer_id === null ? {} : { insurer_id: quote.insurer_id }),
        ...(subject?.insured_name == null ? {} : { insured_name: subject.insured_name }),
        ...(subject?.vehicle_registration_number == null ? {} : { vehicle_no: subject.vehicle_registration_number }),
      };
    },

    async bookPolicy(trx: Db, actor: Principal, input: BookingInput, rules: BookingRulesInForce): Promise<BookOutcome> {
      const partnerId = isStaff(actor) ? input.partner_id : actor.partnerId;
      if (partnerId === undefined) throw problem("validation_failed", { errors: { partner_id: ["Required"] } });
      await partners.assertCanBook(trx, partnerId, actor, rules.selfBooking);
      check(input, rules);
      if (input.payment_type === "cut_and_pay") await assertCutAndPay(trx, partnerId, rules);
      const insurer = await findInsurer(trx, input.insurer_id);
      if (insurer?.isActive !== true || !insurer.linesOfBusiness.includes(input.line_of_business)) {
        throw problem("validation_failed", { errors: { insurer_id: ["Expected an active insurer of this line of business"] } });
      }
      const warnings: string[] = [];
      if (input.source_quote_id !== undefined) {
        const quote = rules.quoteConversion ? await findQuote(trx, input.source_quote_id, isStaff(actor) ? { anyOwner: true } : { ownerUserId: actor.userId }) : undefined;
        if (quote === undefined) throw problem("validation_failed", { errors: { source_quote_id: ["Not a quote that can be converted"] } });
        if (await isExpired(trx, quote.pricing_on, rules)) warnings.push("quote_expired");
      }
      if (input.renewal_of_policy_id !== undefined) {
        const earlier = await selectPolicies(trx).where("p.policy_id", "=", input.renewal_of_policy_id).where("p.partner_id", "=", partnerId).where("p.status", "=", "booked").executeTakeFirst();
        if (earlier === undefined || input.policy_start_on <= earlier.policy_start_on) throw problem("validation_failed", { errors: { renewal_of_policy_id: ["Not an earlier policy of this partner"] } });
      }
      if (await takenElsewhere(trx, input.insurer_id, input.insurer_policy_number, partnerId)) {
        await audit(trx, { action: "policy_number_cross_partner", entityType: "partner", entityId: partnerId, metadata: { insurer_id: input.insurer_id, insurer_policy_number: input.insurer_policy_number } });
        return { ok: false };
      }
      const holder = await findOrCreate(trx, partnerId, input.policyholder);
      if (holder.nameDiffers) warnings.push("policyholder_name_differs");
      const { policy_id: policyId } = await stored(trx.insertInto("policies.policies").values({
        partner_id: partnerId, insurer_id: input.insurer_id, policyholder_id: holder.policyholderId, insurer_policy_number: input.insurer_policy_number,
        line_of_business: input.line_of_business, product: input.product ?? null, net_premium_amount: input.net_premium_amount, payment_type: input.payment_type,
        policy_start_on: input.policy_start_on, policy_end_on: input.policy_end_on, issued_on: input.issued_on ?? null, sum_insured_amount: input.sum_insured_amount ?? null,
        source_quote_id: input.source_quote_id ?? null, renewal_of_policy_id: input.renewal_of_policy_id ?? null, created_by_user_id: actor.userId,
      }).returning("policy_id").executeTakeFirstOrThrow());
      if (input.motor !== undefined) {
        await trx.insertInto("policies.motor").values({ policy_id: policyId, ...input.motor, vehicle_subtype: input.motor.vehicle_subtype ?? null, engine_capacity_cc: input.motor.engine_capacity_cc ?? null }).execute();
      }
      await audit(trx, { action: "policy_booked", entityType: "policy", entityId: policyId, metadata: { partner_id: partnerId, line_of_business: input.line_of_business } });
      await events.publish(trx, { name: "PolicyBooked", policyId, partnerId });
      return { ok: true, policyId, warnings };
    },

    editPolicy: (trx: Db, policyId: string, patch: PolicyPatch, rules: BookingRulesInForce) => edit(trx, policyId, patch, rules),

    endorsePolicy: (trx: Db, policyId: string, effectiveOn: string, reason: string, patch: PolicyPatch, rules: BookingRulesInForce) =>
      edit(trx, policyId, patch, rules, { effective_on: effectiveOn, reason }),

    async cancelPolicy(trx: Db, policyId: string, cancelledOn: string, reason: string): Promise<void> {
      const policy = await find(trx, policyId);
      if (cancelledOn < policy.policy_start_on || cancelledOn > policy.policy_end_on) {
        throw problem("validation_failed", { errors: { cancelled_on: ["Must be within the policy period"] } });
      }
      const changed = await trx.updateTable("policies.policies").set({ status: "cancelled", cancelled_on: cancelledOn })
        .where("policy_id", "=", policyId).where("status", "=", "booked").executeTakeFirst();
      if (changed.numUpdatedRows === 0n) throw problem("invalid_transition", { status: 409, detail: "The policy is already cancelled." });
      await audit(trx, { action: "policy_cancelled", entityType: "policy", entityId: policyId, fieldChanges: { status: { before: "booked", after: "cancelled" } }, metadata: { cancelled_on: cancelledOn, reason } });
      await events.publish(trx, { name: "PolicyCancelled", policyId, cancelledOn });
    },

    async listPolicies(trx: Db, query: ListQuery): Promise<PolicyRow[]> {
      let rows = selectPolicies(trx);
      if (query.partner !== undefined) rows = rows.where("p.partner_id", "=", query.partner);
      if (query.insurer !== undefined) rows = rows.where("p.insurer_id", "=", query.insurer);
      if (query.lob !== undefined) rows = rows.where("p.line_of_business", "=", query.lob);
      if (query.status !== undefined) rows = rows.where("p.status", "=", query.status);
      if (query.vehicleClass !== undefined) rows = rows.where("m.vehicle_class_code", "=", query.vehicleClass);
      if (query.coverType !== undefined) rows = rows.where("m.cover_type", "=", query.coverType);
      if (query.reportFrom !== undefined) rows = rows.where("p.reporting_on", ">=", query.reportFrom);
      if (query.reportTo !== undefined) rows = rows.where("p.reporting_on", "<=", query.reportTo);
      if (query.startFrom !== undefined) rows = rows.where("p.policy_start_on", ">=", query.startFrom);
      if (query.startTo !== undefined) rows = rows.where("p.policy_start_on", "<=", query.startTo);
      if (query.q !== undefined) {
        const text = query.q.toUpperCase();
        const plate = text.replace(/[\s-]+/g, "");
        rows = rows.where(sql<boolean>`(strpos(p.insurer_policy_number, ${text}) > 0 or strpos(m.vehicle_registration_number, ${plate}) > 0
          or exists (select 1 from policies.policyholders h where h.policyholder_id = p.policyholder_id and strpos(upper(h.full_name), ${text}) > 0))`);
      }
      if (query.before !== undefined) rows = rows.where("p.policy_id", "<", query.before);
      return rows.orderBy("p.policy_id", "desc").limit(query.limit).execute();
    },

    holderOf: (trx: Db, policy: Pick<PolicyRow, "policyholder_id">) => getPolicyholder(trx, policy.policyholder_id),

    /**
     * Policies whose renewal is open and whose reminder day has come: `days` before the end, or up to `lateDays` days after that day,
     * so that a day without a worker is made up for. `reminder_on` is the latest of those days (IST date); one reminder covers it.
     */
    async endingIn(trx: Db, days: readonly number[], lateDays: number) {
      const left = sql<number>`(p.policy_end_on - (now() at time zone 'Asia/Kolkata')::date)`;
      const reminderOn = sql<string | null>`(select (p.policy_end_on - min(d))::text from unnest(${days}::int[]) as d where d - ${left} between 0 and ${lateDays}::int and ${left} >= 0)`;
      return trx.selectFrom("policies.renewal_states as s").innerJoin("policies.policies as p", "p.policy_id", "s.policy_id")
        .select(["p.policy_id", "p.partner_id", "p.insurer_policy_number", "p.policy_end_on", reminderOn.as("reminder_on")]).where("s.state", "in", ["due", "quoted"])
        .where(reminderOn, "is not", null).orderBy("p.policy_id").execute();
    },

    /** The user who booked the policy (AP-00: a partner is not told of a policy they booked themselves). */
    async bookedBy(trx: Db, policyId: string): Promise<string> {
      const row = await trx.selectFrom("policies.policies").select("created_by_user_id").where("policy_id", "=", policyId).executeTakeFirst();
      if (row === undefined) throw problem("not_found");
      return row.created_by_user_id;
    },

    async numbersOf(trx: Db, policyIds: readonly string[]): Promise<Map<string, string>> {
      if (policyIds.length === 0) return new Map();
      const rows = await trx.selectFrom("policies.policies").select(["policy_id", "insurer_policy_number"]).where("policy_id", "in", [...new Set(policyIds)]).execute();
      return new Map(rows.map((row) => [row.policy_id, row.insurer_policy_number]));
    },

    async changedSince(trx: Db, since: Date): Promise<string[]> {
      return (await trx.selectFrom("policies.policies as p").leftJoin("policies.motor as m", "m.policy_id", "p.policy_id").select("p.policy_id")
        .where(sql<boolean>`greatest(p.updated_at, m.updated_at) >= ${since.toISOString()}::timestamptz`).orderBy("p.policy_id").execute()).map((row) => row.policy_id);
    },

    async getCommissionInputs(trx: Db, policyId: string): Promise<CommissionInputs> {
      const row = await find(trx, policyId);
      const motor = motorOf(row);
      const { vehicle_registration_number: _number, vehicle_model: _model, ...matching } = motor ?? ({} as MotorInput);
      return { policyId, partnerId: row.partner_id, insurerId: row.insurer_id, lineOfBusiness: row.line_of_business, product: row.product, paymentType: row.payment_type,
        status: row.status, reportingOn: row.reporting_on ?? row.policy_start_on, policyStartOn: row.policy_start_on, updatedAt: row.changed_at, netPremiumAmount: row.net_premium_amount, motor: motor === undefined ? null : matching };
    },
  };
}
