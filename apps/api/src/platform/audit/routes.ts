// AP-07 audit, `GET /audit-log` (specs/16 "## AP-07", behaviour 6; doc 06: super_admin, filter by
// actor, entity type/id, action, period; cursor pagination `?page[size]=&page[after]=` →
// `{data, meta{next}}`).
//
// HTTP-agnostic: AP-05 (http) mounts the route object, parses the query string into a flat
// record, enforces `roles` through AP-18 and runs the handler with the actor of the session.
// A query that fails the schema throws a ZodError, which AP-05 maps to `validation_failed`.
// (confirm: the route object shape, to be aligned with AP-05 when it lands)
import { z } from "zod";
import type { Actor, Database } from "../db/index.js";

const DEFAULT_PAGE_SIZE = 25; // doc 06 example `page[size]=25`
const MAX_PAGE_SIZE = 100; // (confirm: the specs give no maximum)

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const instant = z.iso.datetime({ offset: true });

/** The cursor is the last `audit_log_id` of the page, opaque to the client (base64url). */
function encodeCursor(auditLogId: string): string {
  return Buffer.from(auditLogId, "utf8").toString("base64url");
}

const cursor = z
  .string()
  .transform((value) => Buffer.from(value, "base64url").toString("utf8"))
  .pipe(z.string().regex(/^[1-9][0-9]{0,18}$/));

export const auditLogQuerySchema = z
  .object({
    actor_user_id: uuid.optional(),
    entity_type: z.string().regex(/^[a-z][a-z0-9_]*$/).optional(),
    entity_id: z.string().min(1).max(200).optional(),
    action: z.string().regex(/^[a-z][a-z0-9_.]*$/).optional(),
    /** Period start, inclusive (occurred_at >= from). */
    from: instant.optional(),
    /** Period end, exclusive (occurred_at < to). */
    to: instant.optional(),
    "page[size]": z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
    "page[after]": cursor.optional(),
  })
  .strict();

export type AuditLogQuery = z.output<typeof auditLogQuerySchema>;

export interface AuditLogRow {
  audit_log_id: string;
  occurred_at: string;
  actor_user_id: string | null;
  actor_role_name: string | null;
  ip_address: string | null;
  request_id: string | null;
  action_name: string;
  entity_type: string;
  entity_id: string | null;
  /** Field names for PII fields, never values (AP-07 behaviour 2). */
  field_changes: unknown;
  metadata: unknown;
}

export interface AuditLogPage {
  data: AuditLogRow[];
  meta: { next: string | null };
}

/** Newest first; `page[after]` continues below the given id. */
export async function listAuditLog(db: Database, actor: Actor, query: AuditLogQuery): Promise<AuditLogPage> {
  const size = query["page[size]"];
  const rows = await db.withTransaction(actor, async (trx) => {
    let select = trx
      .selectFrom("platform.audit_log")
      .select([
        "audit_log_id",
        "occurred_at",
        "actor_user_id",
        "actor_role_name",
        "ip_address",
        "request_id",
        "action_name",
        "entity_type",
        "entity_id",
        "field_changes",
        "metadata",
      ])
      .orderBy("audit_log_id", "desc")
      .limit(size + 1);
    if (query.actor_user_id !== undefined) select = select.where("actor_user_id", "=", query.actor_user_id);
    if (query.entity_type !== undefined) select = select.where("entity_type", "=", query.entity_type);
    if (query.entity_id !== undefined) select = select.where("entity_id", "=", query.entity_id);
    if (query.action !== undefined) select = select.where("action_name", "=", query.action);
    if (query.from !== undefined) select = select.where("occurred_at", ">=", query.from);
    if (query.to !== undefined) select = select.where("occurred_at", "<", query.to);
    if (query["page[after]"] !== undefined) select = select.where("audit_log_id", "<", query["page[after]"]);
    return select.execute();
  });
  const hasMore = rows.length > size;
  const data = (hasMore ? rows.slice(0, size) : rows).map((row) => ({ ...row, audit_log_id: String(row.audit_log_id) }));
  const last = data.at(-1);
  return { data, meta: { next: hasMore && last !== undefined ? encodeCursor(last.audit_log_id) : null } };
}

export interface AuditLogRoute {
  method: "GET";
  path: "/audit-log";
  /** Roles allowed by the route × role matrix (AP-18). */
  roles: readonly ["super_admin"];
  handler(input: { actor: Actor; query: Record<string, unknown> }): Promise<{ status: 200; body: AuditLogPage }>;
}

export function auditLogRoute(db: Database): AuditLogRoute {
  return {
    method: "GET",
    path: "/audit-log",
    roles: ["super_admin"],
    async handler({ actor, query }) {
      const parsed = auditLogQuerySchema.parse(query);
      return { status: 200, body: await listAuditLog(db, actor, parsed) };
    },
  };
}
