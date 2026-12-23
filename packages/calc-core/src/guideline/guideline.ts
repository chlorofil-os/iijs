// CC-04 guideline: the regulatory guideline document and its parser (specs/15 "## CC-04"; doc 03 §7A; doc 05 §4
// tariff.guideline_cards, guideline_override_rules, guideline_disclosure_rules).
import type { IsoDate, VehicleClass } from "../domain/index.js";
import { DocumentReader, joinKey } from "./parse-util.js";
import type { JsonObject } from "./parse-util.js";

export type TargetKind =
  | "own_damage_rate"
  | "od_discount_percent"
  | "third_party_amount"
  | "parameter"
  | "tax_rule"
  | "capability";

export type Mutability = "locked" | "bounded" | "overridable";

export interface OverrideRule {
  readonly vehicleClass: VehicleClass | "*";
  readonly targetKind: TargetKind;
  /** The target (a parameter key, a zone for OD rules, a capability key), or "*". */
  readonly targetKey: string;
  readonly mutability: Mutability;
  /** Inclusive bounds as 3 dp decimal strings; a missing bound is open. */
  readonly min?: string;
  readonly max?: string;
  /** `rule_note`: free text for the reviewer; not read by the engine. */
  readonly note?: string;
}

export interface DisclosureRule {
  readonly vehicleClass: VehicleClass | "*";
  /** A premium line code, or "*". */
  readonly premiumLineCode: string;
  readonly sectionCode: string;
  readonly sectionLabel: string;
  readonly sortOrder: number;
  readonly isMandatory: boolean;
  readonly isOptionFormRequired: boolean;
}

export interface RegulatoryGuideline {
  readonly guidelineCode: string;
  /** The guideline applies on [validFrom, validTo). */
  readonly validFrom: IsoDate;
  readonly validTo?: IsoDate;
  /** Carried, never computed here. */
  readonly checksum: string;
  readonly overrideRules: readonly OverrideRule[];
  readonly disclosureRules: readonly DisclosureRule[];
}

const TARGET_KINDS: Record<TargetKind, true> = {
  own_damage_rate: true,
  od_discount_percent: true,
  third_party_amount: true,
  parameter: true,
  tax_rule: true,
  capability: true,
};
const MUTABILITIES: Record<Mutability, true> = { locked: true, bounded: true, overridable: true };

const reader = new DocumentReader("guideline");

function parseOverrideRule(row: JsonObject, path: string): OverrideRule {
  const rule: { -readonly [K in keyof OverrideRule]: OverrideRule[K] } = {
    vehicleClass: reader.classOrAny(row, path),
    targetKind: reader.member(row, "targetKind", path, TARGET_KINDS),
    targetKey: reader.text(row, "targetKey", path),
    mutability: reader.member(row, "mutability", path, MUTABILITIES),
  };
  const min = reader.optionalDecimal3(row, "min", path);
  const max = reader.optionalDecimal3(row, "max", path);
  const note = reader.optionalText(row, "note", path);
  if (min !== undefined) rule.min = min;
  if (max !== undefined) rule.max = max;
  if (note !== undefined) rule.note = note;
  return rule;
}

function parseDisclosureRule(row: JsonObject, path: string): DisclosureRule {
  const premiumLineCode = row["premiumLineCode"] === "*" ? "*" : reader.text(row, "premiumLineCode", path);
  return {
    vehicleClass: reader.classOrAny(row, path),
    premiumLineCode,
    sectionCode: reader.text(row, "sectionCode", path),
    sectionLabel: reader.text(row, "sectionLabel", path),
    sortOrder: reader.integer(row, "sortOrder", path, 0),
    isMandatory: reader.flag(row, "isMandatory", path),
    isOptionFormRequired: reader.flag(row, "isOptionFormRequired", path),
  };
}

/**
 * Validates the shape of a guideline document and returns it deep-frozen. Throws TariffFormatError on a
 * malformed document. Cross-row rules (bounds order, a `('*','*')` disclosure rule) are findings of CC-11.
 *
 * (confirm) As for the rate card (CC-03), the JSON form is the interface itself (camelCase keys, bounds as
 * decimal strings, `validTo` absent or null when open); a JSON text is parsed first; unknown keys are ignored.
 */
export function parseGuideline(json: unknown): RegulatoryGuideline {
  const doc = reader.root(json);
  const header = {
    guidelineCode: reader.text(doc, "guidelineCode", "document"),
    ...reader.validity(doc),
    checksum: reader.text(doc, "checksum", "document"),
  };
  return Object.freeze({
    ...header,
    overrideRules: reader.table(doc, "overrideRules", parseOverrideRule, (r) =>
      joinKey(r.vehicleClass, r.targetKind, r.targetKey),
    ),
    disclosureRules: reader.table(doc, "disclosureRules", parseDisclosureRule, (r) =>
      joinKey(r.vehicleClass, r.premiumLineCode),
    ),
  });
}
