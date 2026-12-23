/**
 * COM-02 rules (specs/18 "## COM-02"): commission rules as dated versions that a second person approves, and the one question
 * they answer: which rule applies to this policy. A proposal changes nothing: the version in force ends when the next is approved.
 * Two rules that fit equally well are a mistake to fix, never a sum.
 */
import { sql } from "kysely";
import { z } from "zod";
import { findInsurer } from "../../catalog/catalog/index.js";
import type { Partners } from "../../partners/partners/index.js";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, principalOf, requireModule, stepUpFor } from "../../platform/authz/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { filterShape, filtersOf, isoDate, money, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import type { Booking, CommissionInputs } from "../../policies/booking/index.js";
import type { RuleTerms } from "../tax-calc/index.js";
import { percent } from "../tax-rates/index.js";

/** `[from, to)`: "up to 1000" is `[0, 1001]`, so that exactly 1000 belongs to it. */
const range = z.tuple([z.number().int().min(0).max(1_000_000), z.number().int().positive().max(1_000_000).nullable()]).refine(([from, to]) => to === null || to > from, "Must not be empty");
const VEHICLE = ["vehicle_class_code", "vehicle_subtype", "fuel_type", "cover_type", "vehicle_make", "engine_capacity_cc_range", "seat_count_range"] as const;
const ruleBody = z.strictObject({
  rule_series_id: z.uuid().optional(), valid_from: isoDate, partner_id: z.uuid().optional(), partner_type: z.enum(["sales_person", "dealer", "advisor"]).optional(), insurer_id: z.uuid().optional(),
  line_of_business: z.enum(["motor", "health", "non_motor"]), vehicle_class_code: z.string().max(40).optional(), vehicle_subtype: z.string().max(40).optional(),
  fuel_type: z.enum(["petrol", "diesel", "cng_lpg", "electric"]).optional(), cover_type: z.enum(["comprehensive", "liability_only", "own_damage_only"]).optional(),
  engine_capacity_cc_range: range.optional(), seat_count_range: range.optional(), vehicle_make: z.string().trim().min(1).max(100).optional(),
  commission_basis: z.enum(["own_damage_third_party", "net_premium"]), own_damage_commission_percent: percent.default("0"), third_party_commission_percent: percent.default("0"),
  net_premium_commission_percent: percent.default("0"), flat_commission_amount: money.default("0.00"), priority: z.number().int().min(0).max(1000).default(0),
}).superRefine((rule, ctx) => {
  const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
  const zero = (value: string) => Number(value) === 0;
  if (rule.partner_id !== undefined && rule.partner_type !== undefined) bad("partner_type", "Name a partner or a kind of partner, not both");
  if (rule.line_of_business !== "motor") for (const key of VEHICLE) if (rule[key] !== undefined) bad(key, "Only for motor");
  if (rule.commission_basis === "net_premium") {
    if (!zero(rule.own_damage_commission_percent)) bad("own_damage_commission_percent", "Not used on the net premium basis");
    if (!zero(rule.third_party_commission_percent)) bad("third_party_commission_percent", "Not used on the net premium basis");
  } else {
    if (rule.line_of_business !== "motor") bad("commission_basis", "Only motor splits own damage and third party");
    if (!zero(rule.net_premium_commission_percent)) bad("net_premium_commission_percent", "Not used on this basis");
  }
});
type RuleInput = z.output<typeof ruleBody>;

const COLUMNS = ["rule_id", "rule_series_id", "partner_id", "partner_type", "insurer_id", "line_of_business", "vehicle_class_code", "vehicle_subtype", "fuel_type", "cover_type", "vehicle_make",
  "commission_basis", "own_damage_commission_percent", "third_party_commission_percent", "net_premium_commission_percent", "flat_commission_amount", "priority", "created_by_user_id",
  "approved_by_user_id", "approved_at", "scope_rank", "specificity_count"] as const;
const select = (trx: Db) => trx.selectFrom("commission.rules").select([...COLUMNS, sql<string>`lower(valid_during)::text`.as("valid_from"), sql<string | null>`upper(valid_during)::text`.as("valid_to"),
  sql<string | null>`engine_capacity_cc_range::text`.as("engine_capacity_cc_range"), sql<string | null>`seat_count_range::text`.as("seat_count_range")]);
export type Rule = Awaited<ReturnType<ReturnType<typeof select>["executeTakeFirstOrThrow"]>>;

export type Resolution = { kind: "rule"; rule: Rule } | { kind: "no_rule"; reason: "no_match" | "not_authorised" } | { kind: "tie"; rules: Rule[] };

export const termsOf = (rule: Rule): RuleTerms => ({ basis: rule.commission_basis as RuleTerms["basis"], ownDamagePercent: rule.own_damage_commission_percent, thirdPartyPercent: rule.third_party_commission_percent,
  netPremiumPercent: rule.net_premium_commission_percent, flatAmount: rule.flat_commission_amount });

/** Approved rules in force on the policy's start that fit it, best first. A fact the policy lacks fits only a rule that does not ask for it. */
function candidates(trx: Db, inputs: CommissionInputs, partnerType: string) {
  const { motor } = inputs;
  const optional = (column: string, value: string | number | null | undefined) => sql<boolean>`(${sql.ref(column)} is null or ${sql.ref(column)} = ${value ?? null})`;
  const within = (column: string, value: number | null | undefined) => sql<boolean>`(${sql.ref(column)} is null or ${sql.ref(column)} @> ${value ?? null}::int)`;
  return select(trx).where("approved_at", "is not", null).where(sql<boolean>`valid_during @> ${inputs.policyStartOn}::date`).where("line_of_business", "=", inputs.lineOfBusiness)
    .where(sql<boolean>`(partner_id = ${inputs.partnerId} or (partner_id is null and (partner_type is null or partner_type = ${partnerType})))`)
    .where(optional("insurer_id", inputs.insurerId)).where(optional("vehicle_class_code", motor?.vehicle_class_code)).where(optional("vehicle_subtype", motor?.vehicle_subtype))
    .where(optional("fuel_type", motor?.fuel_type)).where(optional("cover_type", motor?.cover_type)).where(within("engine_capacity_cc_range", motor?.engine_capacity_cc))
    .where(within("seat_count_range", motor?.seat_count)).where(sql<boolean>`(vehicle_make is null or lower(vehicle_make) = lower(${motor?.vehicle_make ?? null}))`)
    .orderBy("scope_rank", "desc").orderBy("specificity_count", "desc").orderBy("priority", "desc").orderBy("rule_id", "desc");
}

export type Rules = ReturnType<typeof createRules>;

/** `authorityHolds` checks the verified licence and its date at this moment, since the stored flag follows a daily job. */
export interface RulesDeps {
  partners: Partners;
  events: Events;
  authorityHolds: (trx: Db, partnerId: string) => Promise<boolean>;
}

export function createRules({ partners, events, authorityHolds }: RulesDeps) {
  async function resolve(trx: Db, inputs: CommissionInputs, alreadyEarned = false): Promise<Resolution> {
    const facts = await partners.getCommissionFacts(trx, inputs.partnerId);
    if (!alreadyEarned && !(facts.isAuthorisedToSolicit && (await authorityHolds(trx, inputs.partnerId)))) return { kind: "no_rule", reason: "not_authorised" };
    const [first, second] = await candidates(trx, inputs, facts.partnerType).limit(2).execute();
    if (first === undefined) return { kind: "no_rule", reason: "no_match" };
    const equal = second !== undefined && first.scope_rank === second.scope_rank && first.specificity_count === second.specificity_count && first.priority === second.priority;
    return equal ? { kind: "tie", rules: [first, second] } : { kind: "rule", rule: first };
  }

  return {
    resolve,

    async createRuleVersion(trx: Db, createdBy: string, input: RuleInput): Promise<Rule> {
      const { valid_from: from, rule_series_id: series, engine_capacity_cc_range: cc, seat_count_range: seats, ...rest } = input;
      if (input.insurer_id !== undefined && (await findInsurer(trx, input.insurer_id)) === null) throw problem("validation_failed", { errors: { insurer_id: ["Unknown insurer"] } });
      if (input.partner_id !== undefined) await partners.getPartner(trx, input.partner_id);
      if (series !== undefined) {
        const open = await select(trx).where("rule_series_id", "=", series).orderBy(sql`lower(valid_during)`, "desc").limit(1).executeTakeFirst();
        if (open === undefined) throw problem("validation_failed", { errors: { rule_series_id: ["Unknown series"] } });
      }
      const int4 = (value: RuleInput["seat_count_range"]) => (value === undefined ? null : sql`int4range(${value[0]}::int, ${value[1]}::int)`);
      try {
        const { rule_id: id } = await trx.insertInto("commission.rules").values({ ...rest, rule_series_id: series ?? sql`platform.uuid_v7()`, valid_during: sql`daterange(${from}::date, null)`,
          engine_capacity_cc_range: int4(cc), seat_count_range: int4(seats), created_by_user_id: createdBy } as never).returning("rule_id").executeTakeFirstOrThrow();
        await audit(trx, { action: "commission_rule_created", entityType: "commission_rule", entityId: id, metadata: { valid_from: from } });
        return await select(trx).where("rule_id", "=", id).executeTakeFirstOrThrow();
      } catch (error) {
        if (error instanceof DbConstraintError && error.constraintName === "fk_rules_vehicle_class_code") throw problem("validation_failed", { errors: { vehicle_class_code: ["Unknown class"] } });
        throw error;
      }
    },

    async approveRule(trx: Db, ruleId: string, approverId: string): Promise<Rule> {
      const rule = await select(trx).where("rule_id", "=", ruleId).forUpdate().executeTakeFirst();
      if (rule === undefined) throw problem("not_found");
      if (rule.approved_at !== null) throw problem("conflict", { detail: "The rule is already approved." });
      if (rule.created_by_user_id === approverId) throw problem("maker_checker_violation", { status: 409, detail: "Another person must approve this rule." });
      await trx.updateTable("commission.rules").set({ valid_during: sql`daterange(lower(valid_during), ${rule.valid_from}::date)` }).where("rule_series_id", "=", rule.rule_series_id).where("approved_at", "is not", null)
        .where(sql<boolean>`upper_inf(valid_during) and lower(valid_during) < ${rule.valid_from}::date`).execute();
      try {
        await trx.updateTable("commission.rules").set({ approved_by_user_id: approverId, approved_at: sql`now()` }).where("rule_id", "=", ruleId).execute();
      } catch (error) {
        if (error instanceof DbConstraintError && error.constraintName === "ex_rules_series_no_overlap") throw problem("rule_overlap", { status: 409, detail: "An approved version of this rule already covers that date." });
        throw error;
      }
      await audit(trx, { action: "commission_rule_approved", entityType: "commission_rule", entityId: ruleId });
      await events.publish(trx, { name: "CommissionRuleChanged", ruleId, seriesId: rule.rule_series_id });
      return select(trx).where("rule_id", "=", ruleId).executeTakeFirstOrThrow();
    },
  };
}

export function ruleRoutes({ db, rules, booking, partners }: { db: Database; rules: Rules; booking: Booking; partners: Partners }): Route[] {
  return [
    route({ method: "GET", path: "/commission-rules", access: accessFor("GET", "/commission-rules"), query: z.object(filterShape({ partner: z.uuid(), lob: z.enum(["motor", "health", "non_motor"]), on: isoDate, state: z.enum(["proposed", "approved"]) })),
      handler: ({ request, query }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "commissions");
        const { partner, lob, on, state } = filtersOf(query);
        let rows = select(trx);
        if (partner !== undefined) rows = rows.where("partner_id", "=", partner);
        if (lob !== undefined) rows = rows.where("line_of_business", "=", lob);
        if (on !== undefined) rows = rows.where(sql<boolean>`valid_during @> ${on}::date`);
        if (state !== undefined) rows = rows.where("approved_at", state === "approved" ? "is not" : "is", null);
        return { data: await rows.orderBy("rule_id", "desc").limit(500).execute() };
      }) }),
    route({ method: "POST", path: "/commission-rules", access: accessFor("POST", "/commission-rules"), body: ruleBody,
      handler: async ({ request, reply, body }) => {
        const rule = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "commissions");
          return rules.createRuleVersion(trx, principalOf(request).userId, body);
        });
        void reply.code(201);
        return rule;
      } }),
    route({ method: "POST", path: "/commission-rules/:id/approve", access: accessFor("POST", "/commission-rules/:id/approve"), stepUp: stepUpFor("POST", "/commission-rules/:id/approve"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "commissions");
        const id = z.uuid().safeParse(params["id"]);
        if (!id.success) throw problem("not_found");
        return rules.approveRule(trx, id.data, principalOf(request).userId);
      }) }),
    route({ method: "POST", path: "/commission-rules/resolve", access: accessFor("POST", "/commission-rules/resolve"), body: z.strictObject({ policy_id: z.uuid() }),
      handler: ({ request, body }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "commissions");
        const inputs = await booking.getCommissionInputs(trx, body.policy_id);
        const facts = await partners.getCommissionFacts(trx, inputs.partnerId);
        return { resolution: await rules.resolve(trx, inputs), candidates: await candidates(trx, inputs, facts.partnerType).limit(20).execute() };
      }) }),
  ];
}
