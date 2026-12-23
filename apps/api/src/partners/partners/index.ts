/** PRT-01 partners: the public interface of the unit. */
export { PARTNER_STATUSES, PARTNER_TYPES, TRANSITIONS, createPartnerEnricher, createPartners } from "./service.js";
export type { CommissionFacts, KycGate, KycGates, Partner, PartnerInput, PartnerStatus, PartnerType, Partners } from "./service.js";
export { partnerIdOf, partnerRoutes } from "./routes.js";
export type { PartnerRoutesDeps } from "./routes.js";
export { PARTNER_RETAINED, partnerAnonymiser, partnerExporter } from "./privacy.js";
