/** AP-00 wiring: partners and their KYC (PRT-01, PRT-02). PRT-01 asks for the KYC gates through a port, since PRT-02 builds on it. */
import { createKyc, defineLicenceExpiry, kycRoutes, partnerDocumentPolicy } from "../partners/kyc/index.js";
import type { Kyc } from "../partners/kyc/index.js";
import { createPartners, partnerRoutes } from "../partners/partners/index.js";
import type { Partners } from "../partners/partners/index.js";
import type { Route } from "../platform/http/index.js";
import type { Iam } from "./iam.js";
import type { PlatformUnits } from "./platform.js";

export interface PartnerUnits {
  partners: Partners;
  kyc: Kyc;
  routes: Route[];
}

/** Constructs the units (no I/O). Called in both process roles, before `jobs.start()`. */
export function buildPartners(platform: PlatformUnits, iam: Pick<Iam, "users" | "invite">): PartnerUnits {
  const { db, documents, events, settings, crypto, jobs, notify } = platform;
  const partners: Partners = createPartners({ users: iam.users, events, settings, kycGates: (trx, partnerId) => kyc.kycGates(trx, partnerId) });
  const kyc: Kyc = createKyc({ crypto, documents, events, setSolicitationAuthority: partners.setSolicitationAuthority });
  documents.registerOwnerPolicy("partner", partnerDocumentPolicy);
  defineLicenceExpiry({ jobs, kyc, notify });
  return { partners, kyc, routes: [...partnerRoutes({ db, users: iam.users, partners, invite: iam.invite }), ...kycRoutes({ db, kyc, partners, documents })] };
}
