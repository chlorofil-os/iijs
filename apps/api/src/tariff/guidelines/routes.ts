// TAR-02 guidelines: the routes (doc 06 §8, role `tariff_admin`): `GET/POST /tariff/guidelines`,
// `GET /tariff/guidelines/{id}`, `PUT /tariff/guidelines/{id}/rules` (draft), `POST …/validate` and
// `POST …/publish` (step-up `rate_card_publish`). (confirm) The sub-paths are this unit's reading of doc 06's
// one row. Bodies are snake_case as doc 06; the service takes the LLD's camelCase rules.
import { z } from "zod";
import { isVehicleClass } from "../../catalog/catalog/index.js";
import { accessFor, actorOf, principalOf } from "../../platform/authz/index.js";
import { route, type Route } from "../../platform/http/index.js";
import { code, idParam, lifecycleRoutes, source, transaction, type TariffDeps } from "../card-lifecycle/index.js";
import type { GuidelineRules } from "./repository.js";
import { guidelineLifecycle, putGuidelineRules } from "./service.js";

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

/** The PUT body → the LLD's `{override, disclosure}`. */
export function toRules(body: z.infer<typeof rules>): GuidelineRules {
  return {
    override: body.override.map(r => ({
      vehicleClassCode: r.vehicle_class_code, targetKind: r.target_kind, targetKey: r.target_key, mutability: r.mutability,
      minValue: r.min_value ?? null, maxValue: r.max_value ?? null, ruleNote: r.rule_note ?? null,
    })),
    disclosure: body.disclosure.map(r => ({
      vehicleClassCode: r.vehicle_class_code, premiumLineCode: r.premium_line_code,
      disclosureSectionCode: r.disclosure_section_code, disclosureSectionLabel: r.disclosure_section_label,
      sortOrder: r.sort_order, isMandatory: r.is_mandatory, isOptionFormRequired: r.is_option_form_required,
    })),
  };
}

export function guidelineRoutes(deps: TariffDeps): Route[] {
  const path = "/tariff/guidelines/:id/rules";
  return [
    ...lifecycleRoutes(deps, {
      ...guidelineLifecycle,
      schema: z.object({ guideline_code: code, source_reference: source }),
      create: (tx, input, maker) => guidelineLifecycle.create(tx,
        { guidelineCode: input.guideline_code, sourceReference: input.source_reference ?? null }, maker),
    }),
    route({ method: "PUT", path, access: accessFor("PUT", path), body: rules,
      handler: ({ request, params, body, reply }) => transaction(deps.db, actorOf(request), async tx => {
        await putGuidelineRules(tx, idParam(params), toRules(body), principalOf(request));
        void reply.code(204);
      }) }),
  ];
}
