// TAR-02. Import the rules and disclosures together so readers never see half a draft.
import { canonicaliseGuideline, parseGuideline, validateGuideline } from "@calc-v2/calc-core";
import { sql } from "kysely";
import { z } from "zod";
import { isVehicleClass } from "../../catalog/catalog/index.js";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf } from "../../platform/authz/index.js";
import type { Db } from "../../platform/db/index.js";
import { problem, route } from "../../platform/http/index.js";
import { batches, byId, code, draft, headers, idParam, lifecycleRoutes, source, todayIst, transaction,
  type Header, type TariffDeps } from "../card-lifecycle/index.js";

const cls = z.string().refine(v => v === "*" || isVehicleClass(v), "Unknown vehicle class");
const key = z.string().trim().min(1).max(100);
const bound = z.string().regex(/^-?\d{1,9}(?:\.\d{1,3})?$/).nullish();
const rules = z.object({
  override: z.array(z.strictObject({
    vehicle_class_code: cls, target_kind: z.enum(["own_damage_rate", "od_discount_percent", "third_party_amount",
      "parameter", "tax_rule", "capability"]), target_key: key, mutability: z.enum(["locked", "bounded", "overridable"]),
    min_value: bound, max_value: bound, rule_note: z.string().trim().max(500).nullish(),
  })),
  disclosure: z.array(z.strictObject({
    vehicle_class_code: cls, premium_line_code: key, disclosure_section_code: key, disclosure_section_label: key,
    sort_order: z.number().int().min(0).max(32767), is_mandatory: z.boolean(), is_option_form_required: z.boolean(),
  })),
});

async function content(tx: Db, doc: Header) {
  const override = await tx.selectFrom("tariff.guideline_override_rules")
    .select(["vehicle_class_code", "target_kind", "target_key", "mutability", "min_value", "max_value", "rule_note"])
    .where("guideline_id", "=", doc.id).orderBy("vehicle_class_code").orderBy("target_kind").orderBy("target_key").execute();
  const disclosure = await tx.selectFrom("tariff.guideline_disclosure_rules")
    .select(["vehicle_class_code", "premium_line_code", "disclosure_section_code", "disclosure_section_label",
      "sort_order", "is_mandatory", "is_option_form_required"])
    .where("guideline_id", "=", doc.id).orderBy("sort_order").orderBy("vehicle_class_code").orderBy("premium_line_code").execute();
  return { override, disclosure };
}

export async function guidelineDocument(tx: Db, doc: Header) {
  const rows = await content(tx, doc);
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

export async function publishedGuideline(tx: Db, on: string) {
  const [doc] = await headers(tx, "guideline", sql`status = 'published' and valid_during @> ${on}::date`, 1);
  if (!doc?.checksum) throw problem("no_active_guideline", { status: 503 });
  return doc;
}

export async function referenceGuideline(tx: Db, id: string) {
  const reference = await byId(tx, "guideline", id);
  if (reference.status !== "published") throw problem("validation_failed", { errors: { guideline_id: ["Expected a published guideline"] } });
  return reference;
}

export function guidelineRoutes(deps: TariffDeps) {
  const path = "/tariff/guidelines/:id/rules";
  return [
    ...lifecycleRoutes(deps, {
      kind: "guideline", schema: z.object({ guideline_code: code, source_reference: source }),
      async create(tx, input, maker) {
        const row = await tx.insertInto("tariff.guideline_cards").values({
          guideline_code: input.guideline_code, source_reference: input.source_reference ?? null, created_by_user_id: maker,
        }).returning("guideline_id").executeTakeFirstOrThrow();
        return row.guideline_id;
      },
      content,
      async review(tx, doc) {
        const guide = parseGuideline(await guidelineDocument(tx, doc));
        return { report: validateGuideline(guide), canonical: canonicaliseGuideline(guide) };
      },
    }),
    route({ method: "PUT", path, access: accessFor("PUT", path), body: rules,
      handler: ({ request, params, body, reply }) => transaction(deps.db, actorOf(request), async tx => {
        const id = idParam(params);
        await draft(tx, "guideline", id);
        await tx.deleteFrom("tariff.guideline_override_rules").where("guideline_id", "=", id).execute();
        await tx.deleteFrom("tariff.guideline_disclosure_rules").where("guideline_id", "=", id).execute();
        for (const part of batches(body.override)) {
          await tx.insertInto("tariff.guideline_override_rules").values(part.map(r => ({
            ...r, guideline_id: id, min_value: r.min_value ?? null, max_value: r.max_value ?? null,
            rule_note: r.rule_note ?? null,
          }))).execute();
        }
        for (const part of batches(body.disclosure)) {
          await tx.insertInto("tariff.guideline_disclosure_rules").values(part.map(r => ({ ...r, guideline_id: id }))).execute();
        }
        await audit(tx, { action: "guideline_rules_imported", entityType: "guideline", entityId: id,
          metadata: { overrides: body.override.length, disclosures: body.disclosure.length } });
        void reply.code(204);
      }) }),
  ];
}
