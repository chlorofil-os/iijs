// TAR-03. Insurer overrides are scoped to one published guideline. An override
// can change eligible own-damage and parameter rows, never TP or tax tables.
import { canonicaliseGuideline, parseGuideline, parseInsurerOverride, ROUNDING_POLICIES,
  validateInsurerOverride } from "@calc-v2/calc-core";
import { sql } from "kysely";
import { z } from "zod";
import { findInsurer, isVehicleClass, listInsurers } from "../../catalog/catalog/index.js";
import { audit } from "../../platform/audit/index.js";
import { accessFor, actorOf } from "../../platform/authz/index.js";
import type { Db } from "../../platform/db/index.js";
import { problem, route } from "../../platform/http/index.js";
import { batches, code, draft, headers, idParam, lifecycleRoutes, source, todayIst, transaction,
  type Header, type TariffDeps } from "../card-lifecycle/index.js";
import { guidelineDocument, referenceGuideline } from "../guidelines/index.js";
import { rateOn } from "../rate-cards/index.js";

const schema = z.object({ override_code: code, source_reference: source, insurer_id: z.uuid(),
  guideline_id: z.uuid(), rounding_policy: z.enum(ROUNDING_POLICIES).optional() });
const key = z.string().trim().min(1).max(100);
const rows = z.object({
  od: z.array(z.strictObject({
    vehicle_class_code: key.refine(isVehicleClass), registration_zone: z.enum(["-", "A", "B", "C"]).default("-"),
    powertrain: z.enum(["-", "electric", "non_electric", "bio_fuel"]).default("-"),
    tariff_subclass: key.default("-"), vehicle_age_slab: key.default("-"), band_code: key.default("-"),
    override_mode: z.enum(["rate_percent", "discount_percent"]), override_value: z.string().regex(/^\d{1,3}(?:\.\d{1,3})?$/),
  })),
  parameters: z.array(z.strictObject({
    vehicle_class_code: key.refine(v => v === "*" || isVehicleClass(v)), parameter_key: key,
    parameter_value: z.string().regex(/^\d{1,9}(?:\.\d{1,3})?$/), value_unit: z.enum(["rupees", "percent", "count", "kg"]),
  })),
});

async function activeMotor(tx: Db, id: string) {
  const insurer = await findInsurer(tx, id);
  if (!insurer?.isActive || !insurer.linesOfBusiness.includes("motor")) {
    throw problem("validation_failed", { errors: { insurer_id: ["Expected an active motor insurer"] } });
  }
}

async function content(tx: Db, doc: Header) {
  const od = await tx.selectFrom("tariff.insurer_own_damage_overrides")
    .select(["vehicle_class_code", "registration_zone", "powertrain", "tariff_subclass", "vehicle_age_slab",
      "band_code", "override_mode", "override_value"]).where("insurer_override_id", "=", doc.id).execute();
  const parameters = await tx.selectFrom("tariff.insurer_parameter_overrides")
    .select(["vehicle_class_code", "parameter_key", "parameter_value", "value_unit"])
    .where("insurer_override_id", "=", doc.id).execute();
  return { od, parameters };
}

export async function overrideDocument(tx: Db, doc: Header, guidelineCode: string) {
  const values = await content(tx, doc);
  return {
    overrideCode: doc.code, insurerId: doc.insurer_id, guidelineCode,
    validFrom: doc.valid_from ?? todayIst(), validTo: doc.valid_to ?? null, checksum: doc.checksum ?? "draft",
    ownDamageOverrides: values.od.map(r => ({
      vehicleClass: r.vehicle_class_code, zone: r.registration_zone, powertrain: r.powertrain, subclass: r.tariff_subclass,
      ageSlab: r.vehicle_age_slab, bandCode: r.band_code, mode: r.override_mode, value: r.override_value,
    })),
    parameterOverrides: values.parameters.map(r => ({
      vehicleClass: r.vehicle_class_code, parameterKey: r.parameter_key, value: r.parameter_value, unit: r.value_unit,
    })),
  };
}

export async function applicableOverrides(tx: Db, on: string, guidelineId: string) {
  const candidates = await headers(tx, "insurer_override", sql`status = 'published' and valid_during @> ${on}::date
    and guideline_id = ${guidelineId}::uuid`);
  if (!candidates.length) return [];
  const active = new Set((await listInsurers(tx, { lob: "motor" })).map(i => i.insurerId));
  return candidates.filter((row): row is Header & { insurer_id: string } => !!row.insurer_id && active.has(row.insurer_id));
}

export function overrideRoutes(deps: TariffDeps) {
  const path = "/tariff/insurer-overrides/:id/rows";
  return [
    ...lifecycleRoutes(deps, {
      kind: "insurer_override", schema,
      async create(tx, input, maker) {
        await activeMotor(tx, input.insurer_id);
        await referenceGuideline(tx, input.guideline_id);
        const row = await tx.insertInto("tariff.insurer_override_cards").values({
          override_code: input.override_code, source_reference: input.source_reference ?? null, created_by_user_id: maker,
          insurer_id: input.insurer_id, guideline_id: input.guideline_id, rounding_policy: input.rounding_policy ?? null,
        }).returning("insurer_override_id").executeTakeFirstOrThrow();
        return row.insurer_override_id;
      },
      content,
      async review(tx, doc, on) {
        if (!doc.guideline_id || !doc.insurer_id) throw problem("not_found");
        await activeMotor(tx, doc.insurer_id);
        const ref = await referenceGuideline(tx, doc.guideline_id);
        if (doc.status === "validated" && ((!ref.valid_from || on < ref.valid_from) || (ref.valid_to && on >= ref.valid_to))) {
          throw problem("validation_failed", { errors: { valid_from: ["Outside the referenced guideline period"] } });
        }
        const guide = parseGuideline(await guidelineDocument(tx, ref));
        const base = await rateOn(tx, on < guide.validFrom ? guide.validFrom : on);
        const override = parseInsurerOverride(await overrideDocument(tx, doc, ref.code));
        const report = validateInsurerOverride(override, guide, base);
        if (report.findings.some(item => item.rule === "guideline_check")) {
          throw problem("guideline_violation", { status: 422, errors: {
            content: report.findings.filter(item => item.rule === "guideline_check").map(item => item.message),
          } });
        }
        return { report, canonical: canonicaliseGuideline(override, doc.rounding_policy) };
      },
    }),
    route({ method: "PUT", path, access: accessFor("PUT", path), body: rows,
      handler: ({ request, params, body, reply }) => transaction(deps.db, actorOf(request), async tx => {
        const id = idParam(params);
        await draft(tx, "insurer_override", id);
        await tx.deleteFrom("tariff.insurer_own_damage_overrides").where("insurer_override_id", "=", id).execute();
        await tx.deleteFrom("tariff.insurer_parameter_overrides").where("insurer_override_id", "=", id).execute();
        for (const part of batches(body.od)) {
          await tx.insertInto("tariff.insurer_own_damage_overrides").values(part.map(r => ({ ...r, insurer_override_id: id }))).execute();
        }
        for (const part of batches(body.parameters)) {
          await tx.insertInto("tariff.insurer_parameter_overrides").values(part.map(r => ({ ...r, insurer_override_id: id }))).execute();
        }
        await audit(tx, { action: "insurer_override_imported", entityType: "insurer_override", entityId: id,
          metadata: { od: body.od.length, parameters: body.parameters.length } });
        void reply.code(204);
      }) }),
  ];
}
