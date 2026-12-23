// CAT-01 catalog, the service (specs/17 "## CAT-01"): the one master of insurers for the
// calculator and the MIS, and the nine vehicle classes. Holds no rates.
//
// - A rename changes `insurer_name` and keeps `slug` and `insurer_id`; the old name becomes an
//   alias (reference-lists.md §11). A merged insurer stays as an inactive row (behaviour 2).
// - `vehicle_classes` is seeded by migration 0003 and read-only at run time (behaviour 4).
// - Insurer writes are audited with before/after of the non-PII fields (behaviour 8).
import { allCapabilities } from "@calc-v2/calc-core";
import type { VehicleClass } from "@calc-v2/calc-core";
import { audit } from "../../platform/audit/index.js";
import type { FieldChange } from "../../platform/audit/index.js";
import { DbConstraintError } from "../../platform/db/index.js";
import type { Db } from "../../platform/db/index.js";
import { problem } from "../../platform/http/index.js";
import {
  insertInsurer,
  selectInsurerByAlias,
  selectInsurerById,
  selectInsurerBySlug,
  selectInsurers,
  selectVehicleClasses,
  updateInsurerRow,
} from "./repository.js";
import type { InsurerRow, LineOfBusiness } from "./repository.js";

export type { LineOfBusiness } from "./repository.js";

export const LINES_OF_BUSINESS: readonly LineOfBusiness[] = ["motor", "health", "non_motor"];

export interface Insurer {
  insurerId: string;
  slug: string;
  insurerName: string;
  linesOfBusiness: LineOfBusiness[];
  /** Set by the route from `logoObjectKey` (a short-lived signed URL); null in the service. */
  logoUrl: string | null;
  isActive: boolean;
  aliases: string[];
  mergedIntoInsurerId: string | null;
  /** Internal: the storage key of the logo. Never returned to a client. */
  logoObjectKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VehicleClassEntry {
  code: string;
  label: string;
  sort: number;
}

export interface InsurerCreate {
  slug: string;
  insurerName: string;
  linesOfBusiness: LineOfBusiness[];
  aliases?: string[];
  isActive?: boolean;
}

export interface InsurerPatch {
  insurerName?: string;
  linesOfBusiness?: LineOfBusiness[];
  aliases?: string[];
  isActive?: boolean;
  /** Marks the insurer merged into another one; the row becomes inactive (behaviour 2). */
  mergedIntoInsurerId?: string | null;
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** The codes of the nine classes, from calc-core (CC-05): no database read. */
const VEHICLE_CLASS_CODES: ReadonlySet<string> = new Set(allCapabilities().map((c) => c.cls));

function toInsurer(row: InsurerRow): Insurer {
  return {
    insurerId: row.insurer_id,
    slug: row.slug,
    insurerName: row.insurer_name,
    linesOfBusiness: row.lines_of_business.filter((lob): lob is LineOfBusiness => (LINES_OF_BUSINESS as readonly string[]).includes(lob)),
    logoUrl: null,
    isActive: row.is_active,
    aliases: [...row.aliases],
    mergedIntoInsurerId: row.merged_into_insurer_id,
    logoObjectKey: row.logo_object_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function checkLobs(lobs: readonly string[] | undefined): void {
  if (lobs === undefined) return;
  if (lobs.length === 0 || lobs.some((lob) => !(LINES_OF_BUSINESS as readonly string[]).includes(lob))) {
    throw problem("validation_failed", { errors: { lobs: [`Expected one or more of ${LINES_OF_BUSINESS.join(", ")}`] } });
  }
}

function cleanAliases(aliases: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const alias of aliases) {
    const trimmed = alias.trim();
    if (trimmed === "" || seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());
    out.push(trimmed);
  }
  return out;
}

/** The audit field changes of an update: non-PII catalogue fields, before and after. */
function changes(before: InsurerRow, after: InsurerRow): Record<string, FieldChange> {
  const out: Record<string, FieldChange> = {};
  const fields = ["insurer_name", "lines_of_business", "aliases", "is_active", "merged_into_insurer_id", "logo_object_key"] as const;
  for (const field of fields) {
    if (JSON.stringify(before[field]) === JSON.stringify(after[field])) continue;
    // The storage key is a credential-like opaque value: recorded as changed only.
    out[field] = field === "logo_object_key" ? "changed" : { before: before[field], after: after[field] };
  }
  return out;
}

export async function listInsurers(tx: Db, f: { lob?: LineOfBusiness; includeInactive?: boolean; afterSlug?: string; limit?: number } = {}): Promise<Insurer[]> {
  return (await selectInsurers(tx, f)).map(toInsurer);
}

export async function getInsurer(tx: Db, insurerId: string): Promise<Insurer> {
  const row = await selectInsurerById(tx, insurerId);
  if (row === undefined) throw problem("not_found");
  return toInsurer(row);
}

export async function findInsurer(tx: Db, insurerId: string): Promise<Insurer | null> {
  const row = await selectInsurerById(tx, insurerId);
  return row === undefined ? null : toInsurer(row);
}

export async function getInsurerBySlug(tx: Db, slug: string): Promise<Insurer> {
  const row = await selectInsurerBySlug(tx, slug);
  if (row === undefined) throw problem("not_found");
  return toInsurer(row);
}

export async function createInsurer(tx: Db, input: InsurerCreate): Promise<Insurer> {
  if (!SLUG.test(input.slug)) throw problem("validation_failed", { errors: { slug: ["Expected lower-case words joined by hyphens"] } });
  checkLobs(input.linesOfBusiness);
  if (input.insurerName.trim() === "") throw problem("validation_failed", { errors: { name: ["Must not be empty"] } });
  let row: InsurerRow;
  try {
    row = await insertInsurer(tx, {
      slug: input.slug,
      insurer_name: input.insurerName.trim(),
      lines_of_business: [...new Set(input.linesOfBusiness)],
      aliases: cleanAliases(input.aliases ?? []),
      is_active: input.isActive ?? true,
    });
  } catch (error) {
    if (error instanceof DbConstraintError && error.constraintName === "uq_insurers_slug") {
      throw problem("validation_failed", { errors: { slug: ["Already in use"] } });
    }
    throw error;
  }
  await audit(tx, {
    action: "insurer_created",
    entityType: "insurer",
    entityId: row.insurer_id,
    fieldChanges: {
      slug: { after: row.slug },
      insurer_name: { after: row.insurer_name },
      lines_of_business: { after: row.lines_of_business },
      is_active: { after: row.is_active },
    },
  });
  return toInsurer(row);
}

export async function updateInsurer(tx: Db, insurerId: string, patch: InsurerPatch): Promise<Insurer> {
  const before = await selectInsurerById(tx, insurerId, true);
  if (before === undefined) throw problem("not_found");
  checkLobs(patch.linesOfBusiness);

  const values: Parameters<typeof updateInsurerRow>[2] = {};
  let aliases = patch.aliases === undefined ? [...before.aliases] : cleanAliases(patch.aliases);
  if (patch.insurerName !== undefined) {
    const name = patch.insurerName.trim();
    if (name === "") throw problem("validation_failed", { errors: { name: ["Must not be empty"] } });
    if (name !== before.insurer_name) {
      values.insurer_name = name;
      // A rename keeps the old name as an alias, so imports that still use it resolve.
      aliases = cleanAliases([...aliases, before.insurer_name]).filter((alias) => alias.toLowerCase() !== name.toLowerCase());
    }
  }
  if (JSON.stringify(aliases) !== JSON.stringify(before.aliases)) values.aliases = aliases;
  if (patch.linesOfBusiness !== undefined) values.lines_of_business = [...new Set(patch.linesOfBusiness)];
  if (patch.isActive !== undefined) values.is_active = patch.isActive;
  if (patch.mergedIntoInsurerId !== undefined) {
    if (patch.mergedIntoInsurerId !== null) {
      if (patch.mergedIntoInsurerId === insurerId) throw problem("validation_failed", { errors: { merged_into_insurer_id: ["Cannot merge into itself"] } });
      const target = await selectInsurerById(tx, patch.mergedIntoInsurerId);
      if (target === undefined) throw problem("validation_failed", { errors: { merged_into_insurer_id: ["Unknown insurer"] } });
      // A merged insurer stays as a row, inactive (behaviour 2).
      values.is_active = false;
    }
    values.merged_into_insurer_id = patch.mergedIntoInsurerId;
  }
  if (Object.keys(values).length === 0) return toInsurer(before);

  const after = await updateInsurerRow(tx, insurerId, values);
  await audit(tx, { action: "insurer_updated", entityType: "insurer", entityId: insurerId, fieldChanges: changes(before, after) });
  return toInsurer(after);
}

/** Stores a new logo key (the bytes are already in AP-09 storage). */
export async function setInsurerLogo(tx: Db, insurerId: string, logoObjectKey: string): Promise<Insurer> {
  const before = await selectInsurerById(tx, insurerId, true);
  if (before === undefined) throw problem("not_found");
  const after = await updateInsurerRow(tx, insurerId, { logo_object_key: logoObjectKey });
  await audit(tx, { action: "insurer_updated", entityType: "insurer", entityId: insurerId, fieldChanges: changes(before, after), metadata: { reason: "logo" } });
  return toInsurer(after);
}

export async function listVehicleClasses(tx: Db): Promise<VehicleClassEntry[]> {
  return (await selectVehicleClasses(tx)).map((row) => ({ code: row.vehicle_class_code, label: row.vehicle_class_label, sort: row.sort_order }));
}

export function isVehicleClass(code: unknown): code is VehicleClass {
  return typeof code === "string" && VEHICLE_CLASS_CODES.has(code);
}

/** Throws `validation_failed` for an unknown class slug (behaviour 4). */
export function assertVehicleClass(code: string): VehicleClass {
  if (!isVehicleClass(code)) throw problem("validation_failed", { errors: { vehicle_class: [`Unknown vehicle class ${JSON.stringify(code)}`] } });
  return code;
}

/**
 * The insurer an import names (behaviour 3): slug, then case-insensitive name, then
 * case-insensitive alias. `merged_into_insurer_id` is not followed: the caller decides what an
 * inactive match means. (confirm: alias storage is the `aliases` column of migration 0003)
 */
export async function resolveInsurerAlias(tx: Db, text: string): Promise<Insurer | null> {
  if (text.trim() === "") return null;
  const row = await selectInsurerByAlias(tx, text);
  return row === undefined ? null : toInsurer(row);
}
