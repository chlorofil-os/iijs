/**
 * PRT-02 kyc, the IAM-10 `Anonymiser` (specs/18 "## PRT-02" behaviour 10; doc 14 §6). Nothing of `partners.kyc` is erased
 * while statutory retention runs: the port only reports the retained fields. Erasure after retention (null the address,
 * tombstone the encrypted values) is not built *(confirm with counsel)*.
 */
import type { Anonymiser } from "../../iam/privacy/index.js";
import type { Partners } from "../partners/index.js";

/** The fields kept, by name (never a value). */
export const KYC_RETAINED = "partner KYC (PAN, Aadhaar last four digits, bank account, IFSC, bank name, account holder, address, licence): statutory retention";

export function kycAnonymiser(partners: Pick<Partners, "findByUser">): Anonymiser {
  return {
    name: "kyc",
    async anonymise(trx, userId) {
      const partner = await partners.findByUser(trx, userId);
      if (partner === undefined) return { retained: [] };
      const row = await trx.selectFrom("partners.kyc").select("partner_id").where("partner_id", "=", partner.partnerId).executeTakeFirst();
      return { retained: row === undefined ? [] : [KYC_RETAINED] };
    },
  };
}
