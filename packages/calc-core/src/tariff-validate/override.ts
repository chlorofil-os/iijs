// CC-11 tariff-validate: insurer override card rules (specs/15 "## CC-11" behaviour — insurer override).
import type { Powertrain } from "../domain/index.js";
import { checkOverrideCard, matchingOdOverrides } from "../guideline/index.js";
import type { InsurerOverrideCard, RegulatoryGuideline } from "../guideline/index.js";
import type { RateCard } from "../tariff/index.js";
import { isKnownParameterKey } from "./engine-keys.js";
import { Findings, keyText } from "./report.js";
import type { ValidationReport } from "./report.js";

const WILDCARD = "-";
const POWERTRAINS: readonly Powertrain[] = ["electric", "non_electric", "bio_fuel", "-"];

/** Whether a draft override card may leave `draft`, against its guideline and the base card it overrides. */
export function validateInsurerOverride(o: InsurerOverrideCard, g: RegulatoryGuideline, base: RateCard): ValidationReport {
  const f = new Findings();

  if (o.guidelineCode !== g.guidelineCode) {
    f.error("guideline_reference", "insurer_override_cards", o.overrideCode, `card references guideline ${o.guidelineCode}, not ${g.guidelineCode}`);
  }

  for (const v of checkOverrideCard(g, o)) {
    f.error("guideline_check", v.targetKind === "parameter" ? "insurer_parameter_overrides" : "insurer_own_damage_overrides", keyText(v.vehicleClass, v.targetKey), v.message);
  }

  // Every OD row matches at least one base cell. A base cell with powertrain "-" stands for every powertrain.
  const dims = (cellValue: string, rowValue: string) => rowValue === WILDCARD || rowValue === cellValue;
  for (const row of o.ownDamageOverrides) {
    const matches = base.ownDamageRates.some(
      (cell) =>
        cell.vehicleClass === row.vehicleClass &&
        dims(cell.zone, row.zone) &&
        (cell.powertrain === WILDCARD || dims(cell.powertrain, row.powertrain)) &&
        dims(cell.subclass, row.subclass) &&
        dims(cell.ageSlab, row.ageSlab) &&
        dims(cell.bandCode, row.bandCode),
    );
    if (!matches) {
      f.error(
        "od_row_matches",
        "insurer_own_damage_overrides",
        keyText(row.vehicleClass, row.zone, row.powertrain, row.subclass, row.ageSlab, row.bandCode),
        "the row matches no cell of the base card",
      );
    }
  }

  // Two rows that match the same cell with equal specificity.
  const reported = new Set<string>();
  for (const cell of base.ownDamageRates) {
    const powertrains = cell.powertrain === WILDCARD ? POWERTRAINS : [cell.powertrain];
    for (const powertrain of powertrains) {
      const matches = matchingOdOverrides(o, {
        cls: cell.vehicleClass,
        zone: cell.zone,
        powertrain,
        subclass: cell.subclass,
        ageSlab: cell.ageSlab,
        band: cell.bandCode,
      });
      const [first, second] = matches;
      if (first === undefined || second === undefined || first.specificity !== second.specificity) continue;
      const key = keyText(cell.vehicleClass, cell.zone, powertrain, cell.subclass, cell.ageSlab, cell.bandCode);
      if (reported.has(key)) continue;
      reported.add(key);
      f.error("od_row_tie", "insurer_own_damage_overrides", key, "two rows match this cell with equal specificity");
    }
  }

  for (const p of o.parameterOverrides) {
    if (!isKnownParameterKey(p.parameterKey)) {
      // A warning, not an error (specs/15 CC-11 behaviour — insurer override): the row is harmless, only unused.
      f.warning("parameter_read", "insurer_parameter_overrides", keyText(p.vehicleClass, p.parameterKey), `the engine never reads ${p.parameterKey}`);
    }
  }
  return f.report();
}
