/**
 * PRT-01 partners, the IAM-10 ports (specs/18 "## PRT-01" behaviour 9; doc 14 §6): `Anonymiser` and `DataExporter`.
 * `partners.partners` holds no PII (the person is the IAM-01 user row) and is never deleted, so anonymising a partner
 * user replaces nothing here and reports the partner record as kept by statutory retention.
 */
import type { Anonymiser, DataExporter } from "../../iam/privacy/index.js";
import type { Database } from "../../platform/db/index.js";
import type { Partners } from "./service.js";

/** What the answer of `DELETE /me` names for a partner user (confirm: the wording; the spec says "retained: statutory"). */
export const PARTNER_RETAINED = "partner record (partner code, type, status and history): statutory retention";

export function partnerAnonymiser(partners: Pick<Partners, "findByUser">): Anonymiser {
  return {
    name: "partners",
    async anonymise(trx, userId) {
      return { retained: (await partners.findByUser(trx, userId)) === undefined ? [] : [PARTNER_RETAINED] };
    },
  };
}

/** The partner profile of the user, read as the system actor and limited to `userId`; empty when the user is no partner. */
export function partnerExporter(db: Database, partners: Pick<Partners, "findByUser">): DataExporter {
  return {
    name: "partner",
    export: (userId) =>
      db.withTransaction({ kind: "system" }, async (trx) => {
        const partner = await partners.findByUser(trx, userId);
        if (partner === undefined) return {};
        return {
          partner_id: partner.partnerId, partner_code: partner.partnerCode, partner_type: partner.partnerType, status: partner.status,
          parent_partner_id: partner.parentPartnerId, is_self_booking_enabled: partner.isSelfBookingEnabled,
          is_solicitation_authorised: partner.isSolicitationAuthorised, created_at: partner.createdAt,
        };
      }),
  };
}
