// CC-04 guideline: breakdown line → disclosure section (specs/15 "## CC-04" behaviour 7; doc 03 §7A).
import type { VehicleClass } from "../domain/index.js";
import { MissingTariffError } from "../tariff/index.js";
import type { DisclosureRule, RegulatoryGuideline } from "./guideline.js";

const ANY = "*";

/**
 * The disclosure rule of a line: `(class, line)`, then `(class, '*')`, then `('*', line)`, then `('*', '*')`.
 * Throws MissingTariffError when none resolves.
 */
export function resolveDisclosureSection(g: RegulatoryGuideline, cls: VehicleClass, lineCode: string): DisclosureRule {
  const order: Array<[string, string]> = [
    [cls, lineCode],
    [cls, ANY],
    [ANY, lineCode],
    [ANY, ANY],
  ];
  for (const [ruleClass, ruleLine] of order) {
    const rule = g.disclosureRules.find((r) => r.vehicleClass === ruleClass && r.premiumLineCode === ruleLine);
    if (rule !== undefined) return rule;
  }
  throw new MissingTariffError(
    `guideline ${g.guidelineCode}: no disclosure section for line ${lineCode} of ${cls}`,
  );
}
