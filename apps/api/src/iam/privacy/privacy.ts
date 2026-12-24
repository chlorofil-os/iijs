// IAM-10 privacy, the service (specs/16 "## IAM-10" behaviours 2 to 5): the ports `Anonymiser`
// and `DataExporter`, anonymisation orchestration and the data export. Kept apart from index.ts
// so that routes.ts can import it without a cycle through the barrel.
import { audit } from "../../platform/audit/index.js";
import type { Database, Db } from "../../platform/db/index.js";
import type { Events } from "../../platform/events/index.js";
import { UserNotFoundError, userJson } from "../users/index.js";
import type { Users } from "../users/index.js";
import { consentsOf, recordConsent, withdrawConsent } from "./consents.js";

/**
 * Implemented by each module that holds PII of a user: anonymises it in the caller's transaction
 * and reports what statutory retention kept (finance rows, the invoice legal-name snapshot, …).
 * A module that may not anonymise a record now throws `AnonymisationRefusedError`.
 */
export interface Anonymiser {
  name: string;
  anonymise(trx: Db, userId: string): Promise<{ retained: string[] /* what statutory retention kept */ }>;
}

/** Implemented by each module that holds data of a user: its part of the export, as JSON. */
export interface DataExporter {
  name: string;
  export(userId: string): Promise<Record<string, unknown>>;
}

/**
 * Retention forbids anonymising a record now (LLD "Errors": 409, reported per module). An
 * `Anonymiser` throws it with its own refusal; `anonymiseUser` asks every module and throws one
 * error with all refusals, and the caller's transaction rolls back.
 */
export class AnonymisationRefusedError extends Error {
  readonly refusals: readonly { module: string; reason: string }[];
  constructor(refusals: readonly { module: string; reason: string }[]) {
    super("anonymisation refused by statutory retention");
    this.name = "AnonymisationRefusedError";
    this.refusals = refusals;
  }
}

export interface PrivacyDeps {
  db: Database;
  /** IAM-01: the user row and its profile. */
  users: Users;
  /** AP-16; `anonymiseUser` publishes `UserAnonymised`. Absent until AP-00 builds AP-16 (then no event is sent). */
  events?: Events;
  /** The `notice_version` of the published privacy notice (AP-11 `branding.app_config`); AP-00 reads it from the settings. */
  noticeVersion?: () => Promise<string>;
}

export interface Privacy {
  /** Port registration by AP-00 (the module's name must be unique). */
  registerAnonymiser(anonymiser: Anonymiser): void;
  registerDataExporter(exporter: DataExporter): void;
  recordConsent(trx: Db, userId: string, purpose: string, noticeVersion: string): Promise<void>;
  withdrawConsent(trx: Db, userId: string, purpose: string): Promise<void>;
  /**
   * Behaviour 1: the consent captured at registration, to `REGISTRATION_CONSENT_PURPOSE` under the notice version in
   * force (from the settings). Call it outside a transaction, as it reads the settings; the function it answers records
   * the consent in the sign-up transaction. AP-00 hands it to IAM-05.
   */
  prepareRegistrationConsent(): Promise<(trx: Db, userId: string) => Promise<void>>;
  /**
   * Behaviour 2: every registered `Anonymiser`, then `iam.users.status = 'anonymised'` with the
   * identifiers replaced in place (the row is kept); the trigger of 0002 revokes sessions,
   * refresh tokens and passkeys and deletes TOTP, recovery codes, external identities and open
   * challenges; `UserAnonymised` is published and the change audited by field name only.
   */
  anonymiseUser(trx: Db, userId: string): Promise<{ retained: string[] }>;
  /**
   * Behaviour 4: the user's profile and consent history merged with every `DataExporter` part,
   * keyed by the module name. The request and its completion are audited (behaviour 5).
   */
  exportUserData(userId: string): Promise<Record<string, unknown>>;
}

/**
 * The purpose a user consents to by registering (doc 08 §4: "lawful basis/consent capture at registration").
 * (confirm: the purpose key; the specs name no purposes, and the notice text is counsel's)
 */
export const REGISTRATION_CONSENT_PURPOSE = "data_processing";

/** The notice version when AP-00 hands none in: the fallback of `branding.app_config`. */
const DEFAULT_NOTICE_VERSION = "1";

/** The parts of the export IAM-10 fills itself. */
const OWN_PARTS = ["profile", "consents"];

/**
 * The identifiers replaced in place (doc 05 §2 `iam.users`; the mobile placeholder follows the
 * column comment of 0002 and `policies.policyholders`). The audit row names them, never a value.
 */
const REPLACED_FIELDS = [
  "full_name",
  "mobile_number",
  "email_address",
  "mobile_verified_at",
  "email_verified_at",
  "organisation_name",
  "state_code",
  "pin_code",
  "webauthn_handle",
  "encryption_public_key",
] as const;

/** (confirm: the specs give no placeholder for the name; `Anonymised` as for policyholders) */
const ANONYMISED_NAME = "Anonymised";

export function createPrivacy(deps: PrivacyDeps): Privacy {
  const { db, users, events, noticeVersion } = deps;
  const anonymisers: Anonymiser[] = [];
  const exporters: DataExporter[] = [];

  return {
    registerAnonymiser(anonymiser) {
      if (anonymisers.some((known) => known.name === anonymiser.name)) throw new TypeError(`Anonymiser ${anonymiser.name} is registered twice`);
      anonymisers.push(anonymiser);
    },

    registerDataExporter(exporter) {
      if (OWN_PARTS.includes(exporter.name) || exporters.some((known) => known.name === exporter.name)) {
        throw new TypeError(`DataExporter ${exporter.name} is registered twice or names a part of IAM-10`);
      }
      exporters.push(exporter);
    },

    recordConsent,
    withdrawConsent,

    async prepareRegistrationConsent() {
      const version = (await noticeVersion?.()) ?? DEFAULT_NOTICE_VERSION;
      return (trx, userId) => recordConsent(trx, userId, REGISTRATION_CONSENT_PURPOSE, version);
    },

    async anonymiseUser(trx, userId) {
      const user = await users.getUser(trx, userId);
      if (user === null) throw new UserNotFoundError();
      // (confirm: a repeat is a no-op, as `disableUser` is for a disabled user)
      if (user.status === "anonymised") return { retained: [] };

      const retained: string[] = [];
      const refusals: { module: string; reason: string }[] = [];
      for (const anonymiser of anonymisers) {
        try {
          const result = await anonymiser.anonymise(trx, userId);
          for (const item of result.retained) if (!retained.includes(item)) retained.push(item);
        } catch (error) {
          if (!(error instanceof AnonymisationRefusedError)) throw error;
          refusals.push(...error.refusals);
        }
      }
      if (user.roles.includes("super_admin") && (await users.listUsers(trx, { status: "active", role: "super_admin", limit: 2 })).length < 2) {
        refusals.push({ module: "users", reason: "The last administrator cannot be deleted. Give someone else the role first." });
      }
      if (refusals.length > 0) throw new AnonymisationRefusedError(refusals);

      // The status change fires the trigger of 0002 (and 0046 for a waiting TOTP enrolment).
      const changed = await trx
        .updateTable("iam.users")
        .set({
          status: "anonymised",
          full_name: ANONYMISED_NAME,
          mobile_number: `anonymised:${userId}`,
          email_address: null,
          mobile_verified_at: null,
          email_verified_at: null,
          organisation_name: null,
          state_code: null,
          pin_code: null,
          webauthn_handle: null,
          encryption_public_key: null,
        })
        .where("user_id", "=", userId)
        .where("status", "<>", "anonymised")
        .returning("user_id")
        .executeTakeFirst();
      if (changed === undefined) throw new UserNotFoundError();

      await audit(trx, {
        action: "user_anonymised",
        entityType: "user",
        entityId: userId,
        fieldChanges: {
          status: { before: user.status, after: "anonymised" },
          ...Object.fromEntries(REPLACED_FIELDS.map((field) => [field, "changed" as const])),
        },
        metadata: { request_kind: "erasure", retained },
      });
      await events?.publish(trx, { name: "UserAnonymised", userId });
      return { retained };
    },

    async exportUserData(userId) {
      // (confirm: the export runs as the system actor; each part is limited to `userId` by its module)
      const own = await db.withTransaction({ kind: "system" }, async (trx) => {
        const user = await users.getUser(trx, userId);
        if (user === null) throw new UserNotFoundError();
        await audit(trx, { action: "privacy_request_received", entityType: "user", entityId: userId, metadata: { request_kind: "export" } });
        return { profile: userJson(user), consents: await consentsOf(trx, userId) };
      });
      const merged: Record<string, unknown> = { ...own };
      for (const exporter of exporters) merged[exporter.name] = await exporter.export(userId);
      await db.withTransaction({ kind: "system" }, (trx) =>
        audit(trx, { action: "user_data_exported", entityType: "user", entityId: userId, metadata: { request_kind: "export", parts: Object.keys(merged) } }),
      );
      return merged;
    },
  };
}
