// CC-11 tariff-validate: guideline rules (specs/15 "## CC-11" behaviour — guideline).
import { CAPABILITY_KEYS } from "../capability/index.js";
import type { RegulatoryGuideline } from "../guideline/index.js";
import { Findings, keyText, thousandths } from "./report.js";
import type { ValidationReport } from "./report.js";

/** Whether a draft guideline may leave `draft`. */
export function validateGuideline(g: RegulatoryGuideline): ValidationReport {
  const f = new Findings();

  for (const r of g.overrideRules) {
    const key = keyText(r.vehicleClass, r.targetKind, r.targetKey);
    if (r.mutability === "bounded") {
      if (r.min === undefined && r.max === undefined) {
        f.error("bounded_has_bound", "guideline_override_rules", key, "a bounded rule has neither min nor max");
      }
      const min = thousandths(r.min);
      const max = thousandths(r.max);
      if (min !== null && max !== null && min > max) {
        f.error("bounded_has_bound", "guideline_override_rules", key, `min ${String(r.min)} is above max ${String(r.max)}`);
      }
    }
    if (r.targetKind === "capability" && !CAPABILITY_KEYS.includes(r.targetKey)) {
      f.error("capability_known", "guideline_override_rules", key, `capability ${r.targetKey} is not defined by the engine`);
    }
    if ((r.targetKind === "third_party_amount" || r.targetKind === "tax_rule") && r.mutability !== "locked") {
      f.warning("statutory_locked", "guideline_override_rules", key, `${r.targetKind} should be locked`);
    }
  }

  if (!g.disclosureRules.some((r) => r.vehicleClass === "*" && r.premiumLineCode === "*")) {
    f.error("disclosure_default", "guideline_disclosure_rules", "*/*", "no ('*','*') disclosure rule");
  }

  const sections = new Map<string, string>();
  for (const r of g.disclosureRules) {
    const shape = JSON.stringify([r.sectionLabel, r.sortOrder, r.isMandatory, r.isOptionFormRequired]);
    const seen = sections.get(r.sectionCode);
    if (seen === undefined) sections.set(r.sectionCode, shape);
    else if (seen !== shape) {
      f.error(
        "disclosure_section_consistent",
        "guideline_disclosure_rules",
        keyText(r.vehicleClass, r.premiumLineCode),
        `section ${r.sectionCode} has rules that disagree on label, sort order or flags`,
      );
    }
  }
  return f.report();
}
