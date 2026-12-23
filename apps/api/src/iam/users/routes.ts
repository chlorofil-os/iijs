// IAM-01 users, the routes (specs/16 "## IAM-01"; doc 06 §2 "Profile", §8 "Admin"):
// `GET/PATCH /me` (session) and `GET/POST/PATCH /users`, `/users/{id}/roles`,
// `POST /users/{id}/disable` (super_admin, step-up `user_admin`, audited).
import { z } from "zod";
import { ROLE_NAMES, accessFor, actorOf, principalOf, stepUpFor } from "../../platform/authz/index.js";
import type { Principal, RoleName } from "../../platform/authz/index.js";
import type { Database } from "../../platform/db/index.js";
import { filterShape, filtersOf, pageOf, pageShape, paginate, problem, route } from "../../platform/http/index.js";
import type { Route } from "../../platform/http/index.js";
import { inRequest } from "./context.js";
import { DuplicateContactError, InvalidContactError, UserNotFoundError } from "./users.js";
import type { User, Users, UserStatus } from "./users.js";

/**
 * What `/me` adds from units above or beside IAM-01 (behaviour 7: "effective auth policy and
 * enrolled factors"). IAM-02 owns the policy and IAM-06 / IAM-07 / IAM-08 the factors, which
 * IAM-01 may not import, so AP-00 hands them in. (confirm: port; not in doc 14 §6)
 */
export interface MeExtras {
  authPolicy?(roles: RoleName[]): Promise<unknown>;
  factors?(userId: string): Promise<unknown>;
}

/** Port of IAM-05: sends the invite of a user created as `invited`; false when it did not go out. */
export type InviteSender = (user: User, invitedBy: string) => Promise<boolean>;

export interface UserRoutesDeps {
  db: Database;
  users: Users;
  me?: MeExtras;
  invite?: InviteSender;
}

const USER_STATUSES = ["invited", "active", "disabled", "anonymised"] as const satisfies readonly UserStatus[];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const role = z.enum(ROLE_NAMES);
const fullName = z.string().trim().min(1).max(200);
const organisationName = z.string().trim().min(1).max(200).nullable();
const stateCode = z.string().trim().min(2).max(3).nullable();
const pinCode = z.string().regex(/^[0-9]{6}$/, "Expected 6 digits").nullable();
const contact = z.string().trim().min(3).max(254);

const profileBody = z.object({
  full_name: fullName.optional(),
  organisation_name: organisationName.optional(),
  state_code: stateCode.optional(),
  pin_code: pinCode.optional(),
});

const userPatchBody = profileBody.extend({
  mobile: contact.nullable().optional(),
  email: contact.nullable().optional(),
});

const createBody = z.object({
  full_name: fullName,
  mobile: contact.optional(),
  email: contact.optional(),
  roles: z.array(role).min(1).max(ROLE_NAMES.length),
  // (confirm: default `invited`; an admin-created user signs in after accepting the invite, IAM-05)
  status: z.enum(["invited", "active"]).default("invited"),
});

const rolesBody = z.object({ roles: z.array(role).max(ROLE_NAMES.length) });
const disableBody = z.object({ reason: z.string().trim().min(1).max(500) });

const listQuery = z.object({
  ...pageShape,
  ...filterShape({ status: z.enum(USER_STATUSES), role, q: z.string().trim().min(1).max(100) }),
});

/** The wire form of a user (doc 06: column names). */
export function userJson(user: User): Record<string, unknown> {
  return {
    user_id: user.userId,
    full_name: user.fullName,
    mobile_number: user.mobileNumber ?? null,
    email_address: user.emailAddress ?? null,
    mobile_verified_at: user.mobileVerifiedAt ?? null,
    email_verified_at: user.emailVerifiedAt ?? null,
    organisation_name: user.organisationName ?? null,
    state_code: user.stateCode ?? null,
    pin_code: user.pinCode ?? null,
    status: user.status,
    roles: user.roles,
    created_at: user.createdAt,
    updated_at: user.updatedAt,
  };
}

function userIdParam(params: Readonly<Record<string, string>>): string {
  const id = params.id ?? "";
  if (!UUID.test(id)) throw problem("not_found");
  return id.toLowerCase();
}

/** Service errors → problems. */
async function mapped<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof InvalidContactError) throw problem("validation_failed", { errors: { [error.field]: ["Invalid " + error.field] } });
    // (confirm: staff see every user, so naming the conflict discloses nothing to them)
    if (error instanceof DuplicateContactError) throw problem("conflict", { detail: "The mobile or e-mail is already in use" });
    if (error instanceof UserNotFoundError) throw problem("not_found");
    throw error;
  }
}

function profilePatch(body: z.infer<typeof profileBody>) {
  return {
    ...(body.full_name === undefined ? {} : { fullName: body.full_name }),
    ...(body.organisation_name === undefined ? {} : { organisationName: body.organisation_name }),
    ...(body.state_code === undefined ? {} : { stateCode: body.state_code }),
    ...(body.pin_code === undefined ? {} : { pinCode: body.pin_code }),
  };
}

export function userRoutes(deps: UserRoutesDeps): Route[] {
  const { db, users, me, invite } = deps;

  async function meBody(principal: Principal, user: User): Promise<Record<string, unknown>> {
    const [policy, factors] = await Promise.all([
      me?.authPolicy?.(user.roles) ?? Promise.resolve(null),
      me?.factors?.(user.userId) ?? Promise.resolve(null),
    ]);
    return {
      ...userJson(user),
      partner_id: principal.partnerId ?? null,
      auth_level: principal.authLevel,
      auth_policy: policy,
      factors,
    };
  }

  return [
    route({
      method: "GET",
      path: "/me",
      access: accessFor("GET", "/me"),
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        const user = await db.withTransaction(actorOf(ctx.request), (trx) => users.getUser(trx, principal.userId));
        if (user === null) throw problem("session_expired", { status: 401 });
        return meBody(principal, user);
      },
    }),

    route({
      method: "PATCH",
      path: "/me",
      access: accessFor("PATCH", "/me"),
      body: profileBody,
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        const user = await inRequest(ctx, principal, () =>
          mapped(() => db.withTransaction(actorOf(ctx.request), (trx) => users.updateUser(trx, principal.userId, profilePatch(ctx.body)))),
        );
        return meBody(principal, user);
      },
    }),

    route({
      method: "GET",
      path: "/users",
      access: accessFor("GET", "/users"),
      query: listQuery,
      handler: async (ctx) => {
        const page = pageOf(ctx.query);
        const filters = filtersOf(ctx.query);
        const after = page.after?.user_id;
        if (after !== undefined && (typeof after !== "string" || !UUID.test(after))) {
          throw problem("validation_failed", { errors: { "page[after]": ["Invalid cursor"] } });
        }
        const rows = await db.withTransaction(actorOf(ctx.request), (trx) =>
          users.listUsers(trx, {
            ...(filters.status === undefined ? {} : { status: filters.status }),
            ...(filters.role === undefined ? {} : { role: filters.role }),
            ...(filters.q === undefined ? {} : { q: filters.q }),
            ...(after === undefined ? {} : { after }),
            limit: page.limit,
          }),
        );
        const result = paginate(rows, page, (user) => ({ user_id: user.userId }));
        return { data: result.data.map(userJson), meta: result.meta };
      },
    }),

    route({
      method: "POST",
      path: "/users",
      access: accessFor("POST", "/users"),
      stepUp: stepUpFor("POST", "/users"),
      body: createBody,
      handler: async (ctx) => {
        const principal = principalOf(ctx.request);
        const { body } = ctx;
        const user = await inRequest(ctx, principal, () =>
          mapped(() =>
            db.withTransaction(actorOf(ctx.request), (trx) =>
              users.createUser(trx, {
                fullName: body.full_name,
                ...(body.mobile === undefined ? {} : { mobile: body.mobile }),
                ...(body.email === undefined ? {} : { email: body.email }),
                status: body.status,
                roles: body.roles,
              }),
            ),
          ),
        );
        const sent = user.status === "invited" && invite !== undefined ? await inRequest(ctx, principal, () => invite(user, principal.userId)) : undefined;
        void ctx.reply.code(201);
        return { ...userJson(user), ...(sent === undefined ? {} : { invite_sent: sent }) };
      },
    }),

    route({
      method: "GET",
      path: "/users/:id",
      access: accessFor("GET", "/users/:id"),
      handler: async (ctx) => {
        const id = userIdParam(ctx.params);
        const user = await db.withTransaction(actorOf(ctx.request), (trx) => users.getUser(trx, id));
        if (user === null) throw problem("not_found");
        return userJson(user);
      },
    }),

    route({
      method: "PATCH",
      path: "/users/:id",
      access: accessFor("PATCH", "/users/:id"),
      stepUp: stepUpFor("PATCH", "/users/:id"),
      body: userPatchBody,
      handler: async (ctx) => {
        const id = userIdParam(ctx.params);
        const principal = principalOf(ctx.request);
        const { body } = ctx;
        const user = await inRequest(ctx, principal, () =>
          mapped(() =>
            db.withTransaction(actorOf(ctx.request), (trx) =>
              users.updateUser(trx, id, {
                ...profilePatch(body),
                ...(body.mobile === undefined ? {} : { mobile: body.mobile }),
                ...(body.email === undefined ? {} : { email: body.email }),
              }),
            ),
          ),
        );
        return userJson(user);
      },
    }),

    route({
      method: "GET",
      path: "/users/:id/roles",
      access: accessFor("GET", "/users/:id/roles"),
      handler: async (ctx) => {
        const id = userIdParam(ctx.params);
        const user = await db.withTransaction(actorOf(ctx.request), (trx) => users.getUser(trx, id));
        if (user === null) throw problem("not_found");
        return { roles: user.roles };
      },
    }),

    // (confirm: POST adds the given roles, PATCH replaces the whole set; doc 06 §8 lists both
    // methods without saying how they differ)
    route({
      method: "POST",
      path: "/users/:id/roles",
      access: accessFor("POST", "/users/:id/roles"),
      stepUp: stepUpFor("POST", "/users/:id/roles"),
      body: rolesBody,
      handler: async (ctx) => {
        const id = userIdParam(ctx.params);
        const principal = principalOf(ctx.request);
        const user = await inRequest(ctx, principal, () =>
          mapped(() =>
            db.withTransaction(actorOf(ctx.request), async (trx) => {
              const current = await users.getUser(trx, id);
              if (current === null) throw new UserNotFoundError();
              return users.setRoles(trx, id, [...current.roles, ...ctx.body.roles]);
            }),
          ),
        );
        return { roles: user.roles };
      },
    }),

    route({
      method: "PATCH",
      path: "/users/:id/roles",
      access: accessFor("PATCH", "/users/:id/roles"),
      stepUp: stepUpFor("PATCH", "/users/:id/roles"),
      body: rolesBody,
      handler: async (ctx) => {
        const id = userIdParam(ctx.params);
        const principal = principalOf(ctx.request);
        const user = await inRequest(ctx, principal, () =>
          mapped(() => db.withTransaction(actorOf(ctx.request), (trx) => users.setRoles(trx, id, ctx.body.roles))),
        );
        return { roles: user.roles };
      },
    }),

    route({
      method: "POST",
      path: "/users/:id/disable",
      access: accessFor("POST", "/users/:id/disable"),
      stepUp: stepUpFor("POST", "/users/:id/disable"),
      body: disableBody,
      handler: async (ctx) => {
        const id = userIdParam(ctx.params);
        const principal = principalOf(ctx.request);
        await inRequest(ctx, principal, () =>
          mapped(() => db.withTransaction(actorOf(ctx.request), (trx) => users.disableUser(trx, id, ctx.body.reason))),
        );
        return undefined;
      },
    }),
  ];
}
