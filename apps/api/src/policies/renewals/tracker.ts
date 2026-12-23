/**
 * POL-05 the renewal list (specs/18 "## POL-05"): the policies that end soon or have just ended, what became of each, and the
 * decisions a person takes about them. The state is worked out by the view `policies.renewal_states` alone.
 */
import { sql } from "kysely";
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, isStaff, type Principal, principalOf, requireModule } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { filterShape, filtersOf, isoDate, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import type { Partners } from "../../partners/partners/index.js";
import { findQuote } from "../../quotes/quotes/index.js";

export const LOST_REASONS = ["price", "other_agent", "insurer_direct", "vehicle_sold", "not_reachable", "other"] as const;
const STATES = ["due", "quoted", "renewed", "lost"] as const;
const TODAY = sql`(now() at time zone 'Asia/Kolkata')::date`;
/** The list without dates: what ended in the last thirty days and what ends in the next sixty. */
const [BACK, AHEAD] = [30, 60];

const window = { from: isoDate, to: isoDate, partner: z.uuid() };
const listQuery = z.object({ ...pageShape, ...filterShape({ ...window, state: z.enum([...STATES, "open"]), q: z.string().trim().min(2).max(100) }) });
const totalsQuery = z.object(filterShape(window));
const lostBody = z.strictObject({ reason: z.enum(LOST_REASONS), note: z.string().trim().min(1).max(500).optional() }).refine((value) => value.reason !== "other" || value.note !== undefined, { path: ["note"], message: "Say what the reason is" });
const quoteBody = z.strictObject({ quote_id: z.uuid() });
const cursor = z.object({ on: isoDate, id: z.uuid() });

const select = (trx: Db) => trx.selectFrom("policies.renewal_states as s").innerJoin("policies.policies as p", "p.policy_id", "s.policy_id").leftJoin("policies.motor as m", "m.policy_id", "s.policy_id")
  .leftJoin("policies.policies as n", "n.policy_id", "s.renewed_by_policy_id").select(["p.policy_id", "p.partner_id", "p.insurer_id", "p.insurer_policy_number", "p.line_of_business", "p.net_premium_amount", "p.policy_end_on",
    "m.vehicle_registration_number", "s.state", "s.quote_id", "s.lost_reason", "s.lost_note", "s.renewed_by_policy_id", "n.insurer_policy_number as renewed_by_policy_number", sql<number>`(p.policy_end_on - ${TODAY})::int`.as("days_left")]);

export interface RenewalTrackerDeps {
  db: Database;
  partners: Pick<Partners, "codesOf">;
}

export function renewalRoutes({ db, partners }: RenewalTrackerDeps): Route[] {
  const between = (filters: { from?: string | undefined; to?: string | undefined }) => sql<boolean>`p.policy_end_on between coalesce(${filters.from ?? null}::date, ${TODAY} - ${sql.lit(BACK)}) and coalesce(${filters.to ?? null}::date, ${TODAY} + ${sql.lit(AHEAD)})`;

  async function find(trx: Db, value: string | undefined) {
    const id = z.uuid().safeParse(value);
    const row = id.success ? await select(trx).where("p.policy_id", "=", id.data).executeTakeFirst() : undefined;
    if (row === undefined) throw problem("not_found");
    const code = (await partners.codesOf(trx, [row.partner_id])).get(row.partner_id);
    return { ...row, partner_code: code ?? null };
  }

  async function decide(trx: Db, policyId: string | undefined, set: Record<string, unknown>, action: string, metadata: Record<string, string>) {
    const row = await find(trx, policyId);
    if (row.state === "renewed") throw problem("already_renewed", { status: 409, detail: "This policy has been renewed." });
    await trx.insertInto("policies.renewals").values({ policy_id: row.policy_id, partner_id: row.partner_id, ...set }).onConflict((conflict) => conflict.column("policy_id").doUpdateSet(set)).execute();
    await audit(trx, { action, entityType: "policy", entityId: row.policy_id, metadata });
    return find(trx, row.policy_id);
  }

  const within = <T>(work: (trx: Db, principal: Principal) => Promise<T>) => (request: Parameters<typeof actorOf>[0]): Promise<T> => db.withTransaction(actorOf(request), async (trx) => {
    await requireModule(trx, "renewals");
    return work(trx, principalOf(request));
  });

  return [
    route({ method: "GET", path: "/renewals", access: accessFor("GET", "/renewals"), query: listQuery,
      handler: ({ request, query }) => within(async (trx) => {
        const page = pageOf(query);
        const { state, partner, q, ...dates } = filtersOf(query);
        let rows = select(trx).where(between(dates));
        if (partner !== undefined) rows = rows.where("p.partner_id", "=", partner);
        if (state !== undefined) rows = state === "open" ? rows.where("s.state", "in", ["due", "quoted"]) : rows.where("s.state", "=", state);
        if (q !== undefined) {
          const text = q.toUpperCase();
          rows = rows.where(sql<boolean>`(strpos(p.insurer_policy_number, ${text}) > 0 or strpos(m.vehicle_registration_number, ${text.replace(/[\s-]+/g, "")}) > 0
            or exists (select 1 from policies.policyholders h where h.policyholder_id = p.policyholder_id and strpos(upper(h.full_name), ${text}) > 0))`);
        }
        if (page.after !== undefined) {
          const after = cursor.safeParse(page.after);
          if (!after.success) throw problem("bad_request");
          rows = rows.where(sql<boolean>`(p.policy_end_on, p.policy_id) > (${after.data.on}::date, ${after.data.id}::uuid)`);
        }
        const result = paginate(await rows.orderBy("p.policy_end_on").orderBy("p.policy_id").limit(page.limit).execute(), page, (row) => ({ on: row.policy_end_on, id: row.policy_id }));
        const codes = await partners.codesOf(trx, result.data.map((row) => row.partner_id));
        return { data: result.data.map((row) => ({ ...row, partner_code: codes.get(row.partner_id) ?? null })), meta: result.meta };
      })(request) }),
    route({ method: "GET", path: "/renewals/totals", access: accessFor("GET", "/renewals/totals"), query: totalsQuery,
      handler: ({ request, query }) => within(async (trx) => {
        const { partner, ...dates } = filtersOf(query);
        let rows = trx.selectFrom("policies.renewal_states as s").innerJoin("policies.policies as p", "p.policy_id", "s.policy_id").where(between(dates));
        if (partner !== undefined) rows = rows.where("p.partner_id", "=", partner);
        const found = await rows.select(["s.state", "s.lost_reason", sql<number>`count(*)::int`.as("count")]).groupBy(["s.state", "s.lost_reason"]).execute();
        const of = (state: string) => found.filter((row) => row.state === state).reduce((sum, row) => sum + row.count, 0);
        return { due: of("due"), quoted: of("quoted"), renewed: of("renewed"), lost: of("lost"), lost_reasons: Object.fromEntries(found.flatMap((row) => (row.state === "lost" && row.lost_reason !== null ? [[row.lost_reason, row.count]] : []))) };
      })(request) }),
    route({ method: "GET", path: "/renewals/:id", access: accessFor("GET", "/renewals/:id"), handler: ({ request, params }) => within((trx) => find(trx, params["id"]))(request) }),
    route({ method: "POST", path: "/renewals/:id/quote", access: accessFor("POST", "/renewals/:id/quote"), body: quoteBody,
      handler: ({ request, params, body }) => within(async (trx, principal) => {
        const quote = await findQuote(trx, body.quote_id, isStaff(principal) ? { anyOwner: true } : { ownerUserId: principal.userId });
        if (quote === undefined) throw problem("validation_failed", { errors: { quote_id: ["Not a saved quote of yours"] } });
        return decide(trx, params["id"], { quote_id: body.quote_id, lost_reason: null, lost_note: null, lost_at: null, lost_by_user_id: null }, "renewal_quoted", { quote_id: body.quote_id });
      })(request) }),
    route({ method: "POST", path: "/renewals/:id/lost", access: accessFor("POST", "/renewals/:id/lost"), body: lostBody,
      handler: ({ request, params, body }) => within((trx, principal) =>
        decide(trx, params["id"], { lost_reason: body.reason, lost_note: body.note ?? null, lost_at: new Date().toISOString(), lost_by_user_id: principal.userId }, "renewal_lost", { reason: body.reason }))(request) }),
    route({ method: "POST", path: "/renewals/:id/reopen", access: accessFor("POST", "/renewals/:id/reopen"), body: z.object({}),
      handler: ({ request, params }) => within((trx) => decide(trx, params["id"], { lost_reason: null, lost_note: null, lost_at: null, lost_by_user_id: null }, "renewal_reopened", {}))(request) }),
  ];
}
