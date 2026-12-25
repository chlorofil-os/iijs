// IAM-01 users, the service (specs/16 "## IAM-01"; doc 05 §2 `iam.users`, `iam.user_roles`).
// The single identity table and its roles. Every function runs in the caller's transaction, so
// the change, its audit row and its event commit together; who may do what is RLS (migration
// 0010) plus the route guards: the `authentication` actor may insert only `invited`/`active`
// users with role `customer` (behaviour 4), staff and system everything.
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { isRoleName } from "../../platform/authz/index.js";
import type { RoleName } from "../../platform/authz/index.js";
import { normaliseEmail, normaliseMobile, uuidV7 } from "./normalise.js";

export type UserStatus = "invited" | "active" | "disabled" | "anonymised";

export interface User {
  userId: string;
  fullName: string;
  mobileNumber?: string;
  emailAddress?: string;
  mobileVerifiedAt?: string;
  emailVerifiedAt?: string;
  organisationName?: string;
  stateCode?: string;
  pinCode?: string;
  status: UserStatus;
  roles: RoleName[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateUserInput {
  fullName: string;
  mobile?: string;
  email?: string;
  status: "invited" | "active";
  roles: RoleName[];
}

/** The profile fields a user edits on `/me`; staff may also edit them on `/users/{id}`. */
export interface ProfilePatch {
  fullName?: string;
  organisationName?: string | null;
  stateCode?: string | null;
  pinCode?: string | null;
}

/** A staff edit may also change the contacts; a changed contact loses its verification. */
export interface UserPatch extends ProfilePatch {
  mobile?: string | null;
  email?: string | null;
}

/** A contact (mobile or e-mail) that does not normalise. */
export class InvalidContactError extends Error {
  readonly field: "mobile" | "email";
  constructor(field: "mobile" | "email") {
    super(`invalid ${field}`);
    this.name = "InvalidContactError";
    this.field = field;
  }
}

/**
 * The contact is already used by another user. Callers answer uniformly (behaviour "Errors": no
 * existence disclosure): the self-service flows of IAM-05 never tell this apart from success.
 */
export class DuplicateContactError extends Error {
  constructor() {
    super("contact already in use");
    this.name = "DuplicateContactError";
  }
}

/** No user, or the user may not change in the asked way (disabled, anonymised). */
export class UserNotFoundError extends Error {
  constructor() {
    super("user not found");
    this.name = "UserNotFoundError";
  }
}

const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

function iso(column: string) {
  return sql<string | null>`to_char(${sql.ref(column)} at time zone 'UTC', ${ISO_UTC})`;
}

interface UserRow {
  user_id: string;
  full_name: string;
  mobile_number: string | null;
  email_address: string | null;
  mobile_verified_at: string | null;
  email_verified_at: string | null;
  organisation_name: string | null;
  state_code: string | null;
  pin_code: string | null;
  status: string;
  created_at: string | null;
  updated_at: string | null;
  roles: string[] | null;
}

function selectUsers(trx: Db) {
  return trx
    .selectFrom("iam.users as u")
    .select([
      "u.user_id",
      "u.full_name",
      "u.mobile_number",
      "u.email_address",
      iso("u.mobile_verified_at").as("mobile_verified_at"),
      iso("u.email_verified_at").as("email_verified_at"),
      "u.organisation_name",
      "u.state_code",
      "u.pin_code",
      "u.status",
      iso("u.created_at").as("created_at"),
      iso("u.updated_at").as("updated_at"),
      sql<string[] | null>`array(select r.role_name from iam.user_roles r where r.user_id = u.user_id order by r.role_name)`.as("roles"),
    ]);
}

function toUser(row: UserRow): User {
  const user: User = {
    userId: row.user_id,
    fullName: row.full_name,
    status: row.status as UserStatus,
    roles: (row.roles ?? []).filter(isRoleName),
    createdAt: row.created_at ?? "",
    updatedAt: row.updated_at ?? "",
  };
  if (row.mobile_number !== null) user.mobileNumber = row.mobile_number;
  if (row.email_address !== null) user.emailAddress = row.email_address;
  if (row.mobile_verified_at !== null) user.mobileVerifiedAt = row.mobile_verified_at;
  if (row.email_verified_at !== null) user.emailVerifiedAt = row.email_verified_at;
  if (row.organisation_name !== null) user.organisationName = row.organisation_name;
  if (row.state_code !== null) user.stateCode = row.state_code;
  if (row.pin_code !== null) user.pinCode = row.pin_code;
  return user;
}

const CONTACT_CONSTRAINTS = new Set(["uq_users_mobile_number", "uq_users_email_address_lower"]);

async function mapDuplicate<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof DbConstraintError && CONTACT_CONSTRAINTS.has(error.constraintName)) throw new DuplicateContactError();
    throw error;
  }
}

function contactOf(input: { mobile?: string | null; email?: string | null }): { mobile: string | null | undefined; email: string | null | undefined } {
  let mobile: string | null | undefined;
  let email: string | null | undefined;
  if (input.mobile === null) mobile = null;
  else if (input.mobile !== undefined) {
    mobile = normaliseMobile(input.mobile);
    if (mobile === undefined) throw new InvalidContactError("mobile");
  }
  if (input.email === null) email = null;
  else if (input.email !== undefined) {
    email = normaliseEmail(input.email);
    if (email === undefined) throw new InvalidContactError("email");
  }
  return { mobile, email };
}

/** The non-PII fields whose before/after the audit row may hold (AP-07 keeps only names for PII). */
function profileChanges(before: User, patch: UserPatch, contact: { mobile: string | null | undefined; email: string | null | undefined }) {
  const changes: Record<string, { before?: unknown; after?: unknown } | "changed"> = {};
  if (patch.fullName !== undefined && patch.fullName !== before.fullName) changes.full_name = "changed";
  if (patch.organisationName !== undefined && patch.organisationName !== (before.organisationName ?? null)) changes.organisation_name = "changed";
  if (patch.stateCode !== undefined && patch.stateCode !== (before.stateCode ?? null)) {
    changes.state_code = { before: before.stateCode ?? null, after: patch.stateCode };
  }
  if (patch.pinCode !== undefined && patch.pinCode !== (before.pinCode ?? null)) changes.pin_code = "changed";
  if (contact.mobile !== undefined && contact.mobile !== (before.mobileNumber ?? null)) changes.mobile_number = "changed";
  if (contact.email !== undefined && contact.email !== (before.emailAddress ?? null)) changes.email_address = "changed";
  return changes;
}

export interface UsersDeps {
  /** AP-16; `disableUser` publishes `UserDisabled`, `setRoles` `UserRolesChanged`. Absent until AP-00 builds AP-16 (then no event is sent). */
  events?: Events;
}

export interface Users {
  createUser(trx: Db, input: CreateUserInput): Promise<User>;
  /** The user with this mobile or e-mail (normalised first); null when none or the contact is malformed. */
  findByContact(trx: Db, contact: { mobile?: string; email?: string }): Promise<User | null>;
  getUser(trx: Db, userId: string): Promise<User | null>;
  /** Replaces the user's roles with `roles`; audited as `user_roles_changed`. */
  setRoles(trx: Db, userId: string, roles: RoleName[]): Promise<User>;
  disableUser(trx: Db, userId: string, reason: string): Promise<void>;
  /** Sets `mobile_verified_at` / `email_verified_at` if not set; an invited user becomes active. */
  markContactVerified(trx: Db, userId: string, contact: "mobile" | "email"): Promise<void>;
  /** Profile (and for staff, contact) change; audited as `user_updated`. */
  updateUser(trx: Db, userId: string, patch: UserPatch): Promise<User>;
  listUsers(
    trx: Db,
    query: { status?: UserStatus; role?: RoleName; q?: string; after?: string; limit: number },
  ): Promise<User[]>;
}

export function createUsers(deps: UsersDeps = {}): Users {
  async function getUser(trx: Db, userId: string): Promise<User | null> {
    const row = await selectUsers(trx).where("u.user_id", "=", userId).executeTakeFirst();
    return row === undefined ? null : toUser(row);
  }

  async function mustGet(trx: Db, userId: string): Promise<User> {
    const user = await getUser(trx, userId);
    if (user === null) throw new UserNotFoundError();
    return user;
  }

  async function insertRoles(trx: Db, userId: string, roles: readonly RoleName[]): Promise<void> {
    if (roles.length === 0) return;
    await trx
      .insertInto("iam.user_roles")
      .values(roles.map((role_name) => ({ user_id: userId, role_name })))
      .onConflict((oc) => oc.columns(["user_id", "role_name"]).doNothing())
      .execute();
  }

  return {
    async createUser(trx, input) {
      const fullName = input.fullName.trim();
      if (fullName === "") throw new TypeError("createUser: full name is empty");
      const { mobile, email } = contactOf(input);
      if (mobile == null && email == null) throw new InvalidContactError(input.mobile === undefined ? "email" : "mobile");
      const roles = [...new Set(input.roles)];
      const userId = uuidV7();
      await mapDuplicate(
        trx
          .insertInto("iam.users")
          .values({ user_id: userId, full_name: fullName, mobile_number: mobile ?? null, email_address: email ?? null, status: input.status })
          .execute(),
      );
      await insertRoles(trx, userId, roles);
      await audit(trx, {
        action: "user_created",
        entityType: "user",
        entityId: userId,
        fieldChanges: { status: { after: input.status }, roles: { after: roles }, full_name: "changed" },
      });
      return mustGet(trx, userId);
    },

    async findByContact(trx, contact) {
      let query = selectUsers(trx);
      if (contact.mobile !== undefined) {
        const mobile = normaliseMobile(contact.mobile);
        if (mobile === undefined) return null;
        query = query.where("u.mobile_number", "=", mobile);
      } else if (contact.email !== undefined) {
        const email = normaliseEmail(contact.email);
        if (email === undefined) return null;
        query = query.where(sql<string>`lower(u.email_address)`, "=", email);
      } else {
        return null;
      }
      const row = await query.executeTakeFirst();
      return row === undefined ? null : toUser(row);
    },

    getUser,

    async setRoles(trx, userId, roles) {
      const before = await mustGet(trx, userId);
      const wanted = [...new Set(roles)].sort();
      const removed = before.roles.filter((role) => !wanted.includes(role));
      const added = wanted.filter((role) => !before.roles.includes(role));
      if (removed.length > 0) {
        const result = await trx.deleteFrom("iam.user_roles").where("user_id", "=", userId).where("role_name", "in", removed).executeTakeFirst();
        // RLS gives the `authentication` actor no DELETE on user_roles (behaviour 4): the rows stay
        // and nothing may be audited as changed.
        if (Number(result.numDeletedRows) !== removed.length) throw new Error("setRoles: the roles of this user may not be changed by this actor");
      }
      await insertRoles(trx, userId, added);
      if (removed.length > 0 || added.length > 0) {
        await audit(trx, {
          action: "user_roles_changed",
          entityType: "user",
          entityId: userId,
          fieldChanges: { roles: { before: before.roles, after: wanted } },
        });
        await deps.events?.publish(trx, { name: "UserRolesChanged", userId });
      }
      return mustGet(trx, userId);
    },

    async disableUser(trx, userId, reason) {
      // The trigger `trigger_users_status_change` revokes sessions, refresh tokens and passkeys
      // in this transaction (behaviour 5).
      const result = await trx
        .updateTable("iam.users")
        .set({ status: "disabled" })
        .where("user_id", "=", userId)
        .where("status", "in", ["invited", "active"])
        .returning(["user_id"])
        .executeTakeFirst();
      if (result === undefined) {
        const user = await getUser(trx, userId);
        if (user === null) throw new UserNotFoundError();
        if (user.status === "disabled") return; // idempotent
        throw new UserNotFoundError();
      }
      await audit(trx, {
        action: "user_disabled",
        entityType: "user",
        entityId: userId,
        fieldChanges: { status: { after: "disabled" } },
        metadata: { reason },
      });
      await deps.events?.publish(trx, { name: "UserDisabled", userId });
    },

    async markContactVerified(trx, userId, contact) {
      const column = contact === "mobile" ? "mobile_verified_at" : "email_verified_at";
      const present = contact === "mobile" ? "mobile_number" : "email_address";
      await trx
        .updateTable("iam.users")
        .set({ [column]: sql`now()` })
        .where("user_id", "=", userId)
        .where(column, "is", null)
        .where(present, "is not", null)
        .execute();
      // Accepting an invite or a register code activates the account (behaviour 3).
      await trx.updateTable("iam.users").set({ status: "active" }).where("user_id", "=", userId).where("status", "=", "invited").execute();
    },

    async updateUser(trx, userId, patch) {
      const before = await mustGet(trx, userId);
      const contact = contactOf(patch);
      const values: Record<string, unknown> = {};
      if (patch.fullName !== undefined) {
        const fullName = patch.fullName.trim();
        if (fullName === "") throw new TypeError("updateUser: full name is empty");
        values.full_name = fullName;
      }
      if (patch.organisationName !== undefined) values.organisation_name = patch.organisationName;
      if (patch.stateCode !== undefined) values.state_code = patch.stateCode;
      if (patch.pinCode !== undefined) values.pin_code = patch.pinCode;
      if (contact.mobile !== undefined && contact.mobile !== (before.mobileNumber ?? null)) {
        values.mobile_number = contact.mobile;
        values.mobile_verified_at = null;
      }
      if (contact.email !== undefined && contact.email !== (before.emailAddress ?? null)) {
        values.email_address = contact.email;
        values.email_verified_at = null;
      }
      const changes = profileChanges(before, patch, contact);
      if (Object.keys(changes).length === 0) return before;
      const result = await mapDuplicate(
        trx.updateTable("iam.users").set(values).where("user_id", "=", userId).returning(["user_id"]).executeTakeFirst(),
      );
      if (result === undefined) throw new UserNotFoundError();
      await audit(trx, { action: "user_updated", entityType: "user", entityId: userId, fieldChanges: changes });
      return mustGet(trx, userId);
    },

    async listUsers(trx, query) {
      let select = selectUsers(trx);
      if (query.status !== undefined) select = select.where("u.status", "=", query.status);
      if (query.role !== undefined) {
        const role = query.role;
        select = select.where(({ exists, selectFrom }) =>
          exists(selectFrom("iam.user_roles as r").select("r.user_id").whereRef("r.user_id", "=", "u.user_id").where("r.role_name", "=", role)),
        );
      }
      if (query.q !== undefined) {
        const { q } = query;
        select = select.where(sql<boolean>`(strpos(lower(u.full_name), lower(${q})) > 0 or strpos(u.mobile_number, ${q}) > 0 or strpos(lower(u.email_address), lower(${q})) > 0)`);
      }
      // UUID v7 ids sort by creation time: newest first.
      if (query.after !== undefined) select = select.where("u.user_id", "<", query.after);
      const rows = await select.orderBy("u.user_id", "desc").limit(query.limit).execute();
      return rows.map(toUser);
    },
  };
}

/** Users found by a part of their name, number or address: at most 501 ids, so that a caller sees when there are more than 500. */
export async function findUserIds(trx: Db, text: string): Promise<string[]> {
  const rows = await trx.selectFrom("iam.users as u").select("u.user_id")
    .where(sql<boolean>`(strpos(lower(u.full_name), lower(${text})) > 0 or strpos(u.mobile_number, ${text}) > 0 or strpos(lower(u.email_address), lower(${text})) > 0)`).limit(501).execute();
  return rows.map((row) => row.user_id);
}

export async function userNames(trx: Db, userIds: readonly string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await trx.selectFrom("iam.users").select(["user_id", "full_name"]).where("user_id", "in", [...new Set(userIds)]).execute();
  return new Map(rows.map((row) => [row.user_id, row.full_name]));
}

/** Serialises changes to the sign-in factors of a user until the transaction ends, so that "first" and "last" factor stay true. */
export async function lockFactors(trx: Db, userId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtext(${`iam.factors:${userId}`}))`.execute(trx);
}
