// CC-11 tariff-validate: public interface (specs/15 "## CC-11" HLD). Other units import only from this file.
export type { DiffEntry, Finding, ValidationReport } from "./report.js";
export { validateRateCard } from "./rate-card.js";
export { validateGuideline } from "./guideline.js";
export { validateInsurerOverride } from "./override.js";
export { diffRateCards } from "./diff.js";
