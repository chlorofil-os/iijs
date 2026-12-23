// AP-07 audit, the writer (specs/16 "## AP-07"; doc 05 §9 and the audit_log row of the data model).
// The only code that inserts into platform.audit_log. There is no UPDATE or DELETE path: the
// grants give calc_app SELECT and INSERT only and platform.forbid_mutation() refuses the rest.
import { sql } from "kysely";
import type { Db } from "../db/index.js";
import { currentAuditContext } from "./context.js";
import { isForbiddenMetadataKey, isPiiField } from "./pii-fields.js";

/** A change of one field: before/after for non-PII fields, "changed" for PII fields. */
export type FieldChange = { before?: unknown; after?: unknown } | "changed";

export interface AuditEntry {
  /** Event name, lower snake case with dotted segments allowed (e.g. `login_success`, `settings.update`). */
  action: string;
  /** Entity type, lower snake case (e.g. `user`, `session`, `setting`). */
  entityType: string;
  /** Entity id as text (uuid text or a settings key); null when the event has no single entity. */
  entityId: string | null;
  fieldChanges?: Record<string, FieldChange>;
  /** Event context. `method`, `reason` and `target_hash` are strings; never the target or a code. */
  metadata?: Record<string, unknown>;
}

type StoredChange = { old?: unknown; new?: unknown } | { changed: true };

/**
 * The stored shape of field_changes (migration 0009 checks each value is an object with only
 * the keys old, new and changed). For a PII field only the name is kept, whatever the caller
 * passed: a value can never reach the row (behaviour 2).
 */
function storedFieldChanges(changes: Record<string, FieldChange> | undefined): Record<string, StoredChange> {
  const stored: Record<string, StoredChange> = {};
  if (changes === undefined) return stored;
  for (const [field, change] of Object.entries(changes)) {
    if (change === "changed" || isPiiField(field)) {
      stored[field] = { changed: true };
      continue;
    }
    const value: { old?: unknown; new?: unknown } = {};
    // undefined has no JSON form; a field that did not exist before is recorded without `old`.
    if (change.before !== undefined) value.old = change.before;
    if (change.after !== undefined) value.new = change.after;
    stored[field] = value;
  }
  return stored;
}

function storedMetadata(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  const stored: Record<string, unknown> = {};
  if (metadata === undefined) return stored;
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined || isForbiddenMetadataKey(key)) continue;
    stored[key] = value;
  }
  return stored;
}

/**
 * Writes one audit row through the caller's transaction (behaviour 3): the change and its row
 * commit or roll back together.
 *
 * - `actor_user_id` is the transaction's actor user (`platform.actor_user_id()`); NULL for the
 *   system actor and for the authentication actor before a user is known (failed sign-ins).
 * - `actor_role_name` is `system` under the system actor (the insert policy requires it),
 *   otherwise the role of the request context, or NULL when none is bound.
 * - `ip_address` and `request_id` come from the request context; NULL for jobs.
 */
export async function audit(trx: Db, entry: AuditEntry): Promise<void> {
  const context = currentAuditContext();
  const role = context.roleName ?? null;
  await trx
    .insertInto("platform.audit_log")
    .values({
      actor_user_id: sql<string | null>`platform.actor_user_id()`,
      actor_role_name: sql<string | null>`case when platform.actor_kind() = 'system' then 'system' else ${role}::text end`,
      ip_address: context.ipAddress ?? null,
      request_id: context.requestId ?? null,
      action_name: entry.action,
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      field_changes: JSON.stringify(storedFieldChanges(entry.fieldChanges)),
      metadata: JSON.stringify(storedMetadata(entry.metadata)),
    })
    .execute();
}

/** Whether an action on an entity is on record, since `since` when given: lets a repeated job see what it has already done. */
export async function wasAudited(trx: Db, action: string, entityType: string, entityId: string, since?: Date): Promise<boolean> {
  let query = trx.selectFrom("platform.audit_log").select("audit_log_id").where("entity_type", "=", entityType).where("entity_id", "=", entityId).where("action_name", "=", action);
  if (since !== undefined) query = query.where("occurred_at", ">=", since.toISOString());
  return (await query.limit(1).executeTakeFirst()) !== undefined;
}
