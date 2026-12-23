// TAR-02 guidelines: public interface (specs/17 "## TAR-02" HLD). Other units import only from this file.
// Owns `tariff.guideline_cards`, `tariff.guideline_override_rules` and `tariff.guideline_disclosure_rules`;
// publishes `GuidelinePublished`; its publish route uses the step-up action `rate_card_publish`.
export type { DisclosureRule, GuidelineRules, OverrideRule } from "./repository.js";
export type { GuidelineDraftInput, GuidelineHeader, Guidelines, ValidationReport } from "./service.js";
export {
  createGuidelineDraft, createGuidelines, findPublishedGuidelineOn, getGuideline, listGuidelines, loadGuideline,
  putGuidelineRules, validateGuideline,
  // Used by TAR-03 (the referenced guideline) and TAR-04 (the guideline in force, 503 when none).
  publishedGuideline, referenceGuideline,
} from "./service.js";
// The CC-04 JSON document of a stored guideline, parsed by TAR-03 and TAR-04.
export { guidelineDocument } from "./serialise.js";
export { guidelineRoutes } from "./routes.js";
