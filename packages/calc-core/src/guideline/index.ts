// CC-04 guideline: public interface (specs/15 "## CC-04" HLD). Other units import only from this file.
export type { DisclosureRule, Mutability, OverrideRule, RegulatoryGuideline, TargetKind } from "./guideline.js";
export { parseGuideline } from "./guideline.js";
export type { InsurerOverrideCard, InsurerOwnDamageOverride, OdCellKey } from "./override-card.js";
export { parseInsurerOverride } from "./override-card.js";
export { canonicalise } from "./canonical.js";
export {
  assertOverride,
  capabilityMax,
  capabilityView,
  checkOverride,
  checkOverrideCard,
  findOverrideRule,
  isCapabilityAllowed,
} from "./check.js";
export type { OdOverrideMatch } from "./merge.js";
export { matchingOdOverrides, mergeParameters, resolveOwnDamageRate } from "./merge.js";
export { resolveDisclosureSection } from "./disclosure.js";
export type { Violation } from "./errors.js";
export { GuidelineViolationError } from "./errors.js";
