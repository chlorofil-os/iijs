/** POL-02 the routes of doc 06 §6: list, book, read, correct, cancel, endorse and the documents of a policy. */
import { z } from "zod";
import { accessFor, actorOf, isStaff, principalOf, requireModule } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { DOCUMENT_TYPES, type DocumentOwnerPolicy, type Documents, type UploadDocumentType } from "../../platform/documents/index.js";
import { filterShape, filtersOf, formatInstant, isoDate, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import type { Partners } from "../../partners/partners/index.js";
import { getPolicyholder } from "../policyholders/index.js";
import { bookingSchema, motorSchema, patchSchema } from "./rules.js";
import type { Booking, BookingRulesInForce, PolicyRow } from "./service.js";

export interface BookingRoutesDeps {
  db: Database;
  booking: Booking;
  partners: Partners;
  documents: Documents;
  rulesInForce: () => Promise<BookingRulesInForce>;
}

const REJECTED = "This policy cannot be booked. Contact support.";
const MOTOR_ONLY: ReadonlySet<string> = new Set(["rc", "vehicle_photo"]);
const reason = z.string().trim().min(1).max(500);
const cancelBody = z.strictObject({ cancelled_on: isoDate, reason });
const endorseBody = z.strictObject({ effective_on: isoDate, reason, changes: patchSchema.refine((value) => Object.keys(value).length > 0, "Name at least one change") });
/** The filters of `GET /policies`, also those of its export (RPT-01 `GET /policies/export`). */
export const policyListFilters = filterShape({
  partner: z.uuid(), insurer: z.uuid(), lob: z.enum(["motor", "health", "non_motor"]), vehicle_class: motorSchema.shape.vehicle_class_code, cover_type: motorSchema.shape.cover_type,
  status: z.enum(["booked", "cancelled"]), report_from: isoDate, report_to: isoDate, start_from: isoDate, start_to: isoDate, q: z.string().trim().min(2).max(100),
});
const listQuery = z.object({ ...pageShape, ...policyListFilters });

/** Staff handle every policy's documents; a partner reads and adds to its own. Row level security has already chosen the policies. */
export const policyDocumentPolicy: DocumentOwnerPolicy = {
  canUpload: async (p) => p.roles.some((role) => role === "operations" || role === "super_admin") || (p.roles.includes("partner") && p.partnerId !== undefined),
  canRead: async (p) => p.roles.some((role) => role === "operations" || role === "finance" || role === "super_admin") || (p.roles.includes("partner") && p.partnerId !== undefined),
  canVerify: async (p) => p.roles.some((role) => role === "operations" || role === "super_admin"),
};

function json(row: PolicyRow) {
  const { cover_type, vehicle_class_code, vehicle_subtype, fuel_type, vehicle_registration_number, vehicle_make, vehicle_model, seat_count, engine_capacity_cc,
    own_damage_premium_amount, third_party_premium_amount, changed_at: _changed, ...policy } = row;
  return { ...policy, created_at: formatInstant(new Date(row.created_at)), updated_at: formatInstant(new Date(row.updated_at)),
    motor: cover_type === null ? null : { cover_type, vehicle_class_code, vehicle_subtype, fuel_type, vehicle_registration_number, vehicle_make, vehicle_model, seat_count,
      engine_capacity_cc, own_damage_premium_amount, third_party_premium_amount } };
}

function idOf(value: string | undefined): string {
  if (!z.uuid().safeParse(value).success || value === undefined) throw problem("not_found");
  return value;
}

const present = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };

export function bookingRoutes({ db, booking, partners, documents, rulesInForce }: BookingRoutesDeps): Route[] {
  async function detail(trx: Db, policyId: string) {
    const row = await booking.getPolicy(trx, policyId);
    const { partner_id: _partner, policyholder_id, full_name, mobile_number, email_address, postal_address } = await getPolicyholder(trx, row.policyholder_id);
    return { ...json(row), policyholder: { policyholder_id, full_name, mobile_number, email_address, postal_address } };
  }

  return [
    route({ method: "GET", path: "/policies", access: accessFor("GET", "/policies"), query: listQuery,
      handler: ({ request, query }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "policies");
        const page = pageOf(query);
        const { vehicle_class, cover_type, report_from, report_to, start_from, start_to, ...rest } = filtersOf(query);
        const before = page.after === undefined ? undefined : z.uuid().safeParse(page.after.id);
        if (before?.success === false) throw problem("bad_request");
        const rows = await booking.listPolicies(trx, { limit: page.limit, ...present({ ...rest, vehicleClass: vehicle_class, coverType: cover_type, reportFrom: report_from,
          reportTo: report_to, startFrom: start_from, startTo: start_to, before: before?.data }) } as never);
        const result = paginate(rows, page, (row) => ({ id: row.policy_id }));
        return { data: result.data.map(json), meta: result.meta };
      }) }),

    route({ method: "POST", path: "/policies", access: accessFor("POST", "/policies"), body: bookingSchema,
      handler: async ({ request, reply, body }) => {
        const rules = await rulesInForce();
        const answer = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "policies");
          const outcome = await booking.bookPolicy(trx, principalOf(request), body, rules);
          return outcome.ok ? { ...(await detail(trx, outcome.policyId)), warnings: outcome.warnings } : null;
        });
        if (answer === null) throw problem("booking_rejected", { status: 422, detail: REJECTED });
        void reply.code(201);
        return answer;
      } }),

    route({ method: "POST", path: "/quotes/:id/convert", access: accessFor("POST", "/quotes/:id/convert"),
      handler: async ({ request, reply, params }) => {
        const rules = await rulesInForce();
        void reply.header("cache-control", "no-store");
        return db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "policies");
          return booking.draftFromQuote(trx, principalOf(request), idOf(params["id"]), rules);
        });
      } }),

    route({ method: "GET", path: "/policies/:id", access: accessFor("GET", "/policies/:id"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "policies");
        return detail(trx, idOf(params["id"]));
      }) }),

    route({ method: "PATCH", path: "/policies/:id", access: accessFor("PATCH", "/policies/:id"), body: patchSchema,
      handler: async ({ request, params, body }) => {
        const id = idOf(params["id"]);
        const rules = await rulesInForce();
        const answer = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "policies");
          return (await booking.editPolicy(trx, id, body, rules)).ok ? detail(trx, id) : null;
        });
        if (answer === null) throw problem("booking_rejected", { status: 422, detail: REJECTED });
        return answer;
      } }),

    route({ method: "POST", path: "/policies/:id/endorse", access: accessFor("POST", "/policies/:id/endorse"), body: endorseBody,
      handler: async ({ request, params, body }) => {
        const id = idOf(params["id"]);
        const rules = await rulesInForce();
        const answer = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "policies");
          return (await booking.endorsePolicy(trx, id, body.effective_on, body.reason, body.changes, rules)).ok ? detail(trx, id) : null;
        });
        if (answer === null) throw problem("booking_rejected", { status: 422, detail: REJECTED });
        return answer;
      } }),

    route({ method: "POST", path: "/policies/:id/cancel", access: accessFor("POST", "/policies/:id/cancel"), body: cancelBody,
      handler: ({ request, params, body }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "policies");
        const id = idOf(params["id"]);
        await booking.cancelPolicy(trx, id, body.cancelled_on, body.reason);
        return detail(trx, id);
      }) }),

    route({ method: "GET", path: "/policies/:id/documents", access: accessFor("GET", "/policies/:id/documents"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "policies");
        const { policy_id: policyId } = await booking.getPolicy(trx, idOf(params["id"]));
        return { data: await documents.list(trx, principalOf(request), { policyId }) };
      }) }),

    route({ method: "POST", path: "/policies/:id/documents", access: accessFor("POST", "/policies/:id/documents"),
      handler: async ({ request, params, reply }) => {
        const principal = principalOf(request);
        const id = idOf(params["id"]);
        const upload = await documents.readUpload(request);
        const type = upload.fields["document_type"] as UploadDocumentType;
        if (!(DOCUMENT_TYPES.policy as readonly string[]).includes(type)) throw problem("validation_failed", { errors: { document_type: [`must be one of ${DOCUMENT_TYPES.policy.join(", ")}`] } });
        const rules = await rulesInForce();
        const stored = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "policies");
          const policy = await booking.getPolicy(trx, id);
          if (!isStaff(principal)) await partners.assertCanBook(trx, policy.partner_id, principal, rules.selfBooking);
          if (MOTOR_ONLY.has(type) && policy.line_of_business !== "motor") throw problem("validation_failed", { errors: { document_type: ["Only a motor policy has this document"] } });
          return documents.upload(trx, principal, { policyId: id }, type, upload);
        });
        void reply.code(201);
        return stored;
      } }),
  ];
}
