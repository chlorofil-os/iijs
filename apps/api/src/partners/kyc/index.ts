/** PRT-02 kyc: the public interface of the unit. */
export { createKyc } from "./service.js";
export type { Gates, Kyc, KycDeps, KycInput, KycMasked } from "./service.js";
export { defineLicenceExpiry } from "./expiry.js";
export { kycRoutes, partnerDocumentPolicy } from "./routes.js";
export { KYC_RETAINED, kycAnonymiser } from "./privacy.js";
