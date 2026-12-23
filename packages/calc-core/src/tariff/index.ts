// CC-03 tariff: public interface (specs/15 "## CC-03" HLD). Other units import only from this file.
export type { Band, OwnDamageRate, Parameter, RateCard, TaxRule, ThirdPartyAmount } from "./rate-card.js";
export { parseRateCard } from "./rate-card.js";
export { canonicalise } from "./canonical.js";
export { lookupOwnDamageRate, lookupThirdPartyAmount, resolveAgeSlab, resolveBand } from "./lookup.js";
export type { ParamBag } from "./params.js";
export { buildParamBag } from "./params.js";
export { RateCardRegistry } from "./registry.js";
export { MissingTariffError, TariffFormatError } from "./errors.js";
