/**
 * PRT-01 partners (specs/18 "## PRT-01"): the business identity of a partner, a 1:1 profile of a user.
 * The only writer of `partners.partners`. Every function runs in the caller's transaction and actor.
 */
import { sql } from "kysely";
import { audit } from "../../platform/audit/index.js";
import { isStaff, type Principal } from "../../platform/authz/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { problem } from "../../platform/http/index.js";
import { partnerKycGates, partnerSelfBookingEnabled, virtualHierarchyEnabled, type Settings } from "../../platform/settings/index.js";
import { DuplicateContactError, InvalidContactError, type User, type Users } from "../../iam/users/index.js";
import type { PrincipalEnricher } from "../../iam/sessions/index.js";

export const PARTNER_STATUSES = ["draft", "pending_kyc", "rejected", "active", "inactive", "suspended", "terminated"] as const;
export type PartnerStatus = (typeof PARTNER_STATUSES)[number];
export const PARTNER_TYPES = ["sales_person", "dealer", "advisor"] as const;
export type PartnerType = (typeof PARTNER_TYPES)[number];

/** Everything outside this map is `invalid_transition`; `terminated` is the end. */
export const TRANSITIONS: Readonly<Record<PartnerStatus, readonly PartnerStatus[]>> = {
  draft: ["pending_kyc"],
  pending_kyc: ["active", "rejected"],
  rejected: ["pending_kyc"],
  active: ["inactive", "suspended", "terminated"],
  inactive: ["active", "terminated"],
  suspended: ["active"],
  terminated: [],
};

const LOGIN_BLOCKED: ReadonlySet<string> = new Set<PartnerStatus>(["inactive", "terminated"]);

export type KycGate = "pan" | "bank" | "authority_to_solicit";

/** What PRT-02 knows about a partner's verified documents, handed in by the composition root. */
export type KycGates = (trx: Db, partnerId: string) => Promise<Record<KycGate, boolean>>;

const GATE_NAMES: Readonly<Record<KycGate, string>> = { pan: "PAN", bank: "bank account", authority_to_solicit: "licence" };

/** The document whose verification opens each gate. Aadhaar is voluntary and never a gate (OQ-42). */
const GATE_OF_DOCUMENT: Readonly<Record<string, KycGate | undefined>> = { pan: "pan", bank_passbook: "bank", licence: "authority_to_solicit" };

export interface Partner {
  partnerId: string;
  userId: string;
  partnerCode: string;
  parentPartnerId: string | null;
  partnerType: PartnerType;
  isSelfBookingEnabled: boolean;
  isSolicitationAuthorised: boolean;
  status: PartnerStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PartnerInput {
  fullName: string;
  emailAddress: string;
  mobileNumber: string;
  pinCode: string;
  partnerType: PartnerType;
}

export interface CommissionFacts {
  partnerId: string;
  partnerType: PartnerType;
  status: PartnerStatus;
  isAuthorisedToSolicit: boolean;
}

export interface PartnersDeps {
  users: Users;
  events: Events;
  settings: Settings;
  kycGates: KycGates;
}

const COLUMNS = ["partner_id", "user_id", "partner_code", "parent_partner_id", "partner_type", "is_self_booking_enabled",
  "is_solicitation_authorised", "status", "created_at", "updated_at"] as const;

type Row = { [K in (typeof COLUMNS)[number]]: K extends `is_${string}` ? boolean : K extends "parent_partner_id" ? string | null : string };

function toPartner(row: Row): Partner {
  return {
    partnerId: row.partner_id, userId: row.user_id, partnerCode: row.partner_code, parentPartnerId: row.parent_partner_id,
    partnerType: row.partner_type as PartnerType, isSelfBookingEnabled: row.is_self_booking_enabled,
    isSolicitationAuthorised: row.is_solicitation_authorised, status: row.status as PartnerStatus,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/** Finds the partner of a user on every request (IAM-04), so a block holds even before its event is handled. */
export function createPartnerEnricher(db: Database): PrincipalEnricher {
  return {
    enrich: (userId) => db.withTransaction({ kind: "system" }, async (trx) => {
      const row = await trx.selectFrom("partners.partners").select(["partner_id", "status"]).where("user_id", "=", userId).executeTakeFirst();
      return row === undefined ? {} : { partnerId: row.partner_id, loginBlocked: LOGIN_BLOCKED.has(row.status) };
    }),
    usersOfPartner: (partnerId) => db.withTransaction({ kind: "system" }, async (trx) =>
      (await trx.selectFrom("partners.partners").select("user_id").where("partner_id", "=", partnerId).execute()).map((row) => row.user_id)),
  };
}

export type Partners = ReturnType<typeof createPartners>;

export function createPartners(deps: PartnersDeps) {
  const { users, events, settings, kycGates } = deps;

  async function find(trx: Db, partnerId: string, forUpdate = false): Promise<Partner> {
    let query = trx.selectFrom("partners.partners").select(COLUMNS).where("partner_id", "=", partnerId);
    if (forUpdate) query = query.forUpdate();
    const row = await query.executeTakeFirst();
    if (row === undefined) throw problem("not_found");
    return toPartner(row);
  }

  async function requiredGates(partnerType: PartnerType): Promise<KycGate[]> {
    const documents = (await settings.getSetting(partnerKycGates)).required_documents[partnerType] ?? [];
    return documents.flatMap((document) => GATE_OF_DOCUMENT[document] ?? []);
  }

  return {
    getPartner: (trx: Db, partnerId: string) => find(trx, partnerId),

    async createPartner(trx: Db, input: PartnerInput): Promise<{ partner: Partner; user: User }> {
      let user: User;
      try {
        user = await users.createUser(trx, { fullName: input.fullName, email: input.emailAddress, mobile: input.mobileNumber, status: "invited", roles: ["partner"] });
      } catch (error) {
        if (error instanceof DuplicateContactError || error instanceof InvalidContactError) {
          throw problem("validation_failed", { errors: { contact: ["The mobile or e-mail cannot be used"] } });
        }
        throw error;
      }
      user = await users.updateUser(trx, user.userId, { pinCode: input.pinCode });
      const row = await trx.insertInto("partners.partners").values({ user_id: user.userId, partner_type: input.partnerType })
        .returning(COLUMNS).executeTakeFirstOrThrow();
      const partner = toPartner(row);
      await audit(trx, { action: "partner_created", entityType: "partner", entityId: partner.partnerId, metadata: { partner_type: partner.partnerType } });
      await events.publish(trx, { name: "PartnerCreated", partnerId: partner.partnerId, userId: user.userId });
      return { partner, user };
    },

    async findByCode(trx: Db, code: string): Promise<Partner | undefined> {
      const row = await trx.selectFrom("partners.partners").select(COLUMNS).where("partner_code", "=", code).executeTakeFirst();
      return row && toPartner(row);
    },

    /** The partner profile of a user (1:1), if the user is a partner and the actor reaches the row (IAM-10 ports). */
    async findByUser(trx: Db, userId: string): Promise<Partner | undefined> {
      const row = await trx.selectFrom("partners.partners").select(COLUMNS).where("user_id", "=", userId).executeTakeFirst();
      return row && toPartner(row);
    },

    async codesOf(trx: Db, partnerIds: readonly string[]): Promise<Map<string, string>> {
      if (partnerIds.length === 0) return new Map();
      const rows = await trx.selectFrom("partners.partners").select(["partner_id", "partner_code"]).where("partner_id", "in", [...new Set(partnerIds)]).execute();
      return new Map(rows.map((row) => [row.partner_id, row.partner_code]));
    },

    async listPartners(trx: Db, query: { status?: PartnerStatus; partnerType?: PartnerType; q?: string; before?: string; limit: number }): Promise<Partner[]> {
      let rows = trx.selectFrom("partners.partners").select(COLUMNS);
      if (query.status !== undefined) rows = rows.where("status", "=", query.status);
      if (query.partnerType !== undefined) rows = rows.where("partner_type", "=", query.partnerType);
      if (query.q !== undefined) rows = rows.where("partner_code", "like", `${query.q}%`);
      if (query.before !== undefined) rows = rows.where("partner_id", "<", query.before);
      return (await rows.orderBy("partner_id", "desc").limit(query.limit).execute()).map(toPartner);
    },

    async updateProfile(trx: Db, partnerId: string, patch: { partnerType?: PartnerType; isSelfBookingEnabled?: boolean }): Promise<Partner> {
      const before = await find(trx, partnerId, true);
      const set = {
        ...(patch.partnerType === undefined || patch.partnerType === before.partnerType ? {} : { partner_type: patch.partnerType }),
        ...(patch.isSelfBookingEnabled === undefined || patch.isSelfBookingEnabled === before.isSelfBookingEnabled ? {} : { is_self_booking_enabled: patch.isSelfBookingEnabled }),
      };
      if (Object.keys(set).length === 0) return before;
      await trx.updateTable("partners.partners").set(set).where("partner_id", "=", partnerId).execute();
      await audit(trx, { action: "partner_updated", entityType: "partner", entityId: partnerId, fieldChanges: {
        ...(set.partner_type === undefined ? {} : { partner_type: { before: before.partnerType, after: set.partner_type } }),
        ...(set.is_self_booking_enabled === undefined ? {} : { is_self_booking_enabled: { before: before.isSelfBookingEnabled, after: set.is_self_booking_enabled } }),
      } });
      return find(trx, partnerId);
    },

    requiredGates,

    async changeStatus(trx: Db, partnerId: string, to: PartnerStatus, reason: string, gates: readonly KycGate[]): Promise<Partner> {
      const before = await find(trx, partnerId, true);
      if (!TRANSITIONS[before.status].includes(to)) {
        throw problem("invalid_transition", { status: 409, detail: `A ${before.status} partner cannot become ${to}.` });
      }
      if (before.status === "pending_kyc" && to === "active") {
        const held = await kycGates(trx, partnerId);
        const missing = gates.filter((gate) => !held[gate]);
        if (missing.length > 0) throw problem("kyc_gate_not_met", { status: 409, detail: `Not verified yet: ${missing.map((gate) => GATE_NAMES[gate]).join(", ")}.` });
      }
      await trx.updateTable("partners.partners").set({ status: to }).where("partner_id", "=", partnerId).execute();
      await audit(trx, { action: "partner_status_changed", entityType: "partner", entityId: partnerId,
        fieldChanges: { status: { before: before.status, after: to } }, metadata: { reason } });
      await events.publish(trx, { name: "PartnerStatusChanged", partnerId, from: before.status, to });
      return find(trx, partnerId);
    },

    hierarchyEnabled: () => settings.getSetting(virtualHierarchyEnabled),

    async setParent(trx: Db, partnerId: string, parentPartnerId: string | null): Promise<Partner> {
      await sql`select pg_advisory_xact_lock(hashtext('partners.hierarchy'))`.execute(trx);
      const before = await find(trx, partnerId, true);
      if (parentPartnerId === before.parentPartnerId) return before;
      if (parentPartnerId !== null) {
        await find(trx, parentPartnerId);
        const { rows } = await sql<{ partner_id: string }>`with recursive chain(partner_id) as (
            select ${parentPartnerId}::uuid union
            select p.parent_partner_id from partners.partners p join chain c on p.partner_id = c.partner_id where p.parent_partner_id is not null
          ) select partner_id from chain where partner_id = ${partnerId}`.execute(trx);
        if (rows.length > 0) throw problem("hierarchy_cycle", { status: 422, detail: "The partner would report to itself." });
      }
      await trx.updateTable("partners.partners").set({ parent_partner_id: parentPartnerId }).where("partner_id", "=", partnerId).execute();
      await audit(trx, { action: "partner_parent_changed", entityType: "partner", entityId: partnerId,
        fieldChanges: { parent_partner_id: { before: before.parentPartnerId, after: parentPartnerId } } });
      return find(trx, partnerId);
    },

    async setSolicitationAuthority(trx: Db, partnerId: string, authorised: boolean): Promise<void> {
      const changed = await trx.updateTable("partners.partners").set({ is_solicitation_authorised: authorised })
        .where("partner_id", "=", partnerId).where("is_solicitation_authorised", "!=", authorised).executeTakeFirst();
      if (changed.numUpdatedRows > 0n) {
        await audit(trx, { action: "partner_authority_changed", entityType: "partner", entityId: partnerId,
          fieldChanges: { is_solicitation_authorised: { before: !authorised, after: authorised } } });
      }
    },

    async getCommissionFacts(trx: Db, partnerId: string): Promise<CommissionFacts> {
      const partner = await find(trx, partnerId);
      return { partnerId, partnerType: partner.partnerType, status: partner.status, isAuthorisedToSolicit: partner.isSolicitationAuthorised };
    },

    selfBookingEnabled: () => settings.getSetting(partnerSelfBookingEnabled),

    async assertCanBook(trx: Db, partnerId: string, actor: Principal, selfBooking: boolean): Promise<void> {
      const partner = await find(trx, partnerId);
      if (partner.status !== "active" || (!isStaff(actor) && !(selfBooking && partner.isSelfBookingEnabled))) {
        throw problem("booking_not_allowed", { status: 403 });
      }
    },

    async assertCanBePaid(trx: Db, partnerId: string): Promise<void> {
      if ((await find(trx, partnerId)).status !== "active") throw problem("partner_on_hold", { status: 409 });
    },
  };
}
