/** QUO-02 quotes (specs/17 "## QUO-02"): saves a server-calculated quote, reads, lists and hides it. */
import { sql } from "kysely";
import { z } from "zod";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf, isStaff, principalOf, type Principal, requireModule } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { filterShape, filtersOf, formatInstant, isoDate, money, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
export { quoteSubjectsPurger } from "./purger.js";
export { quoteAnonymiser, quoteExporter } from "./privacy.js";
import { assertRoundingAllowed, calculation, pricing } from "../calculation/index.js";
import { isVehicleClass } from "../../catalog/catalog/index.js";

const id = z.string().uuid();
const saveBody = calculation.extend({
  source_workspace_id: id, source_card_id: id, client_request_id: id,
  insured_name: z.string().trim().max(200).regex(/^[A-Za-z][A-Za-z .-]*$/).optional(),
  vehicle_no: z.string().max(30).transform(s => s.toUpperCase().replace(/[\s-]+/g, ""))
    .pipe(z.string().regex(/^(?:[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$/)).optional(),
});

export function quoteId(value: string | undefined) {
  if (!id.safeParse(value).success || !value) throw problem("not_found");
  return value;
}

export type PdfStatus = "pending" | "ready" | "failed";

/** The documents of a quote (QUO-03), handed in by the composition root; `requestPdf` queues in the caller's transaction. */
export interface QuoteDocumentsPort {
  requestPdf(tx: Db, quoteId: string): Promise<void>;
  pdfStatus(tx: Db, quoteId: string): Promise<PdfStatus>;
  endSharing(tx: Db, quoteId: string): Promise<void>;
}

/** What a caller may see of a quote: one of its own, or with `anyOwner` one of anybody. */
export type QuoteScope = { ownerUserId: string } | { anyOwner: true };

/** The stored row of a quote, or undefined when the scope does not reach it. */
export async function findQuote(tx: Db, quoteId: string, scope: QuoteScope) {
  let query = tx.selectFrom("quotes.quotes").selectAll().where("quote_id", "=", quoteId);
  if ("ownerUserId" in scope) query = query.where("owner_user_id", "=", scope.ownerUserId);
  return query.executeTakeFirst();
}

export type QuoteRecord = NonNullable<Awaited<ReturnType<typeof findQuote>>>;

/** The insured's name and registration number, while retention keeps them. Personal data. */
export async function findQuoteSubject(tx: Db, quoteId: string) {
  return tx.selectFrom("quotes.subjects").select(["insured_name", "vehicle_registration_number"])
    .where("quote_id", "=", quoteId).executeTakeFirst();
}

async function answer(tx: Db, documents: QuoteDocumentsPort, q: QuoteRecord) {
  return {
    id: q.quote_id, rate_card_id: q.rate_card_id, rate_card_checksum: q.rate_card_checksum,
    guideline_id: q.guideline_id, guideline_checksum: q.guideline_checksum,
    insurer_id: q.insurer_id ?? undefined, insurer_override_id: q.insurer_override_id ?? undefined,
    insurer_override_checksum: q.insurer_override_checksum ?? undefined,
    engine_version: q.engine_version, rounding_policy: q.rounding_policy, as_of: q.pricing_on,
    lines: q.premium_lines, disclosure_sections: q.disclosure_sections ?? [],
    total_od: q.total_own_damage_amount, total_tp: q.total_third_party_amount,
    ...(q.gst_groups === null ? {} : { gst: q.gst_groups }),
    net_premium: q.net_premium_amount, gst_total: q.gst_total_amount, final_premium: q.final_premium_amount,
    created_at: formatInstant(new Date(q.created_at)), pdf: { status: await documents.pdfStatus(tx, q.quote_id) },
  };
}

/** People behind quotes, for the list of staff. */
export interface QuoteOwnersPort {
  idsOf(tx: Db, text: string): Promise<string[]>;
  namesOf(tx: Db, userIds: readonly string[]): Promise<Map<string, string>>;
}

interface QuoteServices {
  owners: QuoteOwnersPort;
  validityDays: () => Promise<number>;
  events: Events;
  quoteDocuments: QuoteDocumentsPort;
}

export async function saveQuote(tx: Db, { events, quoteDocuments }: Pick<QuoteServices, "events" | "quoteDocuments">, principal: Pick<Principal, "userId" | "roles">,
  body: z.infer<typeof saveBody>) {
  const owner = principal.userId;
  const existing = async () => {
    const row = await tx.selectFrom("quotes.quotes").selectAll().where("owner_user_id", "=", owner)
      .where("client_request_id", "=", body.client_request_id).executeTakeFirst();
    return row && answer(tx, quoteDocuments, row);
  };
  const replay = await existing();
  if (replay) return { created: false, quote: replay };
  // After the replay: a repeat of a save already made answers with that quote, as before.
  assertRoundingAllowed(principal, body);
  await requireModule(tx, "quotations");
  const price = await pricing(tx, body.as_of);
  const { result, rateCardId, guidelineId, overrideId } = await price(body);
  const { meta, totals, inputs } = result;
  const inserted = await tx.insertInto("quotes.quotes").values({
    owner_user_id: owner, client_request_id: body.client_request_id,
    source_workspace_id: body.source_workspace_id, source_workspace_card_id: body.source_card_id,
    vehicle_class_code: inputs.vehicle_class, cover_type: inputs.policy_variant, pricing_on: meta.as_of,
    rate_card_id: rateCardId, rate_card_checksum: meta.rate_card_checksum,
    guideline_id: guidelineId, guideline_checksum: meta.guideline_checksum,
    insurer_id: meta.insurer_id, insurer_override_id: overrideId ?? null,
    insurer_override_checksum: meta.insurer_override_checksum, engine_version: meta.engine, rounding_policy: meta.rounding,
    calculation_inputs: JSON.stringify({ ...inputs, as_of: meta.as_of }), premium_lines: JSON.stringify(result.lines),
    disclosure_sections: JSON.stringify(totals.disclosure_sections), gst_groups: JSON.stringify(totals.gst),
    total_own_damage_amount: totals.total_od, total_third_party_amount: totals.total_tp,
    net_premium_amount: totals.net_premium, gst_total_amount: totals.gst_total, final_premium_amount: totals.final_premium,
  }).onConflict(c => c.columns(["owner_user_id", "client_request_id"]).doNothing()).returning("quote_id").executeTakeFirst();
  if (inserted) {
    const quoteId = inserted.quote_id;
    if (body.insured_name || body.vehicle_no) {
      await tx.insertInto("quotes.subjects").values({ quote_id: quoteId, insured_name: body.insured_name ?? null,
        vehicle_registration_number: body.vehicle_no ?? null }).execute();
    }
    await audit(tx, { action: "quote_saved", entityType: "quote", entityId: quoteId });
    await events.publish(tx, { name: "QuoteSaved", quoteId, ownerUserId: owner });
    await quoteDocuments.requestPdf(tx, quoteId);
  }
  const quote = await existing();
  if (!quote) throw new Error("Missing saved quote");
  return { created: !!inserted, quote };
}

const listQuery = z.object({ ...pageShape, ...filterShape({
  vehicle_class: z.string().refine(isVehicleClass, "Unknown vehicle class"), cover_type: calculation.shape.policy_variant, from: isoDate, to: isoDate,
  q: z.string().trim().min(1).max(200),
  owner: z.string().trim().min(2).max(100), mine: z.enum(["true", "false"]), insurer: id, premium_min: money, premium_max: money, validity: z.enum(["valid", "expired"]),
}), sort: z.enum(["-created_at", "created_at", "-final_premium", "final_premium"]).default("-created_at") });
const MAX_OWNERS = 500;
const cursor = z.object({ value: z.string().max(40), id });

export function quoteRoutes(db: Database, services: QuoteServices) {
  return [
    route({ method: "POST", path: "/quotes", access: accessFor("POST", "/quotes"), body: saveBody, idempotent: true,
      handler: async ({ request, reply, body, idempotencyKey }) => {
        if (idempotencyKey && idempotencyKey !== body.client_request_id) {
          throw problem("validation_failed", { errors: { client_request_id: ["Must equal the Idempotency-Key"] } });
        }
        const saved = await db.withTransaction(actorOf(request), tx =>
          saveQuote(tx, services, principalOf(request), body));
        void reply.code(saved.created ? 201 : 200);
        return saved.quote;
      } }),
    route({ method: "GET", path: "/quotes/:id", access: accessFor("GET", "/quotes/:id"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async tx => {
        const principal = principalOf(request);
        const quote = await findQuote(tx, quoteId(params["id"]), isStaff(principal) ? { anyOwner: true } : { ownerUserId: principal.userId });
        if (!quote) throw problem("not_found");
        return answer(tx, services.quoteDocuments, quote);
      }) }),
    route({ method: "DELETE", path: "/quotes/:id", access: accessFor("DELETE", "/quotes/:id"),
      handler: async ({ request, params, reply }) => {
        const key = quoteId(params["id"]);
        await db.withTransaction(actorOf(request), async tx => {
          const owner = principalOf(request).userId;
          const changed = await tx.updateTable("quotes.quotes").set({ hidden_at: sql`now()` })
            .where("quote_id", "=", key).where("owner_user_id", "=", owner).where("hidden_at", "is", null).executeTakeFirst();
          if (changed.numUpdatedRows) {
            await services.quoteDocuments.endSharing(tx, key);
            await audit(tx, { action: "quote_hidden", entityType: "quote", entityId: key });
          } else if (!await findQuote(tx, key, { ownerUserId: owner })) throw problem("not_found");
        });
        void reply.code(204);
      } }),
    route({ method: "GET", path: "/quotes", access: accessFor("GET", "/quotes"), query: listQuery,
      handler: async ({ request, query }) => {
        const validityDays = await services.validityDays();
        return db.withTransaction(actorOf(request), async tx => {
          const principal = principalOf(request);
          const staff = isStaff(principal);
          const page = pageOf(query);
          const f = filtersOf(query);
          const today = sql`(now() at time zone 'Asia/Kolkata')::date`;
          const isValid = sql<boolean>`q.pricing_on + ${validityDays}::int >= ${today}`;
          let rows = tx.selectFrom("quotes.quotes as q").leftJoin("quotes.subjects as s", "s.quote_id", "q.quote_id").select(["q.quote_id as id", "q.vehicle_class_code as vehicle_class",
            "q.cover_type", "q.insurer_id", "q.owner_user_id", "s.insured_name", "s.vehicle_registration_number as vehicle_no", "q.final_premium_amount as final_premium", "q.created_at",
            sql<string>`(q.pricing_on + ${validityDays}::int)::text`.as("valid_until"), sql<string>`q.created_at::text`.as("created_key")]).where("q.hidden_at", "is", null);
          if (!staff || f.mine === "true") rows = rows.where("q.owner_user_id", "=", principal.userId);
          else if (f.owner) {
            const owners = await services.owners.idsOf(tx, f.owner);
            if (owners.length > MAX_OWNERS) throw problem("validation_failed", { errors: { "filter[owner]": ["Too many people match. Type more of the name."] } });
            rows = rows.where(sql<boolean>`q.owner_user_id = any (${owners}::uuid[])`);
          }
          if (f.vehicle_class) rows = rows.where("q.vehicle_class_code", "=", f.vehicle_class);
          if (f.cover_type) rows = rows.where("q.cover_type", "=", f.cover_type);
          if (f.insurer) rows = rows.where("q.insurer_id", "=", f.insurer);
          if (f.from) rows = rows.where("q.pricing_on", ">=", f.from);
          if (f.to) rows = rows.where("q.pricing_on", "<=", f.to);
          if (f.premium_min) rows = rows.where("q.final_premium_amount", ">=", f.premium_min);
          if (f.premium_max) rows = rows.where("q.final_premium_amount", "<=", f.premium_max);
          if (f.validity) rows = rows.where(f.validity === "valid" ? isValid : sql<boolean>`not (${isValid})`);
          if (f.q) rows = rows.where(sql<boolean>`(strpos(lower(s.insured_name), lower(${f.q})) > 0 or strpos(lower(s.vehicle_registration_number), lower(${f.q})) > 0 or right(q.quote_id::text, 8) = lower(${f.q}))`);
          const descending = query.sort.startsWith("-");
          const byPremium = query.sort.endsWith("final_premium");
          if (page.after) {
            const after = cursor.safeParse(page.after);
            const valid = after.success && (byPremium ? /^\d{1,10}\.\d{2}$/.test(after.data.value) : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/.test(after.data.value) && !Number.isNaN(Date.parse(after.data.value.slice(0, 10))));
            if (!valid) throw problem("bad_request");
            const key = byPremium ? sql`(${after.data.value}::numeric, ${after.data.id}::uuid)` : sql`(${after.data.value}::timestamptz, ${after.data.id}::uuid)`;
            rows = rows.where(sql<boolean>`(${sql.ref(byPremium ? "q.final_premium_amount" : "q.created_at")}, q.quote_id) ${sql.raw(descending ? "<" : ">")} ${key}`);
          }
          const order = descending ? "desc" as const : "asc" as const;
          const found = await rows.orderBy(byPremium ? "q.final_premium_amount" : "q.created_at", order).orderBy("q.quote_id", order).limit(page.limit).execute();
          const result = paginate(found, page, r => ({ id: r.id, value: byPremium ? r.final_premium : r.created_key }));
          const names = staff ? await services.owners.namesOf(tx, result.data.map(r => r.owner_user_id)) : undefined;
          return { ...result, data: result.data.map(({ created_key: _key, owner_user_id, insurer_id, insured_name, vehicle_no, ...r }) => ({
            ...r, created_at: formatInstant(new Date(r.created_at)), ...(insurer_id === null ? {} : { insurer_id }), ...(insured_name === null ? {} : { insured_name }), ...(vehicle_no === null ? {} : { vehicle_no }),
            ...(names === undefined ? {} : { owner: { user_id: owner_user_id, full_name: names.get(owner_user_id) ?? null } }),
          })) };
        });
      } }),
  ];
}
