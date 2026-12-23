// CC-07 tax: tax-rule resolution (specs/15 "## CC-07" behaviour 1, 2; doc 03 §5; OQ-36).
import type { Percent, VehicleClass } from "../domain/index.js";
import { MissingTariffError } from "../tariff/index.js";
import type { RateCard } from "../tariff/index.js";

const ANY = "*";

/**
 * The tax group and rate of a line: `(class, line)`, then `(class, '*')`, then `('*', line)`, then `('*', '*')`.
 * Tax rules have no dates of their own: they belong to the card. A complete miss throws MissingTariffError;
 * there is never a silent 0% or default.
 */
export function resolveTaxRule(card: RateCard, cls: VehicleClass, lineCode: string): { group: string; rate: Percent } {
  const order: Array<[string, string]> = [
    [cls, lineCode],
    [cls, ANY],
    [ANY, lineCode],
    [ANY, ANY],
  ];
  for (const [ruleClass, ruleLine] of order) {
    const rule = card.taxRules.find((r) => r.vehicleClass === ruleClass && r.premiumLineCode === ruleLine);
    if (rule !== undefined) return Object.freeze({ group: rule.taxGroupCode, rate: rule.rate });
  }
  throw new MissingTariffError(`rate card ${card.rateCardCode}: no tax rule for line ${lineCode} of ${cls}`);
}
