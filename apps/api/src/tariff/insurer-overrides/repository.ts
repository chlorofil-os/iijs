// TAR-03 repository: the three tables this unit owns (tariff.insurer_override_cards, insurer_own_damage_overrides,
// insurer_parameter_overrides). Header reads go through the shared card lifecycle (`headers`, `byId`).
import type { RoundingPolicyCode } from "@calc-v2/calc-core";
import type { Db } from "../../platform/db/index.js";
import { batches } from "../card-lifecycle/index.js";

export interface OdOverrideRecord {
  vehicle_class_code: string; registration_zone: string; powertrain: string; tariff_subclass: string;
  vehicle_age_slab: string; band_code: string; override_mode: string; override_value: string;
}
export interface ParameterOverrideRecord {
  vehicle_class_code: string; parameter_key: string; parameter_value: string; value_unit: string;
}

export async function insertCard(tx: Db, values: { overrideCode: string; insurerId: string; guidelineId: string;
  sourceReference: string | null; roundingPolicy: RoundingPolicyCode | null; createdBy: string }): Promise<string> {
  const row = await tx.insertInto("tariff.insurer_override_cards").values({
    override_code: values.overrideCode, source_reference: values.sourceReference, created_by_user_id: values.createdBy,
    insurer_id: values.insurerId, guideline_id: values.guidelineId, rounding_policy: values.roundingPolicy,
  }).returning("insurer_override_id").executeTakeFirstOrThrow();
  return row.insurer_override_id;
}

export async function readRows(tx: Db, id: string): Promise<{ od: OdOverrideRecord[]; parameters: ParameterOverrideRecord[] }> {
  const od = await tx.selectFrom("tariff.insurer_own_damage_overrides")
    .select(["vehicle_class_code", "registration_zone", "powertrain", "tariff_subclass", "vehicle_age_slab",
      "band_code", "override_mode", "override_value"]).where("insurer_override_id", "=", id).execute();
  const parameters = await tx.selectFrom("tariff.insurer_parameter_overrides")
    .select(["vehicle_class_code", "parameter_key", "parameter_value", "value_unit"])
    .where("insurer_override_id", "=", id).execute();
  return { od, parameters };
}

/** Replaces every row of a draft (the draft-only triggers refuse it on any other status). */
export async function replaceRows(tx: Db, id: string, od: readonly OdOverrideRecord[], parameters: readonly ParameterOverrideRecord[]) {
  await tx.deleteFrom("tariff.insurer_own_damage_overrides").where("insurer_override_id", "=", id).execute();
  await tx.deleteFrom("tariff.insurer_parameter_overrides").where("insurer_override_id", "=", id).execute();
  for (const part of batches(od)) {
    await tx.insertInto("tariff.insurer_own_damage_overrides").values(part.map(r => ({ ...r, insurer_override_id: id }))).execute();
  }
  for (const part of batches(parameters)) {
    await tx.insertInto("tariff.insurer_parameter_overrides").values(part.map(r => ({ ...r, insurer_override_id: id }))).execute();
  }
}
