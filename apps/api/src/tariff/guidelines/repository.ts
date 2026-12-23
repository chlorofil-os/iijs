// TAR-02 guidelines: the only queries on `tariff.guideline_cards`, `tariff.guideline_override_rules` and
// `tariff.guideline_disclosure_rules` (specs/17 "## TAR-02"). The header read and the lifecycle updates are the
// shared `tariff/card-lifecycle` (specs/14 §3.1).
import type { Db } from "../../platform/db/index.js";
import { batches } from "../card-lifecycle/index.js";

/** One row of `tariff.guideline_override_rules` (LLD `OverrideRule`). */
export interface OverrideRule {
  vehicleClassCode: string | "*";
  targetKind: "own_damage_rate" | "od_discount_percent" | "third_party_amount" | "parameter" | "tax_rule" | "capability";
  targetKey: string | "*";
  mutability: "locked" | "bounded" | "overridable";
  minValue: string | null;
  maxValue: string | null;
  ruleNote: string | null;
}

/** One row of `tariff.guideline_disclosure_rules` (LLD `DisclosureRule`). */
export interface DisclosureRule {
  vehicleClassCode: string | "*";
  premiumLineCode: string | "*";
  disclosureSectionCode: string;
  disclosureSectionLabel: string;
  sortOrder: number;
  isMandatory: boolean;
  isOptionFormRequired: boolean;
}

export interface GuidelineRules {
  override: OverrideRule[];
  disclosure: DisclosureRule[];
}

/** Inserts a `draft` header (TAR-01 rule 2); `guideline_code` is unique (`uq_guideline_cards_guideline_code`). */
export async function insertDraft(tx: Db, input: { guidelineCode: string; sourceReference?: string | null }, maker: string): Promise<string> {
  const row = await tx.insertInto("tariff.guideline_cards").values({
    guideline_code: input.guidelineCode, source_reference: input.sourceReference ?? null, created_by_user_id: maker,
  }).returning("guideline_id").executeTakeFirstOrThrow();
  return row.guideline_id;
}

/** Both rule tables of a guideline as stored, in key order. */
export async function selectRules(tx: Db, id: string) {
  const override = await tx.selectFrom("tariff.guideline_override_rules")
    .select(["vehicle_class_code", "target_kind", "target_key", "mutability", "min_value", "max_value", "rule_note"])
    .where("guideline_id", "=", id).orderBy("vehicle_class_code").orderBy("target_kind").orderBy("target_key").execute();
  const disclosure = await tx.selectFrom("tariff.guideline_disclosure_rules")
    .select(["vehicle_class_code", "premium_line_code", "disclosure_section_code", "disclosure_section_label",
      "sort_order", "is_mandatory", "is_option_form_required"])
    .where("guideline_id", "=", id).orderBy("sort_order").orderBy("vehicle_class_code").orderBy("premium_line_code").execute();
  return { override, disclosure };
}

export type StoredRules = Awaited<ReturnType<typeof selectRules>>;

/**
 * Replaces both rule tables of a draft (behaviour 2): delete then insert, in the caller's transaction. The
 * `assert_guideline_draft` trigger refuses it once the card has left `draft` (TAR-01 rule 4).
 */
export async function replaceRules(tx: Db, id: string, rules: GuidelineRules): Promise<void> {
  await tx.deleteFrom("tariff.guideline_override_rules").where("guideline_id", "=", id).execute();
  await tx.deleteFrom("tariff.guideline_disclosure_rules").where("guideline_id", "=", id).execute();
  for (const part of batches(rules.override)) {
    await tx.insertInto("tariff.guideline_override_rules").values(part.map(r => ({
      guideline_id: id, vehicle_class_code: r.vehicleClassCode, target_kind: r.targetKind, target_key: r.targetKey,
      mutability: r.mutability, min_value: r.minValue, max_value: r.maxValue, rule_note: r.ruleNote,
    }))).execute();
  }
  for (const part of batches(rules.disclosure)) {
    await tx.insertInto("tariff.guideline_disclosure_rules").values(part.map(r => ({
      guideline_id: id, vehicle_class_code: r.vehicleClassCode, premium_line_code: r.premiumLineCode,
      disclosure_section_code: r.disclosureSectionCode, disclosure_section_label: r.disclosureSectionLabel,
      sort_order: r.sortOrder, is_mandatory: r.isMandatory, is_option_form_required: r.isOptionFormRequired,
    }))).execute();
  }
}
