// CC-04 guideline: canonical serialisation of a guideline or an override card, the string the checksum is taken
// over (specs/15 "## CC-04" `canonicalise(doc)`). calc-core has no hash: the caller hashes it with AP-06.
import type { RoundingPolicyCode } from "../domain/index.js";
import type { RegulatoryGuideline } from "./guideline.js";
import type { InsurerOverrideCard } from "./override-card.js";
import { joinKey } from "./parse-util.js";

type Cell = string | number | boolean | null;

function sorted<T>(rows: readonly T[], primaryKey: (row: T) => string, cells: (row: T) => Cell[]): Cell[][] {
  return rows
    .map((row) => ({ key: primaryKey(row), cells: cells(row) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((entry) => entry.cells);
}

function isGuideline(doc: RegulatoryGuideline | InsurerOverrideCard): doc is RegulatoryGuideline {
  return "guidelineCode" in doc && "overrideRules" in doc;
}

/**
 * A deterministic string of the document content, written the way CC-03 `canonicalise` writes a rate card: one
 * JSON object with the code and the content tables under their database names, each row an array of its columns
 * in table order, rows sorted by primary key (joined with U+0001, compared by UTF-16 code unit), numbers as fixed
 * 3 dp strings. Dates and the checksum are not part of it.
 *
 * (confirm) The seed runner currently hashes the guideline as `JSON.stringify({ code, overrideRules,
 * disclosureRules })` over its unsorted snake_case seed rows (`apps/api/scripts/seed.mjs`), which this format does
 * not reproduce; the runner should hash this string instead. The override card references its guideline by code.
 */
export function canonicalise(doc: RegulatoryGuideline | InsurerOverrideCard, rounding?: RoundingPolicyCode): string {
  if (isGuideline(doc)) {
    return JSON.stringify({
      code: doc.guidelineCode,
      guideline_override_rules: sorted(
        doc.overrideRules,
        (r) => joinKey(r.vehicleClass, r.targetKind, r.targetKey),
        (r) => [r.vehicleClass, r.targetKind, r.targetKey, r.mutability, r.min ?? null, r.max ?? null, r.note ?? null],
      ),
      guideline_disclosure_rules: sorted(
        doc.disclosureRules,
        (r) => joinKey(r.vehicleClass, r.premiumLineCode),
        (r) => [
          r.vehicleClass,
          r.premiumLineCode,
          r.sectionCode,
          r.sectionLabel,
          r.sortOrder,
          r.isMandatory,
          r.isOptionFormRequired,
        ],
      ),
    });
  }
  return JSON.stringify({
    code: doc.overrideCode,
    ...(rounding ? { rounding_policy: rounding } : {}),
    insurer_id: doc.insurerId,
    guideline_code: doc.guidelineCode,
    insurer_own_damage_overrides: sorted(
      doc.ownDamageOverrides,
      (r) => joinKey(r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode),
      (r) => [r.vehicleClass, r.zone, r.powertrain, r.subclass, r.ageSlab, r.bandCode, r.mode, r.value.toString()],
    ),
    insurer_parameter_overrides: sorted(
      doc.parameterOverrides,
      (r) => joinKey(r.vehicleClass, r.parameterKey),
      (r) => [r.vehicleClass, r.parameterKey, r.value, r.unit],
    ),
  });
}
