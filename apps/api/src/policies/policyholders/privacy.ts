/**
 * POL-01 policyholders, the IAM-10 ports (specs/18 "## POL-01"; specs/16 "## IAM-10" behaviours 3 and 4; doc 14 §6).
 * The policyholders of a partner's book are other people, held for the policies under statutory retention (doc 05 §11.1):
 * anonymising the partner user erases none of them and reports them as kept. A policyholder's own erasure is
 * `anonymisePolicyholder`, on a verified request once no retention rule holds the record. The export is the policyholder
 * data of the partner's own book.
 */
import type { Anonymiser, DataExporter } from "../../iam/privacy/index.js";
import type { Partners } from "../../partners/partners/index.js";
import type { Database } from "../../platform/db/index.js";
import { formatInstant } from "../../platform/http/index.js";

export const POLICYHOLDERS_RETAINED = "policyholders of the partner's book and their policies: statutory retention";

export function policyholderAnonymiser(partners: Pick<Partners, "findByUser">): Anonymiser {
  return {
    name: "policyholders",
    async anonymise(trx, userId) {
      const partner = await partners.findByUser(trx, userId);
      if (partner === undefined) return { retained: [] };
      const any = await trx.selectFrom("policies.policyholders").select("policyholder_id").where("partner_id", "=", partner.partnerId).limit(1).executeTakeFirst();
      return { retained: any === undefined ? [] : [POLICYHOLDERS_RETAINED] };
    },
  };
}

/** Read as the system actor and limited to the partner of `userId`; an anonymised policyholder shows no values. */
export function policyholderExporter(db: Database, partners: Pick<Partners, "findByUser">): DataExporter {
  return {
    name: "policyholders",
    export: (userId) =>
      db.withTransaction({ kind: "system" }, async (trx) => {
        const partner = await partners.findByUser(trx, userId);
        if (partner === undefined) return { policyholders: [] };
        const rows = await trx.selectFrom("policies.policyholders")
          .select(["policyholder_id", "full_name", "mobile_number", "email_address", "postal_address", "anonymised_at", "created_at"])
          .where("partner_id", "=", partner.partnerId).orderBy("policyholder_id").execute();
        return {
          policyholders: rows.map(({ anonymised_at, created_at, ...row }) => ({ ...row, is_anonymised: anonymised_at !== null, created_at: formatInstant(new Date(created_at)) })),
        };
      }),
  };
}
