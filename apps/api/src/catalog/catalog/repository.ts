// CAT-01 catalog, the repository (specs/17 "## CAT-01"): the only code that reads or writes
// `catalog.insurers` and `catalog.vehicle_classes`. Every query runs in the caller's transaction.
import { sql } from "kysely";
import type { Db } from "../../platform/db/index.js";

export type LineOfBusiness = "motor" | "health" | "non_motor";

export interface InsurerRow {
  insurer_id: string;
  slug: string;
  insurer_name: string;
  lines_of_business: string[];
  logo_object_key: string | null;
  aliases: string[];
  merged_into_insurer_id: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface VehicleClassRow {
  vehicle_class_code: string;
  vehicle_class_label: string;
  sort_order: number;
}

const INSURER_COLUMNS = [
  "insurer_id",
  "slug",
  "insurer_name",
  "lines_of_business",
  "logo_object_key",
  "aliases",
  "merged_into_insurer_id",
  "is_active",
  "created_at",
  "updated_at",
] as const;

export async function selectInsurers(trx: Db, f: { lob?: LineOfBusiness; includeInactive?: boolean; afterSlug?: string; limit?: number }): Promise<InsurerRow[]> {
  let query = trx.selectFrom("catalog.insurers").select(INSURER_COLUMNS).orderBy("slug");
  if (f.includeInactive !== true) query = query.where("is_active", "=", true);
  if (f.lob !== undefined) query = query.where(sql<boolean>`${f.lob}::text = any (lines_of_business)`);
  if (f.afterSlug !== undefined) query = query.where("slug", ">", f.afterSlug);
  if (f.limit !== undefined) query = query.limit(f.limit);
  return (await query.execute()) as InsurerRow[];
}

export async function selectInsurerById(trx: Db, insurerId: string, forUpdate = false): Promise<InsurerRow | undefined> {
  let query = trx.selectFrom("catalog.insurers").select(INSURER_COLUMNS).where("insurer_id", "=", insurerId);
  if (forUpdate) query = query.forUpdate();
  return (await query.executeTakeFirst()) as InsurerRow | undefined;
}

export async function selectInsurerBySlug(trx: Db, slug: string): Promise<InsurerRow | undefined> {
  return (await trx.selectFrom("catalog.insurers").select(INSURER_COLUMNS).where("slug", "=", slug).executeTakeFirst()) as InsurerRow | undefined;
}

/** Slug, then case-insensitive name, then case-insensitive alias; active rows first. */
export async function selectInsurerByAlias(trx: Db, text: string): Promise<InsurerRow | undefined> {
  const needle = text.trim().toLowerCase();
  return (await trx
    .selectFrom("catalog.insurers")
    .select(INSURER_COLUMNS)
    .where((eb) =>
      eb.or([
        eb("slug", "=", needle),
        eb(sql<string>`lower(insurer_name)`, "=", needle),
        eb(sql<boolean>`${needle}::text = any (select lower(a) from unnest(aliases) as a)`, "=", true),
      ]),
    )
    .orderBy(sql`(slug = ${needle})`, "desc")
    .orderBy("is_active", "desc")
    .orderBy("slug")
    .executeTakeFirst()) as InsurerRow | undefined;
}

export async function insertInsurer(
  trx: Db,
  values: { slug: string; insurer_name: string; lines_of_business: string[]; aliases: string[]; is_active: boolean },
): Promise<InsurerRow> {
  return (await trx.insertInto("catalog.insurers").values(values).returning(INSURER_COLUMNS).executeTakeFirstOrThrow()) as InsurerRow;
}

export async function updateInsurerRow(
  trx: Db,
  insurerId: string,
  values: Partial<Pick<InsurerRow, "insurer_name" | "lines_of_business" | "aliases" | "is_active" | "merged_into_insurer_id" | "logo_object_key">>,
): Promise<InsurerRow> {
  return (await trx
    .updateTable("catalog.insurers")
    .set(values)
    .where("insurer_id", "=", insurerId)
    .returning(INSURER_COLUMNS)
    .executeTakeFirstOrThrow()) as InsurerRow;
}

export async function selectVehicleClasses(trx: Db): Promise<VehicleClassRow[]> {
  return (await trx
    .selectFrom("catalog.vehicle_classes")
    .select(["vehicle_class_code", "vehicle_class_label", "sort_order"])
    .orderBy("sort_order")
    .execute()) as VehicleClassRow[];
}
