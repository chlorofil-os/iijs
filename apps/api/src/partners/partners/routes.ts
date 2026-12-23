/** PRT-01 the routes of doc 06 §5: list, create, read, change, status and invite. Staff see every partner, a partner itself. */
import { z } from "zod";
import { accessFor, actorOf, isStaff, principalOf, requireModule } from "../../platform/authz/index.js";
import type { Principal } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import { filterShape, filtersOf, formatInstant, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import type { InviteSender, User, Users } from "../../iam/users/index.js";
import { PARTNER_STATUSES, PARTNER_TYPES, type Partner, type Partners } from "./service.js";

export interface PartnerRoutesDeps {
  db: Database;
  users: Users;
  partners: Partners;
  invite: InviteSender;
}

const uuid = z.uuid();
const name = z.string().trim().min(1).max(200).regex(/^[A-Za-z][A-Za-z -]*$/);
const pinCode = z.string().regex(/^[0-9]{6}$/, "Expected 6 digits");
const partnerType = z.enum(PARTNER_TYPES);
const createBody = z.strictObject({
  full_name: name, email_address: z.string().max(254).email(), mobile_number: z.string().regex(/^[6-9][0-9]{9}$/, "Expected a 10-digit mobile"),
  pin_code: pinCode, partner_type: partnerType.default("sales_person"),
});
const ownPatch = { organisation_name: z.string().trim().min(1).max(200).nullable().optional(), pin_code: pinCode.optional() };
const patchBody = z.strictObject({ ...ownPatch, full_name: name.optional(), partner_type: partnerType.optional(),
  is_self_booking_enabled: z.boolean().optional(), parent_partner_id: uuid.nullable().optional() });
const statusBody = z.strictObject({ to: z.enum(PARTNER_STATUSES), reason: z.string().trim().min(1).max(500) });
const listQuery = z.object({ ...pageShape, ...filterShape({ status: z.enum(PARTNER_STATUSES), partner_type: partnerType, q: z.string().regex(/^[0-9]{1,12}$/) }) });

/** The partner id in the path. Another partner's id is answered like one that does not exist. */
export function partnerIdOf(principal: Principal, value: string | undefined): string {
  const id = uuid.safeParse(value);
  if (!id.success || (!isStaff(principal) && principal.partnerId !== id.data)) throw problem("not_found");
  return id.data;
}

function json(partner: Partner, user: User | null) {
  return {
    partner_id: partner.partnerId, partner_code: partner.partnerCode, partner_type: partner.partnerType, status: partner.status,
    parent_partner_id: partner.parentPartnerId, is_self_booking_enabled: partner.isSelfBookingEnabled,
    is_solicitation_authorised: partner.isSolicitationAuthorised,
    full_name: user?.fullName ?? null, email_address: user?.emailAddress ?? null, mobile_number: user?.mobileNumber ?? null,
    organisation_name: user?.organisationName ?? null, pin_code: user?.pinCode ?? null, user_status: user?.status ?? null,
    created_at: formatInstant(new Date(partner.createdAt)), updated_at: formatInstant(new Date(partner.updatedAt)),
  };
}

export function partnerRoutes({ db, users, partners, invite }: PartnerRoutesDeps): Route[] {
  const answer = async (trx: Db, partner: Partner) => json(partner, await users.getUser(trx, partner.userId));
  return [
    route({ method: "GET", path: "/partners", access: accessFor("GET", "/partners"), query: listQuery,
      handler: ({ request, query }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "partners");
        const page = pageOf(query);
        const { partner_type: type, status, q } = filtersOf(query);
        const before = page.after === undefined ? undefined : uuid.safeParse(page.after.id);
        if (before?.success === false) throw problem("bad_request");
        const rows = await partners.listPartners(trx, { limit: page.limit, ...(status === undefined ? {} : { status }),
          ...(type === undefined ? {} : { partnerType: type }), ...(q === undefined ? {} : { q }), ...(before === undefined ? {} : { before: before.data }) });
        const result = paginate(rows, page, (partner) => ({ id: partner.partnerId }));
        const data = [];
        for (const partner of result.data) data.push(await answer(trx, partner));
        return { data, meta: result.meta };
      }) }),

    route({ method: "POST", path: "/partners", access: accessFor("POST", "/partners"), body: createBody,
      handler: async ({ request, reply, body }) => {
        const { partner, user } = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "partners");
          return partners.createPartner(trx, { fullName: body.full_name, emailAddress: body.email_address, mobileNumber: body.mobile_number,
            pinCode: body.pin_code, partnerType: body.partner_type });
        });
        const sent = await invite(user, principalOf(request).userId);
        void reply.code(201);
        return { ...json(partner, user), invite_sent: sent };
      } }),

    route({ method: "GET", path: "/partners/:id", access: accessFor("GET", "/partners/:id"),
      handler: ({ request, params }) => db.withTransaction(actorOf(request), async (trx) => {
        await requireModule(trx, "partners");
        return answer(trx, await partners.getPartner(trx, partnerIdOf(principalOf(request), params["id"])));
      }) }),

    route({ method: "PATCH", path: "/partners/:id", access: accessFor("PATCH", "/partners/:id"), body: patchBody,
      handler: async ({ request, params, body }) => {
        const hierarchy = await partners.hierarchyEnabled();
        return db.withTransaction(actorOf(request), async (trx) => {
        const principal = principalOf(request);
        await requireModule(trx, "partners");
        const id = partnerIdOf(principal, params["id"]);
        const staffOnly = Object.keys(body).filter((key) => !Object.hasOwn(ownPatch, key));
        if (!isStaff(principal) && staffOnly.length > 0) {
          throw problem("forbidden", { errors: Object.fromEntries(staffOnly.map((key) => [key, ["Only staff can change this"]])) });
        }
        if (body.parent_partner_id !== undefined) {
          if (!principal.roles.includes("super_admin")) throw problem("forbidden", { errors: { parent_partner_id: ["Only an administrator can change this"] } });
          if (!hierarchy && body.parent_partner_id !== null) throw problem("conflict", { detail: "The partner hierarchy is switched off in the settings." });
          await partners.setParent(trx, id, body.parent_partner_id);
        }
        const partner = isStaff(principal)
          ? await partners.updateProfile(trx, id, { ...(body.partner_type === undefined ? {} : { partnerType: body.partner_type }),
              ...(body.is_self_booking_enabled === undefined ? {} : { isSelfBookingEnabled: body.is_self_booking_enabled }) })
          : await partners.getPartner(trx, id);
        const profile = { ...(body.full_name === undefined ? {} : { fullName: body.full_name }), ...(body.pin_code === undefined ? {} : { pinCode: body.pin_code }),
          ...(body.organisation_name === undefined ? {} : { organisationName: body.organisation_name }) };
        if (Object.keys(profile).length > 0) await users.updateUser(trx, partner.userId, profile);
        return answer(trx, partner);
        });
      } }),

    route({ method: "POST", path: "/partners/:id/status", access: accessFor("POST", "/partners/:id/status"), body: statusBody,
      handler: async ({ request, params, body }) => {
        const id = partnerIdOf(principalOf(request), params["id"]);
        const current = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "partners");
          return partners.getPartner(trx, id);
        });
        const gates = await partners.requiredGates(current.partnerType);
        return db.withTransaction(actorOf(request), async (trx) => answer(trx, await partners.changeStatus(trx, id, body.to, body.reason, gates)));
      } }),

    route({ method: "POST", path: "/partners/:id/invite", access: accessFor("POST", "/partners/:id/invite"),
      handler: async ({ request, params }) => {
        const principal = principalOf(request);
        const user = await db.withTransaction(actorOf(request), async (trx) => {
          await requireModule(trx, "partners");
          const partner = await partners.getPartner(trx, partnerIdOf(principal, params["id"]));
          return users.getUser(trx, partner.userId);
        });
        if (user === null) throw problem("not_found");
        if (user.status !== "invited") throw problem("conflict", { detail: "The partner has already accepted an invite." });
        return { invite_sent: await invite(user, principal.userId) };
      } }),
  ];
}
