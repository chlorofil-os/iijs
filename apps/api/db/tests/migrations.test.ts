// AP-03 migrations (specs/16 "## AP-03", LLD tests): a fresh database migrates from empty; a rerun is a
// no-op; a changed applied file is REFUSING (behaviour 2); every object carries a COMMENT (behaviour 3);
// and the catalog tests of doc 05 §11.5 (behaviour 4) with the roles of behaviour 5: RLS per actor kind
// on every scoped table, every FK has a covering index, immutable tables are not updatable by calc_app,
// SECURITY DEFINER functions have a fixed search_path, owner calc_definer and EXECUTE only for calc_app,
// calc_readonly cannot widen its view, the secret-column naming and grants rule, owner-scoped uniques.
// Rules: doc 05 §11.2 (roles), §11.3 (RLS), §11.4 (uniqueness), §11.5 (CI).
//
// These tests run in the dev box, never on a host. They create a throwaway database next to the one
// MIGRATE_DATABASE_URL (or DATABASE_URL) points at, run scripts/migrate.mjs on it exactly as
// `npm run db:migrate` does, inspect it and drop it at the end. The login therefore needs the rights
// the first migration needs anyway (CREATE DATABASE, CREATE EXTENSION, role attributes: in practice
// the dev stack's database superuser). (confirm: the specs do not say which login the catalog tests
// use, nor whether they run on a throwaway database or on the dev database itself.)
// Role passwords are never passed to the runner here: CALC_*_PASSWORD are removed from its
// environment, so the cluster-wide roles keep their login state.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
// plain node script without type declarations (this folder is outside the tsc include of apps/api)
import { runCommentCheck } from "../../scripts/check-comments.mjs";

vi.setConfig({ testTimeout: 120_000 });

const API_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const MIGRATE_SCRIPT = path.join(API_DIR, "scripts", "migrate.mjs");
const CHECK_COMMENTS_SCRIPT = path.join(API_DIR, "scripts", "check-comments.mjs");
const MIGRATIONS_DIR = path.join(API_DIR, "db", "migrations");
const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;

/** The eight context schemas (doc 05 §1). */
const CONTEXT_SCHEMAS = ["iam", "catalog", "tariff", "quotes", "partners", "policies", "commission", "platform"];
/** Every schema calc_migrator owns (doc 05 §11.2: the eight and `workspace`). */
const OWNED_SCHEMAS = [...CONTEXT_SCHEMAS, "workspace"];
const ROLES = ["calc_migrator", "calc_app", "calc_readonly", "calc_definer"] as const;
/** The ledger itself is the runner's, outside RLS (migration 0010 excludes it). */
const LEDGER = "platform.schema_migrations";
/**
 * The dedicated-business placement (migration 0023, TEN-01): one row, no user data. It is read
 * before any actor is set, by calc_app and by calc_readonly, to bind the transaction to the
 * business (src/platform/db/transaction.ts), so it stays outside RLS like the ledger.
 */
const PLACEMENT = "iam.business_placement";
const INSUFFICIENT_PRIVILEGE = "42501";

// ---------------------------------------------------------------- database plumbing

function adminUrl(): string {
  const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
  if (url === undefined || url === "") {
    throw new Error("AP-03 migration tests need MIGRATE_DATABASE_URL or DATABASE_URL (a privileged login); run them in the dev box");
  }
  return url;
}

/** The same connection string pointing at another database (works for host and unix-socket URLs). */
function withDatabase(url: string, database: string): string {
  const match = /^(postgres(?:ql)?:\/\/[^/?]*)(\/[^?]*)?(\?.*)?$/.exec(url);
  if (match === null) throw new Error("MIGRATE_DATABASE_URL / DATABASE_URL is not a postgres:// URL");
  return `${match[1]}/${database}${match[3] ?? ""}`;
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a script of apps/api the way `npm run db:*` does, with a clean database environment. */
function runScript(script: string, env: Record<string, string>): RunResult {
  const base: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (["DATABASE_URL", "MIGRATE_DATABASE_URL", "MIGRATIONS_DIR"].includes(key) || /^CALC_[A-Z_]+_PASSWORD$/.test(key)) continue;
    base[key] = value;
  }
  const result = spawnSync(process.execPath, [script], { cwd: API_DIR, env: { ...base, ...env }, encoding: "utf8", timeout: 240_000 });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function migrationFiles(dir: string): { name: string; checksum: string }[] {
  return readdirSync(dir)
    .filter((name) => MIGRATION_FILE.test(name))
    .sort()
    .map((name) => ({ name, checksum: sha256(readFileSync(path.join(dir, name))) }));
}

interface LedgerRow {
  migration_name: string;
  file_checksum: string;
  applied_at: string;
}

async function readLedger(client: pg.Client): Promise<LedgerRow[]> {
  const { rows } = await client.query<LedgerRow>(
    `select migration_name, file_checksum, applied_at::text as applied_at from platform.schema_migrations order by migration_name`,
  );
  return rows;
}

const errorCode = (e: unknown): string | undefined => (e as { code?: string }).code;

// ---------------------------------------------------------------- the throwaway database

const databaseName = `calc_ap03_test_${randomBytes(6).toString("hex")}`;
let admin: pg.Client; // connected to the database the URL names, to create and drop the throwaway one
let db: pg.Client; // connected to the throwaway database
let freshDbUrl: string;
let firstRun: RunResult;
const scratchDirs: string[] = [];

beforeAll(async () => {
  const url = adminUrl();
  admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`create database ${admin.escapeIdentifier(databaseName)}`);
  freshDbUrl = withDatabase(url, databaseName);
  firstRun = runScript(MIGRATE_SCRIPT, { MIGRATE_DATABASE_URL: freshDbUrl });
  db = new pg.Client({ connectionString: freshDbUrl });
  await db.connect();
}, 300_000);

afterAll(async () => {
  await db?.end().catch(() => {});
  if (admin !== undefined) {
    await admin.query(`drop database if exists ${admin.escapeIdentifier(databaseName)} with (force)`).catch(() => {});
    await admin.end().catch(() => {});
  }
  for (const dir of scratchDirs) rmSync(dir, { recursive: true, force: true });
}, 120_000);

/** A copy of db/migrations in a scratch folder, to change without touching the repository. */
function copyOfMigrations(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "calc-ap03-"));
  scratchDirs.push(dir);
  for (const name of readdirSync(MIGRATIONS_DIR).filter((n) => MIGRATION_FILE.test(n))) {
    copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(dir, name));
  }
  return dir;
}

// ---------------------------------------------------------------- runner

describe("migration runner (scripts/migrate.mjs)", () => {
  it("migrates a fresh database from empty and records every file with its SHA-256", async () => {
    expect(firstRun.status, firstRun.stderr).toBe(0);
    const files = migrationFiles(MIGRATIONS_DIR);
    expect(files.length).toBeGreaterThanOrEqual(11);
    for (const f of files) expect(firstRun.stdout).toContain(`apply ${f.name} ... ok`);
    const ledger = await readLedger(db);
    expect(ledger.map((r) => ({ name: r.migration_name, checksum: r.file_checksum }))).toEqual(files);
    // behaviour 1: the eight context schemas (and workspace) exist and calc_migrator owns them
    const { rows } = await db.query<{ nspname: string; owner: string }>(
      `select nspname, pg_get_userbyid(nspowner) as owner from pg_namespace where nspname = any($1) order by nspname`,
      [OWNED_SCHEMAS],
    );
    expect(rows.map((r) => r.nspname).sort()).toEqual([...OWNED_SCHEMAS].sort());
    for (const r of rows) expect(r.owner, `owner of schema ${r.nspname}`).toBe("calc_migrator");
  });

  it("a rerun is a no-op: nothing applied, the ledger unchanged", async () => {
    const before = await readLedger(db);
    const rerun = runScript(MIGRATE_SCRIPT, { MIGRATE_DATABASE_URL: freshDbUrl });
    expect(rerun.status).toBe(0);
    expect(rerun.stdout).not.toMatch(/^apply /m);
    expect(rerun.stdout).toContain(`up to date (${before.length} migrations applied)`);
    expect(await readLedger(db)).toEqual(before);
  }, 240_000);

  it("refuses a changed applied file before touching anything", async () => {
    const before = await readLedger(db);
    const dir = copyOfMigrations();
    const changed = before[1]!.migration_name; // 0002, applied above
    appendFileSync(path.join(dir, changed), "\n-- edited after it was applied\n");
    // a pending file after the last one must not be applied either: the refusal comes first
    writeFileSync(path.join(dir, "9999_ap03_probe.sql"), "create table platform.ap03_probe (probe_id integer);\n");
    const run = runScript(MIGRATE_SCRIPT, { MIGRATE_DATABASE_URL: freshDbUrl, MIGRATIONS_DIR: dir });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`REFUSING: applied migration ${changed} was modified`);
    expect(await readLedger(db)).toEqual(before);
    const probe = await db.query(`select to_regclass('platform.ap03_probe') as t`);
    expect(probe.rows[0].t).toBeNull();
  }, 240_000);

  it("refuses a new file that sorts before the last applied one", async () => {
    const before = await readLedger(db);
    const dir = copyOfMigrations();
    const last = before.at(-1)!.migration_name;
    // the first free number below the last applied file
    const taken = new Set(before.map((r) => r.migration_name.slice(0, 4)));
    let n = Number(last.slice(0, 4)) - 1;
    while (n > 0 && taken.has(String(n).padStart(4, "0"))) n -= 1;
    expect(n).toBeGreaterThan(0);
    const name = `${String(n).padStart(4, "0")}_ap03_out_of_order.sql`;
    writeFileSync(path.join(dir, name), "create table platform.ap03_probe (probe_id integer);\n");
    const run = runScript(MIGRATE_SCRIPT, { MIGRATE_DATABASE_URL: freshDbUrl, MIGRATIONS_DIR: dir });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`REFUSING: ${name} sorts before already-applied ${last}`);
    expect(await readLedger(db)).toEqual(before);
  }, 240_000);

  it("refuses when an applied file is missing", async () => {
    const before = await readLedger(db);
    const dir = copyOfMigrations();
    const removed = before[2]!.migration_name;
    rmSync(path.join(dir, removed));
    const run = runScript(MIGRATE_SCRIPT, { MIGRATE_DATABASE_URL: freshDbUrl, MIGRATIONS_DIR: dir });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`applied migration ${removed} is missing`);
    expect(await readLedger(db)).toEqual(before);
  }, 240_000);

  it("exits 2 without a database URL", () => {
    expect(runScript(MIGRATE_SCRIPT, {}).status).toBe(2);
    expect(runScript(CHECK_COMMENTS_SCRIPT, {}).status).toBe(2);
  });
});

// ---------------------------------------------------------------- comments (behaviour 3)

describe("db:check-comments", () => {
  it("finds a COMMENT on every object of the migrated database", async () => {
    const { problems, counts } = (await runCommentCheck(db)) as {
      problems: string[];
      counts: Record<string, { total: number; commented: number }>;
    };
    expect(problems).toEqual([]);
    for (const kind of ["schema", "table", "column", "function", "sequence", "constraint", "index", "trigger", "policy"]) {
      expect(counts[kind]?.total, `objects of kind ${kind}`).toBeGreaterThan(0);
    }
  });

  it("exits 0 on the migrated database", () => {
    const run = runScript(CHECK_COMMENTS_SCRIPT, { MIGRATE_DATABASE_URL: freshDbUrl });
    expect(run.stdout).toContain("problems: 0");
    expect(run.status).toBe(0);
  }, 120_000);
});

// ---------------------------------------------------------------- catalog tests (behaviour 4, doc 05 §11.5)

describe("roles (behaviour 5, doc 05 §11.2)", () => {
  it("no role is superuser, creates roles or databases, or bypasses RLS; calc_definer cannot log in", async () => {
    const { rows } = await db.query<{
      rolname: string; rolsuper: boolean; rolcreaterole: boolean; rolcreatedb: boolean; rolbypassrls: boolean; rolcanlogin: boolean;
    }>(`select rolname, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolcanlogin from pg_roles where rolname = any($1)`, [ROLES]);
    expect(rows.map((r) => r.rolname).sort()).toEqual([...ROLES].sort());
    for (const r of rows) {
      expect({ role: r.rolname, superuser: r.rolsuper, createrole: r.rolcreaterole, createdb: r.rolcreatedb, bypassrls: r.rolbypassrls })
        .toEqual({ role: r.rolname, superuser: false, createrole: false, createdb: false, bypassrls: false });
    }
    expect(rows.find((r) => r.rolname === "calc_definer")!.rolcanlogin).toBe(false);
  });

  it("only calc_migrator may CREATE in any schema or in public; calc_app and calc_readonly own nothing (no DDL)", async () => {
    const { rows } = await db.query<{ role: string; schema: string }>(
      `select r.rolname as role, n.nspname as schema from pg_roles r cross join pg_namespace n
        where r.rolname = any($1) and n.nspname = any($2) and has_schema_privilege(r.oid, n.oid, 'CREATE')`,
      [["calc_app", "calc_readonly", "calc_definer"], [...OWNED_SCHEMAS, "public"]],
    );
    expect(rows).toEqual([]);
    const publicCreate = await db.query<{ schema: string }>(
      `select n.nspname as schema from pg_namespace n, aclexplode(n.nspacl) a
        where n.nspname = any($1) and a.grantee = 0 and a.privilege_type = 'CREATE'`,
      [[...OWNED_SCHEMAS, "public"]],
    );
    expect(publicCreate.rows).toEqual([]);
    const owned = await db.query<{ object: string }>(
      `select format('%I.%I', n.nspname, c.relname) as object from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where pg_get_userbyid(c.relowner) in ('calc_app', 'calc_readonly')
       union all
       select p.oid::regprocedure::text from pg_proc p where pg_get_userbyid(p.proowner) in ('calc_app', 'calc_readonly')
       union all
       select n.nspname from pg_namespace n where pg_get_userbyid(n.nspowner) in ('calc_app', 'calc_readonly', 'calc_definer')`,
    );
    expect(owned.rows).toEqual([]);
  });

  it("calc_readonly has no USAGE on platform", async () => {
    const { rows } = await db.query(`select has_schema_privilege('calc_readonly', 'platform', 'USAGE') as ok`);
    expect(rows[0].ok).toBe(false);
  });
});

/** Settings a request transaction carries (doc 05 §11.3). */
interface ActorSettings {
  kind?: string;
  userId?: string;
  partnerId?: string;
}

/**
 * Runs `fn` inside one transaction that is always rolled back. `as` switches to a role and the
 * session settings inside a savepoint, runs one statement and rolls the savepoint back, so the role,
 * the settings and any error stay local to that statement.
 */
async function inRolledBackTransaction(
  fn: (as: (role: string, settings: ActorSettings, sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; code?: string }>) => Promise<void>,
): Promise<void> {
  await db.query("begin");
  try {
    await fn(async (role, settings, sql, params = []) => {
      await db.query("savepoint actor");
      try {
        await db.query(`set local role ${db.escapeIdentifier(role)}`);
        await db.query(
          `select set_config('app.actor_kind', $1, true), set_config('app.user_id', $2, true), set_config('app.partner_id', $3, true)`,
          [settings.kind ?? "", settings.userId ?? "", settings.partnerId ?? ""],
        );
        const { rows } = await db.query(sql, params);
        return { rows };
      } catch (e) {
        const code = errorCode(e);
        if (code === undefined) throw e;
        return { rows: [], code };
      } finally {
        await db.query("rollback to savepoint actor");
      }
    });
  } finally {
    await db.query("rollback");
  }
}

// anonymised fixtures: made-up ids and numbers, rolled back at the end of each test
const USER_A = "0193a1b2-c3d4-7e5f-8a6b-00000000000a";
const USER_B = "0193a1b2-c3d4-7e5f-8a6b-00000000000b";
const PARTNER_A = "0193a1b2-c3d4-7e5f-8a6b-0000000000a1";
const PARTNER_B = "0193a1b2-c3d4-7e5f-8a6b-0000000000b1";
const FIXTURES = `
  insert into iam.users (user_id, full_name, mobile_number, status) values
    ('${USER_A}', 'Fixture User A', '+919000000001', 'active'),
    ('${USER_B}', 'Fixture User B', '+919000000002', 'active');
  insert into partners.partners (partner_id, user_id, partner_type) values
    ('${PARTNER_A}', '${USER_A}', 'dealer'),
    ('${PARTNER_B}', '${USER_B}', 'dealer');`;

describe("RLS (doc 05 §11.3)", () => {
  it("FORCE ROW LEVEL SECURITY is on every table of the context schemas and workspace", async () => {
    const { rows } = await db.query<{ table_name: string; enabled: boolean; forced: boolean }>(
      `select format('%I.%I', n.nspname, c.relname) as table_name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = any($1) and c.relkind in ('r', 'p') and format('%I.%I', n.nspname, c.relname) <> all($2)
        order by 1`,
      [OWNED_SCHEMAS, [LEDGER, PLACEMENT]],
    );
    expect(rows.length).toBeGreaterThanOrEqual(45);
    expect(rows.filter((r) => !r.enabled || !r.forced).map((r) => r.table_name)).toEqual([]);
  });

  it("no application role can read the migration ledger", async () => {
    const { rows } = await db.query(
      `select r.rolname from pg_roles r where r.rolname = any($1) and has_any_column_privilege(r.oid, $2::regclass, 'SELECT')`,
      [["calc_app", "calc_readonly", "calc_definer"], LEDGER],
    );
    expect(rows).toEqual([]);
  });

  it("every setting-keyed policy applies to calc_app and calc_migrator only, never PUBLIC, calc_readonly or calc_definer", async () => {
    const { rows } = await db.query<{ policy: string; roles: string[] }>(
      `select format('%I.%I.%I', n.nspname, c.relname, p.polname) as policy,
              array(select case when r = 0 then 'PUBLIC' else pg_get_userbyid(r) end from unnest(p.polroles) r order by 1)::text[] as roles
         from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = any($1)
          and concat_ws(' ', pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
              ~ '(actor_kind|actor_user_id|actor_partner_id|current_setting)\\('`,
      [OWNED_SCHEMAS],
    );
    expect(rows.length).toBeGreaterThan(0);
    const allowed = new Set(["calc_app", "calc_migrator"]);
    expect(rows.filter((r) => r.roles.some((role) => !allowed.has(role)))).toEqual([]);
  });

  it("each actor kind sees what the §11.3 matrix gives it; an unset or unknown kind sees no rows", async () => {
    await inRolledBackTransaction(async (as) => {
      // fixtures stay for the whole transaction: written outside the per-statement savepoint
      await db.query(`set local role calc_migrator`);
      await db.query(`select set_config('app.actor_kind', 'system', true)`);
      await db.query(FIXTURES);
      await db.query(`reset role`);

      const users = `select user_id from iam.users where user_id in ('${USER_A}', '${USER_B}') order by user_id`;
      const partners = `select partner_id from partners.partners where partner_id in ('${PARTNER_A}', '${PARTNER_B}') order by partner_id`;
      const classes = `select count(*)::int as n from catalog.vehicle_classes`;
      const ids = (r: { rows: Record<string, unknown>[] }) => r.rows.map((row) => Object.values(row)[0]);

      const partnerA: ActorSettings = { kind: "partner", userId: USER_A, partnerId: PARTNER_A };
      const agentA: ActorSettings = { kind: "agent", userId: USER_A };
      const expectations: [string, ActorSettings, unknown[], unknown[], boolean][] = [
        // label, settings, iam.users, partners.partners, reads the reference tables
        ["unset", {}, [], [], false],
        ["unknown kind", { kind: "superuser", userId: USER_A, partnerId: PARTNER_A }, [], [], false],
        ["partner", partnerA, [USER_A], [PARTNER_A], true],
        ["agent", agentA, [USER_A], [], true],
        ["authentication", { kind: "authentication" }, [USER_A, USER_B], [], false],
        ["staff", { kind: "staff", userId: USER_A }, [USER_A, USER_B], [PARTNER_A, PARTNER_B], true],
        ["system", { kind: "system" }, [USER_A, USER_B], [PARTNER_A, PARTNER_B], true],
      ];
      const vehicleClassCount = Number((await as("calc_migrator", { kind: "system" }, classes)).rows[0]!.n);
      expect(vehicleClassCount).toBeGreaterThan(0); // migration 0003 creates them
      for (const [label, settings, expectedUsers, expectedPartners, readsReference] of expectations) {
        expect(ids(await as("calc_app", settings, users)), `${label}: iam.users`).toEqual(expectedUsers);
        expect(ids(await as("calc_app", settings, partners)), `${label}: partners.partners`).toEqual(expectedPartners);
        const n = Number((await as("calc_app", settings, classes)).rows[0]!.n);
        expect(n, `${label}: catalog.vehicle_classes`).toBe(readsReference ? vehicleClassCount : 0);
      }
    });
  });

  it("an unset actor sees no row of any table calc_app may read", async () => {
    const { rows: tables } = await db.query<{ table_name: string }>(
      `select format('%I.%I', n.nspname, c.relname) as table_name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = any($1) and c.relkind in ('r', 'p') and has_table_privilege('calc_app', c.oid, 'SELECT')
          and format('%I.%I', n.nspname, c.relname) <> $2 order by 1`,
      [OWNED_SCHEMAS, PLACEMENT],
    );
    expect(tables.length).toBeGreaterThan(0);
    await inRolledBackTransaction(async (as) => {
      const seen: string[] = [];
      for (const { table_name } of tables) {
        const r = await as("calc_app", {}, `select count(*)::int as n from ${table_name}`);
        if (r.code !== undefined || Number(r.rows[0]!.n) !== 0) seen.push(`${table_name}: ${r.code ?? r.rows[0]!.n}`);
      }
      expect(seen).toEqual([]);
    });
  });
});

describe("FK indexes (doc 05 §11.1)", () => {
  it("every foreign key has an index whose leading columns are the key columns", async () => {
    const { rows } = await db.query<{ fk: string }>(
      `select format('%I.%I.%I', n.nspname, c.relname, k.conname) as fk
         from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
        where k.contype = 'f' and n.nspname = any($1)
          and not exists (
            select 1 from pg_index i
             where i.indrelid = k.conrelid and i.indpred is null and i.indnkeyatts >= cardinality(k.conkey)
               and (select array_agg(x order by x) from unnest((string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(k.conkey)]) x)
                 = (select array_agg(x order by x) from unnest(k.conkey) x))
        order by 1`,
      [OWNED_SCHEMAS],
    );
    expect(rows.map((r) => r.fk)).toEqual([]);
  });
});

describe("immutable tables (doc 05 §11.2)", () => {
  it("calc_app holds no UPDATE or DELETE on a table whose rows platform.forbid_mutation() protects", async () => {
    const { rows } = await db.query<{ table_name: string; forbids_update: boolean; forbids_delete: boolean }>(
      `select format('%I.%I', n.nspname, c.relname) as table_name,
              bool_or(g.tgtype::int & 16 <> 0) as forbids_update, bool_or(g.tgtype::int & 8 <> 0) as forbids_delete
         from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
         join pg_proc p on p.oid = g.tgfoid join pg_namespace pn on pn.oid = p.pronamespace
        where not g.tgisinternal and pn.nspname = 'platform' and p.proname = 'forbid_mutation' and n.nspname = any($1)
        group by 1 order by 1`,
      [OWNED_SCHEMAS],
    );
    const byName = new Map(rows.map((r) => [r.table_name, r]));
    // the two the spec names: the audit log (INSERT-only, doc 05 §9) and the commission entries (immutable snapshots)
    for (const t of ["platform.audit_log", "commission.entries"]) {
      expect(byName.get(t), `${t} has the forbid_mutation trigger`).toMatchObject({ forbids_update: true, forbids_delete: true });
    }
    const granted: string[] = [];
    for (const r of rows) {
      const { rows: p } = await db.query<{ can_update: boolean; can_delete: boolean; can_truncate: boolean }>(
        `select has_table_privilege('calc_app', $1::regclass, 'UPDATE') as can_update,
                has_table_privilege('calc_app', $1::regclass, 'DELETE') as can_delete,
                has_table_privilege('calc_app', $1::regclass, 'TRUNCATE') as can_truncate`,
        [r.table_name],
      );
      if (r.forbids_update && p[0]!.can_update) granted.push(`${r.table_name}: UPDATE`);
      if (r.forbids_delete && p[0]!.can_delete) granted.push(`${r.table_name}: DELETE`);
      if (p[0]!.can_truncate) granted.push(`${r.table_name}: TRUNCATE`);
    }
    expect(granted).toEqual([]);
  });

  it("an UPDATE or DELETE by calc_app, even as the system actor, is refused", async () => {
    await inRolledBackTransaction(async (as) => {
      const system = { kind: "system" };
      expect((await as("calc_app", system, `update platform.audit_log set action_name = action_name`)).code).toBe(INSUFFICIENT_PRIVILEGE);
      expect((await as("calc_app", system, `delete from platform.audit_log`)).code).toBe(INSUFFICIENT_PRIVILEGE);
      expect((await as("calc_app", system, `update commission.entries set entry_reason = entry_reason`)).code).toBe(INSUFFICIENT_PRIVILEGE);
      expect((await as("calc_app", system, `delete from commission.entries`)).code).toBe(INSUFFICIENT_PRIVILEGE);
    });
  });
});

describe("SECURITY DEFINER functions (doc 05 §11.4)", () => {
  it("each has a fixed search_path, is owned by calc_definer and is executable by calc_app only", async () => {
    const { rows } = await db.query<{ fn: string; owner: string; config: string[] | null; default_acl: boolean; executors: string[] | null }>(
      `select p.oid::regprocedure::text as fn, pg_get_userbyid(p.proowner) as owner, p.proconfig as config,
              p.proacl is null as default_acl,
              (select array_agg(g order by g) from (
                 select distinct case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as g
                   from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) s)::text[] as executors
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prosecdef and n.nspname = any($1) order by 1`,
      [OWNED_SCHEMAS],
    );
    const names = rows.map((r) => r.fn);
    expect(names).toContain("policies.policy_number_taken_elsewhere(uuid,text,uuid)");
    expect(names).toContain("partners.pan_hash_taken_elsewhere(text,uuid)");
    const wrong = rows
      .map((r) => ({
        fn: r.fn,
        fixedSearchPath: (r.config ?? []).some((c) => c.startsWith("search_path=")),
        owner: r.owner,
        executors: r.default_acl ? ["PUBLIC"] : (r.executors ?? []),
      }))
      .filter((r) => !r.fixedSearchPath || r.owner !== "calc_definer" || r.executors.join(",") !== "calc_app");
    expect(wrong).toEqual([]);
    const { rows: others } = await db.query(
      `select p.oid::regprocedure::text as fn from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.prosecdef and n.nspname = any($1)
          and (has_function_privilege('calc_readonly', p.oid, 'EXECUTE') or has_function_privilege('calc_migrator', p.oid, 'EXECUTE'))`,
      [OWNED_SCHEMAS],
    );
    expect(others).toEqual([]);
  });
});

describe("calc_readonly cannot widen its view (doc 05 §11.2)", () => {
  /** Tables that hold PII or secrets: no privilege, no policy (doc 05 §11.2, migration 0011). */
  const DENIED = ["policies.policyholders", "quotes.subjects", "partners.kyc", "partners.tax_profiles"];
  /** Free-text or PII columns of otherwise readable tables. */
  const DENIED_COLUMNS: [string, string][] = [
    ["policies.motor", "vehicle_registration_number"],
    ["quotes.quotes", "calculation_inputs"],
    ["commission.entries", "entry_reason"],
    ["commission.batches", "invoice_snapshot"],
  ];

  it("every policy that applies to calc_readonly or calc_definer has a fixed predicate", async () => {
    const { rows } = await db.query<{ policy: string; predicate: string }>(
      `select format('%I.%I.%I', n.nspname, c.relname, p.polname) as policy,
              concat_ws(' ', pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)) as predicate
         from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = any($1)
          and (p.polroles && array[0::oid, 'calc_readonly'::regrole::oid, 'calc_definer'::regrole::oid])`,
      [OWNED_SCHEMAS],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => /(actor_kind|actor_user_id|actor_partner_id|current_setting)\(/.test(r.predicate))).toEqual([]);
    const readonlyPolicies = await db.query<{ polname: string; polcmd: string }>(
      `select p.polname, p.polcmd::text as polcmd from pg_policy p where p.polroles && array['calc_readonly'::regrole::oid]`,
    );
    for (const p of readonlyPolicies.rows) {
      expect(p.polname, "readonly policies are named policy_<table>_readonly").toMatch(/^policy_[a-z0-9_]+_readonly$/);
      expect(p.polcmd, `${p.polname} is FOR SELECT`).toBe("r");
    }
  });

  it("holds no privilege on the PII and secret tables, nor on any iam table but iam.method_policies, nor on platform", async () => {
    const { rows: iamTables } = await db.query<{ table_name: string }>(
      `select format('%I.%I', n.nspname, c.relname) as table_name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('iam', 'platform') and c.relkind in ('r', 'p', 'v', 'm')`,
    );
    const denied = [...DENIED, ...iamTables.map((r) => r.table_name).filter((t) => t !== "iam.method_policies" && t !== PLACEMENT)];
    expect(denied).toEqual(expect.arrayContaining(["iam.users", "iam.user_roles", "iam.consents", "platform.documents", "platform.audit_log", "platform.settings", "platform.number_sequences"]));
    const { rows } = await db.query<{ table_name: string }>(
      `select t as table_name from unnest($1::text[]) t
        where has_any_column_privilege('calc_readonly', t::regclass, 'SELECT')
           or has_table_privilege('calc_readonly', t::regclass, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        order by 1`,
      [denied],
    );
    expect(rows).toEqual([]);
    const { rows: policies } = await db.query(
      `select p.polname from pg_policy p where p.polrelid = any($1::text[]::regclass[]) and p.polroles && array['calc_readonly'::regrole::oid]`,
      [denied],
    );
    expect(policies).toEqual([]);
    for (const [table, column] of DENIED_COLUMNS) {
      const r = await db.query(`select has_column_privilege('calc_readonly', $1::regclass, $2, 'SELECT') as ok`, [table, column]);
      expect(r.rows[0].ok, `${table}.${column}`).toBe(false);
    }
  });

  it("holds SELECT only, anywhere", async () => {
    const { rows } = await db.query(
      `select format('%I.%I', n.nspname, c.relname) as table_name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = any($1) and c.relkind in ('r', 'p')
          and (has_table_privilege('calc_readonly', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
               or has_any_column_privilege('calc_readonly', c.oid, 'INSERT, UPDATE, REFERENCES'))`,
      [OWNED_SCHEMAS],
    );
    expect(rows).toEqual([]);
  });

  it("setting app.* changes nothing: PII stays denied and fixed policies stay fixed", async () => {
    await inRolledBackTransaction(async (as) => {
      await db.query(`set local role calc_migrator`);
      await db.query(`select set_config('app.actor_kind', 'system', true)`);
      await db.query(FIXTURES);
      await db.query(`reset role`);
      const partners = `select partner_id from partners.partners where partner_id in ('${PARTNER_A}', '${PARTNER_B}') order by partner_id`;
      for (const settings of [{}, { kind: "system" }, { kind: "staff", userId: USER_A }, { kind: "partner", userId: USER_A, partnerId: PARTNER_A }]) {
        expect((await as("calc_readonly", settings, `select count(*) from iam.users`)).code).toBe(INSUFFICIENT_PRIVILEGE);
        expect((await as("calc_readonly", settings, `select count(*) from partners.kyc`)).code).toBe(INSUFFICIENT_PRIVILEGE);
        expect((await as("calc_readonly", settings, `select count(*) from platform.audit_log`)).code).toBe(INSUFFICIENT_PRIVILEGE);
        const seen = await as("calc_readonly", settings, partners);
        expect(seen.rows.map((r) => r.partner_id), `partners.partners with ${JSON.stringify(settings)}`).toEqual([PARTNER_A, PARTNER_B]);
      }
    });
  });
});

describe("secret columns (doc 05 §0, §11.2)", () => {
  it("every *_hash / *_encrypted column has no calc_readonly grant; *_encrypted is bytea", async () => {
    const { rows } = await db.query<{ table_name: string; column_name: string; type_name: string; readonly: boolean }>(
      `select format('%I.%I', n.nspname, c.relname) as table_name, a.attname as column_name, format_type(a.atttypid, a.atttypmod) as type_name,
              has_column_privilege('calc_readonly', c.oid, a.attnum, 'SELECT') as readonly
         from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm') and a.attnum > 0 and not a.attisdropped
          and a.attname ~ '(_hash|_encrypted)$'
        order by 1, 2`,
      [[...OWNED_SCHEMAS, "reporting"]],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.readonly).map((r) => `${r.table_name}.${r.column_name}`)).toEqual([]);
    expect(rows.filter((r) => r.column_name.endsWith("_encrypted") && r.type_name !== "bytea").map((r) => `${r.table_name}.${r.column_name}`)).toEqual([]);
  });
});

describe("owner-scoped uniques (doc 05 §11.4)", () => {
  /** Columns that name the owner of a row. */
  const OWNER_COLUMN = /\b(partner_id|owner_user_id|user_id)\b/;
  /**
   * Unique keys §11.4 lists on tables an owner writes: global by necessity (login keys, random
   * credentials) or owner-scoped through another owner column (documents: owner = policy, quote or
   * batch). Key columns sorted, as `table: columns`.
   */
  const LISTED = new Set([
    "iam.users: mobile_number",
    "iam.users: lower(email_address)",
    "iam.users: webauthn_handle",
    "iam.passkeys: credential_id",
    "iam.external_identities: issuer, provider, provider_subject",
    "iam.sessions: token_hash",
    "iam.refresh_tokens: token_hash",
    "iam.refresh_tokens: parent_refresh_token_id",
    "iam.refresh_tokens: token_family_id",
    "quotes.share_links: token_hash",
    "partners.partners: partner_code",
    "commission.items: entry_id",
    "commission.entries: reversed_entry_id",
    "platform.documents: document_type, policy_id, version_number",
    "platform.documents: document_type, quote_id, version_number",
    "platform.documents: batch_id, document_type, version_number",
  ]);

  it("no unique or exclusion key on a table with an owner write policy omits the owner column unless §11.4 lists it", async () => {
    const { rows } = await db.query<{ table_name: string; index_name: string; key_columns: string[] }>(
      `with owner_written as (
         select distinct p.polrelid from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = any($1) and p.polcmd in ('a', 'w', 'd', '*')
            and concat_ws(' ', pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid)) ~ 'actor_(user|partner)_id\\(')
       select format('%I.%I', n.nspname, c.relname) as table_name, i.relname as index_name,
              array(select pg_get_indexdef(x.indexrelid, k, true) from generate_series(1, x.indnkeyatts) k order by 1) as key_columns
         from pg_index x join pg_class i on i.oid = x.indexrelid join pg_class c on c.oid = x.indrelid
         join pg_namespace n on n.oid = c.relnamespace
        where x.indrelid in (select polrelid from owner_written) and (x.indisunique or x.indisexclusion) and not x.indisprimary
        order by 1, 2`,
      [CONTEXT_SCHEMAS],
    );
    expect(rows.length).toBeGreaterThan(0);
    const unlisted = rows
      .filter((r) => !r.key_columns.some((col) => OWNER_COLUMN.test(col)))
      .map((r) => `${r.table_name}: ${r.key_columns.join(", ")}`)
      .filter((key) => !LISTED.has(key));
    expect(unlisted).toEqual([]);
  });
});
