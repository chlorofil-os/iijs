// AP-07 audit (specs/16 "## AP-07", LLD tests): a rolled-back change leaves no audit row; PII
// values never appear; update/delete of a row fails. Plus the LLD behaviour: the row columns
// from the request context (1), auth events carry method, reason and target_hash only (4),
// `GET /audit-log` filters and cursor pagination (6). The PII list is held against doc 05 §12 and
// the database (pii-fields.test.ts and the "PII list" block below).
//
// These tests need the migrated dev database (they run in the dev box, never on a host), as
// calc_app through AP-02 the way the AP-02 tests reach it (`options=-crole=calc_app` when the
// login is another role). The audit log is append-only, so a test row could never be removed:
// every row written here is rolled back with the transaction that wrote it, and read inside that
// transaction before it rolls back. (confirm: the specs do not say how a test reaches the
// database as calc_app.)
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { DatabaseError } from "pg";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config/index.js";
import { createDb } from "../db/index.js";
import type { Actor, Database, Db } from "../db/index.js";
import { audit, auditLogQuerySchema, listAuditLog, PII_FIELDS_BY_TABLE, withAuditContext } from "./index.js";

const SYSTEM: Actor = { kind: "system" };
const ENTITY_TYPE = "ap07_test";

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url === "") throw new Error("AP-07 audit tests need DATABASE_URL (the migrated dev database); run them in the dev box");
  return url;
}

/** The URL as given when it already logs in as `role`, else with a role switch at connection start. */
function urlAs(url: string, role: string): string {
  const parsed = new URL(url);
  if (decodeURIComponent(parsed.username) === role) return url;
  parsed.searchParams.set("options", `-crole=${role}`);
  return parsed.toString();
}

let db: Database;
beforeAll(() => {
  const url = requireDatabaseUrl();
  db = createDb(loadConfig({
    NODE_ENV: "development", HTTP_HOST: "127.0.0.1", HTTP_PORT: "3000", PUBLIC_ORIGIN: "http://localhost:3000",
    DATABASE_URL: urlAs(url, "calc_app"), DATABASE_READONLY_URL: urlAs(url, "calc_readonly"), DATABASE_POOL_MAX: "2",
    CRYPTO_PEPPER: "test-pepper", KEY_DRIVER: "file", KEY_REF: "/nonexistent", KEY_ACTIVE_VERSION: "1",
    STORAGE_DRIVER: "fs", STORAGE_FS_ROOT: "/tmp", OTP_DRIVER: "console", EMAIL_DRIVER: "console", LLM_DRIVER: "off",
  }));
});
afterAll(() => db.close());

class Rollback extends Error {}

/** Runs `fn` in a system transaction that is always rolled back, and returns what `fn` returned. */
async function rolledBack<T>(fn: (trx: Db) => Promise<T>): Promise<T> {
  let result: { value: T } | undefined;
  await expect(db.withTransaction(SYSTEM, async (trx) => {
    result = { value: await fn(trx) };
    throw new Rollback("roll back the test rows");
  })).rejects.toBeInstanceOf(Rollback);
  if (result === undefined) throw new Error("the test transaction returned nothing");
  return result.value;
}

interface StoredRow {
  audit_log_id: string;
  actor_user_id: string | null;
  actor_role_name: string | null;
  ip_address: string | null;
  request_id: string | null;
  action_name: string;
  entity_type: string;
  entity_id: string | null;
  field_changes: unknown;
  metadata: unknown;
}

async function rowsOf(trx: Db, entityId: string): Promise<StoredRow[]> {
  const result = await sql<StoredRow>`
    select audit_log_id::text as audit_log_id, actor_user_id::text as actor_user_id, actor_role_name,
           host(ip_address) as ip_address, request_id, action_name, entity_type, entity_id, field_changes, metadata
      from platform.audit_log where entity_type = ${ENTITY_TYPE} and entity_id = ${entityId}
     order by platform.audit_log.audit_log_id`.execute(trx);
  return result.rows;
}

function throttleKey(): string {
  return `ap07-test-${randomUUID()}`;
}

describe("audit(trx, entry)", () => {
  it("writes one row in the caller's transaction, with the columns of behaviour 1", async () => {
    const entityId = randomUUID();
    const rows = await rolledBack(async (trx) => {
      await withAuditContext({ requestId: "req-ap07-1", ipAddress: "203.0.113.7", roleName: "operations" }, () =>
        audit(trx, { action: "ap07_test.created", entityType: ENTITY_TYPE, entityId, metadata: { reason: "fixture" } }));
      return rowsOf(trx, entityId);
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      // The system actor has no user and always records itself as role system (policy_audit_log_insert).
      actor_user_id: null,
      actor_role_name: "system",
      ip_address: "203.0.113.7",
      request_id: "req-ap07-1",
      action_name: "ap07_test.created",
      entity_type: ENTITY_TYPE,
      entity_id: entityId,
      field_changes: {},
      metadata: { reason: "fixture" },
    });
  });

  it("records no ip address or request id outside a request (jobs)", async () => {
    const entityId = randomUUID();
    const rows = await rolledBack(async (trx) => {
      await audit(trx, { action: "ap07_test.job", entityType: ENTITY_TYPE, entityId });
      return rowsOf(trx, entityId);
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ip_address: null, request_id: null, actor_role_name: "system" });
  });

  it("leaves no audit row when the change rolls back (behaviour 3)", async () => {
    const entityId = randomUUID();
    const key = throttleKey();
    await expect(db.withTransaction(SYSTEM, async (trx) => {
      // The change and its audit row, then a failure before COMMIT.
      await trx.insertInto("iam.throttles").values({ key_hash: key, window_started_at: "2026-01-01T00:00:00Z", hit_count: 1 }).execute();
      await audit(trx, { action: "ap07_test.changed", entityType: ENTITY_TYPE, entityId });
      expect(await rowsOf(trx, entityId)).toHaveLength(1);
      throw new Rollback("the change fails");
    })).rejects.toBeInstanceOf(Rollback);

    const after = await db.withTransaction(SYSTEM, async (trx) => ({
      audit: await rowsOf(trx, entityId),
      change: await trx.selectFrom("iam.throttles").select("key_hash").where("key_hash", "=", key).execute(),
    }));
    expect(after).toEqual({ audit: [], change: [] });
  });

  it("rolls back with the change when the audit row is refused", async () => {
    const key = throttleKey();
    // An action name the table refuses (ck_audit_log_action_name): the change goes with it.
    await expect(db.withTransaction(SYSTEM, async (trx) => {
      await trx.insertInto("iam.throttles").values({ key_hash: key, window_started_at: "2026-01-01T00:00:00Z", hit_count: 1 }).execute();
      await audit(trx, { action: "Not An Action", entityType: ENTITY_TYPE, entityId: randomUUID() });
    })).rejects.toThrow();
    const change = await db.withTransaction(SYSTEM, (trx) => trx.selectFrom("iam.throttles").select("key_hash").where("key_hash", "=", key).execute());
    expect(change).toEqual([]);
  });
});

describe("PII values never appear (behaviour 2)", () => {
  const MOBILE_BEFORE = "+919000000001";
  const MOBILE_AFTER = "+919000000002";
  const NAME = "Test Person Fixture";
  const PAN = "ABCDE1234F";

  it("records only the field name of a PII field, even when the caller passes values", async () => {
    const entityId = randomUUID();
    const rows = await rolledBack(async (trx) => {
      await audit(trx, {
        action: "ap07_test.updated",
        entityType: ENTITY_TYPE,
        entityId,
        fieldChanges: {
          mobile_number: { before: MOBILE_BEFORE, after: MOBILE_AFTER },
          full_name: "changed",
          insured_name: { after: NAME },
          pan_encrypted: { before: PAN, after: PAN },
          pan_hash: { after: "c2FsdGVkLWhhc2gtZml4dHVyZQ" },
          status: { before: "pending", after: "active" },
          premium_amount: { before: "1000.00", after: "1100.50" },
        },
      });
      return rowsOf(trx, entityId);
    });
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row?.field_changes).toEqual({
      mobile_number: { changed: true },
      full_name: { changed: true },
      insured_name: { changed: true },
      pan_encrypted: { changed: true },
      pan_hash: { changed: true },
      status: { old: "pending", new: "active" },
      premium_amount: { old: "1000.00", new: "1100.50" },
    });
    const text = JSON.stringify(row);
    for (const value of [MOBILE_BEFORE, MOBILE_AFTER, NAME, PAN, "c2FsdGVkLWhhc2gtZml4dHVyZQ"]) expect(text).not.toContain(value);
  });

  it("records every PII column of doc 05 §12 by name only", async () => {
    const entityId = randomUUID();
    const columns = [...new Set(Object.values(PII_FIELDS_BY_TABLE).flat())];
    const fieldChanges = Object.fromEntries(columns.map((column) => [column, { before: `pii-before-${column}`, after: `pii-after-${column}` }]));
    const rows = await rolledBack(async (trx) => {
      await audit(trx, { action: "ap07_test.updated", entityType: ENTITY_TYPE, entityId, fieldChanges });
      return rowsOf(trx, entityId);
    });
    expect(rows[0]?.field_changes).toEqual(Object.fromEntries(columns.map((column) => [column, { changed: true }])));
    expect(JSON.stringify(rows[0])).not.toContain("pii-");
  });

  it("keeps an auth event to method, reason and target_hash, never the target or a code (behaviour 4)", async () => {
    const entityId = randomUUID();
    const rows = await rolledBack(async (trx) => {
      await audit(trx, {
        action: "login_failure",
        entityType: ENTITY_TYPE,
        entityId,
        metadata: { method: "otp_sms", reason: "code_mismatch", target_hash: "dGFyZ2V0LWhhc2g", target: MOBILE_BEFORE, code: "482913", otp: "482913", mobile_number: MOBILE_BEFORE },
      });
      return rowsOf(trx, entityId);
    });
    expect(rows[0]?.metadata).toEqual({ method: "otp_sms", reason: "code_mismatch", target_hash: "dGFyZ2V0LWhhc2g" });
    const text = JSON.stringify(rows[0]);
    expect(text).not.toContain(MOBILE_BEFORE);
    expect(text).not.toContain("482913");
  });
});

describe("an audit row cannot be changed (behaviour 5)", () => {
  async function caught(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    return undefined;
  }

  it("calc_app has no UPDATE, DELETE or TRUNCATE path", async () => {
    const statements: ((trx: Db) => Promise<unknown>)[] = [
      (trx: Db) => trx.updateTable("platform.audit_log").set({ action_name: "ap07_test.tampered" }).execute(),
      (trx: Db) => trx.deleteFrom("platform.audit_log").execute(),
      (trx: Db) => sql`truncate platform.audit_log`.execute(trx),
    ];
    for (const statement of statements) {
      const error = await caught(db.withTransaction(SYSTEM, statement));
      expect(error).toBeInstanceOf(pg.DatabaseError);
      expect((error as DatabaseError).code).toBe("42501"); // insufficient_privilege
    }
  });

  it("the login of the test database cannot change or remove a row either (platform.forbid_mutation)", async () => {
    // Whatever role DATABASE_URL logs in as (the dev stack's owner or a superuser): UPDATE and
    // DELETE are refused by the trigger (restrict_violation), the grants (insufficient_privilege),
    // or touch no row under the forced row level security; TRUNCATE is refused by its trigger.
    // The row is read back unchanged, and the whole transaction rolls back.
    const client = new pg.Client({ connectionString: requireDatabaseUrl() });
    await client.connect();
    try {
      await client.query("begin");
      // Act as the table owner when the login may (it bypasses no trigger), else as calc_app, the
      // role the AP-02 tests already require the login to reach. (confirm)
      const owner = (await client.query<{ tableowner: string }>("select tableowner from pg_tables where schemaname = 'platform' and tablename = 'audit_log'")).rows[0]?.tableowner ?? "calc_app";
      await client.query("savepoint as_owner");
      try {
        await client.query(`set local role ${client.escapeIdentifier(owner)}`);
      } catch {
        await client.query("rollback to savepoint as_owner");
        await client.query("set local role calc_app");
      }
      // The system actor: policy_audit_log_insert and policy_audit_log_staff_select admit it.
      await client.query("select set_config('app.actor_kind', 'system', true)");
      const entityId = randomUUID();
      const inserted = await client.query<{ audit_log_id: string }>(
        "insert into platform.audit_log (actor_role_name, action_name, entity_type, entity_id) values ('system', 'ap07_test.original', $1, $2) returning audit_log_id::text",
        [ENTITY_TYPE, entityId],
      );
      const id = inserted.rows[0]?.audit_log_id;
      expect(id).toBeDefined();

      const attempts: Array<[string, string]> = [
        ["update", "update platform.audit_log set action_name = 'ap07_test.tampered' where audit_log_id = $1"],
        ["delete", "delete from platform.audit_log where audit_log_id = $1"],
        ["truncate", "truncate platform.audit_log"],
      ];
      for (const [name, statement] of attempts) {
        await client.query("savepoint attempt");
        const error = await caught(client.query(statement, name === "truncate" ? [] : [id]).then((result) => {
          if ((result.rowCount ?? 0) > 0) throw new Error(`${name} changed ${result.rowCount} audit row(s)`);
        }));
        if (name === "truncate") expect(error).toBeInstanceOf(pg.DatabaseError);
        if (error !== undefined) {
          expect(error).toBeInstanceOf(pg.DatabaseError);
          expect(["23001", "42501"]).toContain((error as DatabaseError).code); // restrict_violation, insufficient_privilege
        }
        await client.query("rollback to savepoint attempt");
        const after = await client.query<{ action_name: string }>("select action_name from platform.audit_log where audit_log_id = $1", [id]);
        expect([name, after.rows]).toEqual([name, [{ action_name: "ap07_test.original" }]]);
      }
    } finally {
      await client.query("rollback").catch(() => undefined);
      await client.end();
    }
  });
});

describe("GET /audit-log (behaviour 6)", () => {
  it("filters by entity and action, newest first, with a cursor on audit_log_id", async () => {
    const entityId = randomUUID();
    const pages = await rolledBack(async (trx) => {
      for (const action of ["ap07_test.one", "ap07_test.two", "ap07_test.three", "ap07_test.other"]) {
        await audit(trx, { action, entityType: ENTITY_TYPE, entityId });
      }
      const ids = (await rowsOf(trx, entityId)).map((row) => row.audit_log_id);
      // listAuditLog joins the enclosing transaction (same actor), so it sees the uncommitted rows.
      const first = await listAuditLog(db, SYSTEM, auditLogQuerySchema.parse({ entity_type: ENTITY_TYPE, entity_id: entityId, "page[size]": "2" }));
      const second = await listAuditLog(db, SYSTEM, auditLogQuerySchema.parse({ entity_type: ENTITY_TYPE, entity_id: entityId, "page[size]": "2", "page[after]": first.meta.next ?? undefined }));
      const byAction = await listAuditLog(db, SYSTEM, auditLogQuerySchema.parse({ entity_type: ENTITY_TYPE, entity_id: entityId, action: "ap07_test.two" }));
      return { ids, first, second, byAction };
    });
    const descending = [...pages.ids].reverse();
    expect(pages.first.data.map((row) => row.audit_log_id)).toEqual(descending.slice(0, 2));
    expect(pages.first.meta.next).not.toBeNull();
    expect(pages.first.meta.next).not.toBe(descending[1]); // opaque, not the raw id
    expect(pages.second.data.map((row) => row.audit_log_id)).toEqual(descending.slice(2, 4));
    // Four rows: the second page holds the last two and ends the list.
    expect(pages.second.meta.next).toBeNull();
    expect(pages.byAction.data.map((row) => row.action_name)).toEqual(["ap07_test.two"]);
    expect(pages.byAction.meta.next).toBeNull();
  });

  it("filters by period: from inclusive, to exclusive", async () => {
    const entityId = randomUUID();
    const result = await rolledBack(async (trx) => {
      await audit(trx, { action: "ap07_test.one", entityType: ENTITY_TYPE, entityId });
      const occurred = (await sql<{ at: string }>`select to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at from platform.audit_log where entity_id = ${entityId}`.execute(trx)).rows[0]?.at ?? "";
      const query = (period: { from?: string; to?: string }) => listAuditLog(db, SYSTEM, auditLogQuerySchema.parse({ entity_type: ENTITY_TYPE, entity_id: entityId, ...period }));
      return {
        from: (await query({ from: occurred })).data.length,
        to: (await query({ to: occurred })).data.length,
        within: (await query({ from: "2000-01-01T00:00:00Z", to: "2999-01-01T00:00:00Z" })).data.length,
        before: (await query({ to: "2000-01-01T00:00:00Z" })).data.length,
      };
    });
    expect(result).toEqual({ from: 1, to: 0, within: 1, before: 0 });
  });
});

describe("PII list against the database (doc 05 §12)", () => {
  it("names only columns that exist on the four PII tables", async () => {
    const missing = await db.withTransaction(SYSTEM, async (trx) => {
      const result = await sql<{ table_name: string; column_name: string }>`
        select n.nspname || '.' || c.relname as table_name, a.attname as column_name
          from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
         where a.attnum > 0 and not a.attisdropped
           and n.nspname || '.' || c.relname = any (${Object.keys(PII_FIELDS_BY_TABLE)}::text[])`.execute(trx);
      const existing = new Set(result.rows.map((row) => `${row.table_name}.${row.column_name}`));
      return Object.entries(PII_FIELDS_BY_TABLE).flatMap(([table, columns]) => columns.filter((column) => !existing.has(`${table}.${column}`)).map((column) => `${table}.${column}`));
    });
    expect(missing).toEqual([]);
  });

  it("covers every column the data model comments as PII", async () => {
    const uncovered = await db.withTransaction(SYSTEM, async (trx) => {
      const result = await sql<{ table_name: string; column_name: string }>`
        select n.nspname || '.' || c.relname as table_name, a.attname as column_name
          from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
         where a.attnum > 0 and not a.attisdropped and c.relkind in ('r', 'p')
           and n.nspname = any (array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform'])
           and col_description(c.oid, a.attnum) ~ '\\mPII\\M'`.execute(trx);
      return result.rows
        .filter((row) => !(PII_FIELDS_BY_TABLE[row.table_name] ?? []).includes(row.column_name))
        .map((row) => `${row.table_name}.${row.column_name}`);
    });
    expect(uncovered).toEqual([]);
  });
});
