// Minimal forward-only SQL migration runner.
//   npm run db:migrate -w apps/api
// Env: MIGRATE_DATABASE_URL (preferred) or DATABASE_URL; MIGRATIONS_DIR (default ../db/migrations);
//      CALC_MIGRATOR_PASSWORD / CALC_APP_PASSWORD / CALC_READONLY_PASSWORD (optional, see README).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(process.env.MIGRATIONS_DIR ?? path.join(here, '..', 'db', 'migrations'));
const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('db:migrate: set MIGRATE_DATABASE_URL or DATABASE_URL');
  process.exit(2);
}

const LOCK_KEY = 727_001_001; // arbitrary constant: one migrator at a time
const ROLE_PASSWORDS = [
  ['calc_migrator', 'CALC_MIGRATOR_PASSWORD'],
  ['calc_app', 'CALC_APP_PASSWORD'],
  ['calc_readonly', 'CALC_READONLY_PASSWORD'],
];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const client = new pg.Client({ connectionString: url });

async function main() {
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  if (files.length === 0) throw new Error(`no migration files in ${dir}`);

  await client.connect();
  await client.query('select pg_advisory_lock($1)', [LOCK_KEY]);
  // bootstrap: schema platform and its migration ledger exist before 0001 runs (0001 hands both to calc_migrator)
  await client.query('create schema if not exists platform');
  await client.query(`create table if not exists platform.schema_migrations (
    migration_name text not null, file_checksum text not null, applied_at timestamptz not null default now(),
    constraint pk_schema_migrations primary key (migration_name))`);

  const applied = new Map(
    (await client.query('select migration_name, file_checksum from platform.schema_migrations order by migration_name')).rows.map((r) => [r.migration_name, r.file_checksum]),
  );
  const loaded = [];
  for (const name of files) {
    const body = await readFile(path.join(dir, name));
    loaded.push({ name, sql: body.toString('utf8'), checksum: sha256(body) });
  }

  // refuse before touching anything: edited, missing or out-of-order files
  for (const [name, checksum] of applied) {
    const f = loaded.find((l) => l.name === name);
    if (!f) throw new Error(`applied migration ${name} is missing from ${dir}`);
    if (f.checksum !== checksum) {
      throw new Error(`REFUSING: applied migration ${name} was modified (checksum ${checksum.slice(0, 12)} -> ${f.checksum.slice(0, 12)}). Migrations are forward-only: add a new file.`);
    }
  }
  const lastApplied = [...applied.keys()].sort().pop();
  const pending = loaded.filter((l) => !applied.has(l.name));
  for (const p of pending) {
    if (lastApplied && p.name < lastApplied) throw new Error(`REFUSING: ${p.name} sorts before already-applied ${lastApplied}`);
  }

  for (const m of pending) {
    process.stdout.write(`apply ${m.name} ... `);
    try {
      await client.query('begin');
      // data migrations act as the system actor so FORCE ROW LEVEL SECURITY lets them through
      await client.query("select set_config('app.actor_kind', 'system', true)");
      // migrations schema-qualify everything: no context schema is on the search path
      await client.query('set local search_path = pg_catalog, public');
      const r = await client.query(
        "select exists (select 1 from pg_roles where rolname = 'calc_migrator') and current_user <> 'calc_migrator' as sw",
      );
      if (r.rows[0].sw && !/^-- @privileged/m.test(m.sql)) await client.query('set local role calc_migrator');
      await client.query(m.sql);
      await client.query('reset role');
      await client.query('insert into platform.schema_migrations (migration_name, file_checksum) values ($1, $2)', [m.name, m.checksum]);
      await client.query('commit');
      console.log('ok');
    } catch (e) {
      await client.query('rollback').catch(() => {});
      console.log('FAILED');
      throw e;
    }
  }
  if (pending.length === 0) console.log(`up to date (${applied.size} migrations applied)`);

  // AP-08 jobs: pg-boss keeps its own `pgboss` schema. calc_app has no DDL, so this privileged step
  // installs or upgrades it (pg-boss's own construction/migration plans) and grants calc_app DML on it.
  // (confirm: OPS-11 may move this into the release `migrate` one-shot.)
  {
    const { getConstructionPlans, getMigrationPlans } = await import('pg-boss');
    const installed = await client.query(
      "select exists (select 1 from information_schema.tables where table_schema = 'pgboss' and table_name = 'version') as ok",
    );
    if (!installed.rows[0].ok) {
      await client.query(getConstructionPlans('pgboss'));
      console.log('pgboss: schema installed');
    } else {
      try {
        await client.query(getMigrationPlans('pgboss'));
        console.log('pgboss: schema migrated');
      } catch (e) {
        // pg-boss's plans assert the stored version; at the current version that assertion fails
        // and leaves the plan's transaction aborted, so end it before the grants.
        await client.query('rollback').catch(() => {});
        console.log(`pgboss: schema up to date (${e.message})`);
      }
    }
    await client.query('grant usage on schema pgboss to calc_app');
    await client.query('grant select, insert, update, delete on all tables in schema pgboss to calc_app');
    await client.query('grant usage, select on all sequences in schema pgboss to calc_app');
    await client.query('grant execute on all functions in schema pgboss to calc_app');
  }

  // role passwords come from the environment only; unset => role stays NOLOGIN
  for (const [role, envName] of ROLE_PASSWORDS) {
    const pw = process.env[envName];
    if (pw === undefined || pw === '') {
      console.log(`note: ${envName} not set; ${role} keeps its current login state`);
      continue;
    }
    await client.query(`alter role ${client.escapeIdentifier(role)} with login password ${client.escapeLiteral(pw)}`);
    console.log(`role ${role}: login enabled, password set from ${envName}`);
  }
}

main()
  .catch((e) => {
    console.error(`db:migrate: ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
