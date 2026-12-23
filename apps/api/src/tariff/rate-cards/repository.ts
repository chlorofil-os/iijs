// TAR-01 rate-cards, the repository (specs/17 "## TAR-01"): the only writer of `tariff.cards`
// and the five content tables. Every query runs in the caller's transaction.
import type { Db } from "../../platform/db/index.js";
import { batches } from "../card-lifecycle/index.js";

/** The five content tables in their stored form (database column names, decimal strings). */
export interface CardContent {
  bands: BandRow[];
  own_damage_rates: OwnDamageRow[];
  third_party_amounts: ThirdPartyRow[];
  parameters: ParameterRow[];
  tax_rules: TaxRuleRow[];
}

export interface BandRow {
  vehicle_class_code: string;
  band_kind: string;
  band_code: string;
  lower_bound: string;
  upper_bound: string | null;
}
export interface OwnDamageRow {
  vehicle_class_code: string;
  registration_zone: string;
  powertrain: string;
  tariff_subclass: string;
  vehicle_age_slab: string;
  band_code: string;
  rate_percent: string;
  is_review_required: boolean;
}
export interface ThirdPartyRow {
  vehicle_class_code: string;
  premium_component: string;
  powertrain: string;
  tariff_subclass: string;
  band_code: string;
  tenure_years: number;
  component_amount: string;
  is_review_required: boolean;
}
export interface ParameterRow {
  vehicle_class_code: string;
  parameter_key: string;
  parameter_value: string;
  value_unit: string;
}
export interface TaxRuleRow {
  vehicle_class_code: string;
  premium_line_code: string;
  tax_group_code: string;
  rate_percent: string;
}

export type ContentTable = keyof CardContent;
export const CONTENT_TABLES: readonly ContentTable[] = ["bands", "own_damage_rates", "third_party_amounts", "parameters", "tax_rules"];

/** The rows of a card, always in the order of their keys, so the same card reads the same twice. */
export async function selectContent(trx: Db, id: string): Promise<CardContent> {
  const [bands, own_damage_rates, third_party_amounts, parameters, tax_rules] = [
    (await trx
      .selectFrom("tariff.bands")
      .select(["vehicle_class_code", "band_kind", "band_code", "lower_bound", "upper_bound"])
      .where("rate_card_id", "=", id)
      .orderBy("vehicle_class_code").orderBy("band_kind").orderBy("lower_bound").orderBy("band_code")
      .execute()) as BandRow[],
    (await trx
      .selectFrom("tariff.own_damage_rates")
      .select(["vehicle_class_code", "registration_zone", "powertrain", "tariff_subclass", "vehicle_age_slab", "band_code", "rate_percent", "is_review_required"])
      .where("rate_card_id", "=", id)
      .orderBy("vehicle_class_code").orderBy("registration_zone").orderBy("powertrain").orderBy("tariff_subclass").orderBy("vehicle_age_slab").orderBy("band_code")
      .execute()) as OwnDamageRow[],
    (await trx
      .selectFrom("tariff.third_party_amounts")
      .select(["vehicle_class_code", "premium_component", "powertrain", "tariff_subclass", "band_code", "tenure_years", "component_amount", "is_review_required"])
      .where("rate_card_id", "=", id)
      .orderBy("vehicle_class_code").orderBy("premium_component").orderBy("powertrain").orderBy("tariff_subclass").orderBy("band_code").orderBy("tenure_years")
      .execute()) as ThirdPartyRow[],
    (await trx
      .selectFrom("tariff.parameters")
      .select(["vehicle_class_code", "parameter_key", "parameter_value", "value_unit"])
      .where("rate_card_id", "=", id)
      .orderBy("vehicle_class_code").orderBy("parameter_key")
      .execute()) as ParameterRow[],
    (await trx
      .selectFrom("tariff.tax_rules")
      .select(["vehicle_class_code", "premium_line_code", "tax_group_code", "rate_percent"])
      .where("rate_card_id", "=", id)
      .orderBy("vehicle_class_code").orderBy("premium_line_code")
      .execute()) as TaxRuleRow[],
  ];
  return { bands, own_damage_rates, third_party_amounts, parameters, tax_rules };
}

/** Replaces the whole content of a draft: delete, then insert (behaviour 3). */
export async function replaceContent(trx: Db, id: string, content: CardContent): Promise<void> {
  for (const table of CONTENT_TABLES) {
    await trx.deleteFrom(`tariff.${table}`).where("rate_card_id", "=", id).execute();
  }
  for (const chunk of batches(content.bands)) await trx.insertInto("tariff.bands").values(chunk.map((r) => ({ rate_card_id: id, ...r }))).execute();
  for (const chunk of batches(content.own_damage_rates)) {
    await trx.insertInto("tariff.own_damage_rates").values(chunk.map((r) => ({ rate_card_id: id, ...r }))).execute();
  }
  for (const chunk of batches(content.third_party_amounts)) {
    await trx.insertInto("tariff.third_party_amounts").values(chunk.map((r) => ({ rate_card_id: id, ...r }))).execute();
  }
  for (const chunk of batches(content.parameters)) await trx.insertInto("tariff.parameters").values(chunk.map((r) => ({ rate_card_id: id, ...r }))).execute();
  for (const chunk of batches(content.tax_rules)) await trx.insertInto("tariff.tax_rules").values(chunk.map((r) => ({ rate_card_id: id, ...r }))).execute();
}
