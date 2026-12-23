// TAR-02 guidelines: stored rows → the CC-04 guideline document (`parseGuideline` input). The canonical form
// the checksum is taken over (code + both rule tables, behaviour 1) is CC-04's `canonicalise`, shared with
// the seed runner; this file only maps the columns.
import type { Db } from "../../platform/db/index.js";
import { todayIst, type Header } from "../card-lifecycle/index.js";
import { selectRules, type StoredRules } from "./repository.js";

export function toDocument(doc: Header, rows: StoredRules) {
  return {
    guidelineCode: doc.code, validFrom: doc.valid_from ?? todayIst(), validTo: doc.valid_to ?? null, checksum: doc.checksum ?? "draft",
    overrideRules: rows.override.map(r => ({
      vehicleClass: r.vehicle_class_code, targetKind: r.target_kind, targetKey: r.target_key, mutability: r.mutability,
      min: r.min_value, max: r.max_value, note: r.rule_note,
    })),
    disclosureRules: rows.disclosure.map(r => ({
      vehicleClass: r.vehicle_class_code, premiumLineCode: r.premium_line_code, sectionCode: r.disclosure_section_code,
      sectionLabel: r.disclosure_section_label, sortOrder: r.sort_order,
      isMandatory: r.is_mandatory, isOptionFormRequired: r.is_option_form_required,
    })),
  };
}

/** The CC-04 JSON document of a stored guideline (TAR-03 and TAR-04 parse it with `parseGuideline`). */
export async function guidelineDocument(tx: Db, doc: Header) {
  return toDocument(doc, await selectRules(tx, doc.id));
}
