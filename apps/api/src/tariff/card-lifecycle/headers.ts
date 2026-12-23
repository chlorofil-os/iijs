// Shared TAR-01/02/03 lifecycle. The table and column identifiers come only
// from this closed registry. All input values remain bound parameters.
import { isRoundingPolicy, type RoundingPolicyCode } from "@calc-v2/calc-core";
import { sql, type RawBuilder } from "kysely";
import type { Db } from "../../platform/db/index.js";
import { problem } from "../../platform/http/index.js";
import { asStatus, parseValidity, stateOf, toRange, validityOverlap, type CardState, type CardStatus } from "./common.js";

export const families = {
  rate_card: { table: "tariff.cards", id: "rate_card_id", code: "rate_card_code", path: "/rate-cards" },
  guideline: { table: "tariff.guideline_cards", id: "guideline_id", code: "guideline_code", path: "/tariff/guidelines" },
  insurer_override: { table: "tariff.insurer_override_cards", id: "insurer_override_id", code: "override_code", path: "/tariff/insurer-overrides" },
} as const;
export type Family = keyof typeof families;

export interface Header {
  id: string;
  code: string;
  status: CardStatus;
  state: CardState;
  created_by_user_id: string;
  approved_by_user_id?: string;
  valid_from?: string;
  valid_to?: string;
  checksum?: string;
  source_reference?: string;
  insurer_id?: string;
  guideline_id?: string;
  rounding_policy?: RoundingPolicyCode;
  ncb_transfer_enabled?: boolean;
}

interface HeaderRow {
  id: string;
  code: string;
  status: string;
  created_by_user_id: string;
  approved_by_user_id: string | null;
  valid_during: string | null;
  checksum: string | null;
  source_reference: string | null;
  insurer_id?: string;
  guideline_id?: string;
  rounding_policy?: string | null;
  is_ncb_transfer_enabled?: boolean;
}

function header(row: HeaderRow): Header {
  const status = asStatus(row.status);
  const period = parseValidity(row.valid_during);
  if (row.rounding_policy != null && !isRoundingPolicy(row.rounding_policy)) throw new Error("Invalid stored rounding policy");
  return {
    id: row.id, code: row.code, status, state: stateOf(status, period), created_by_user_id: row.created_by_user_id,
    ...(row.approved_by_user_id ? { approved_by_user_id: row.approved_by_user_id } : {}),
    ...(period ? { valid_from: period.from } : {}), ...(period?.to ? { valid_to: period.to } : {}),
    ...(row.checksum ? { checksum: row.checksum } : {}),
    ...(row.source_reference ? { source_reference: row.source_reference } : {}),
    ...(row.insurer_id ? { insurer_id: row.insurer_id } : {}),
    ...(row.guideline_id ? { guideline_id: row.guideline_id } : {}),
    ...(row.rounding_policy ? { rounding_policy: row.rounding_policy } : {}),
    ...(row.is_ncb_transfer_enabled !== undefined ? { ncb_transfer_enabled: row.is_ncb_transfer_enabled } : {}),
  };
}

/** `true` locks for update (writers); `"share"` gives a reader a stable card while blocking a concurrent import. */
export type RowLock = boolean | "share";

export async function headers(tx: Db, kind: Family, where: RawBuilder<unknown>, limit?: number, lock: RowLock = false) {
  const f = families[kind];
  const extra = kind === "rate_card" ? sql`, is_ncb_transfer_enabled, rounding_policy`
    : kind === "insurer_override" ? sql`, insurer_id, guideline_id, rounding_policy` : sql``;
  const { rows } = await sql<HeaderRow>`
    select ${sql.ref(f.id)} as id, ${sql.ref(f.code)} as code, status, valid_during::text, checksum,
      source_reference, created_by_user_id, approved_by_user_id ${extra}
    from ${sql.table(f.table)} where ${where} order by ${sql.ref(f.id)} desc ${limit ? sql`limit ${limit}` : sql``}
    ${lock === "share" ? sql`for share` : lock ? sql`for update` : sql``}`.execute(tx);
  return rows.map(header);
}

export async function byId(tx: Db, kind: Family, id: string, lock: RowLock = false) {
  const [row] = await headers(tx, kind, sql`${sql.ref(families[kind].id)} = ${id}::uuid`, 1, lock);
  if (!row) throw problem("not_found");
  return row;
}

/** One lock for the three linked timelines. Read a consistent bundle at READ COMMITTED. */
export async function timeline(tx: Db, write = false) {
  const key = sql`'tariff.cards'::regclass::oid::bigint`;
  if (write) await sql`select pg_advisory_xact_lock(${key})`.execute(tx);
  else await sql`select pg_advisory_xact_lock_shared(${key})`.execute(tx);
}

export async function freeze(tx: Db, kind: Family, doc: Header, checksum: string) {
  const f = families[kind];
  await sql`update ${sql.table(f.table)} set status = 'validated', checksum = ${checksum}
    where ${sql.ref(f.id)} = ${doc.id}::uuid and status = 'draft'`.execute(tx);
}

/** Called under the exclusive timeline lock, after checking the checksum of the validated content. */
export async function publish(tx: Db, kind: Family, doc: Header, from: string, to: string | undefined, userId: string) {
  const f = families[kind];
  const insurer = kind === "insurer_override" ? sql`and insurer_id = ${doc.insurer_id}::uuid` : sql``;
  const [previous] = await headers(tx, kind, sql`status = 'published' and upper_inf(valid_during) ${insurer}`, 1, true);
  if (previous?.valid_from) {
    if (previous.valid_from >= from) throw validityOverlap();
    await sql`update ${sql.table(f.table)} set valid_during = ${toRange(previous.valid_from, from)}::daterange
      where ${sql.ref(f.id)} = ${previous.id}::uuid`.execute(tx);
  }
  await sql`update ${sql.table(f.table)} set status = 'published',
    valid_during = ${toRange(from, to ?? null)}::daterange, approved_by_user_id = ${userId}::uuid
    where ${sql.ref(f.id)} = ${doc.id}::uuid and status = 'validated'`.execute(tx);
  return byId(tx, kind, doc.id);
}
