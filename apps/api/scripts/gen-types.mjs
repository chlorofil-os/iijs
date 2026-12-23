// Generates src/db/types.ts from the live schema (the eight context schemas and workspace; table keys are schema-qualified,
// e.g. "iam.users"), with timestamptz/timestamp/date/interval typed as
// string to match the pg parsers in src/db/pg-types.ts (numeric and int8 are already strings).
import { spawnSync } from 'node:child_process';

const url = process.env.TYPES_DATABASE_URL ?? process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('db:types: set DATABASE_URL');
  process.exit(2);
}
const out = 'src/db/types.ts';
const r = spawnSync(
  'npx',
  ['kysely-codegen', '--dialect', 'postgres', '--url', url, '--default-schema', 'public',
   '--type-mapping', JSON.stringify({ timestamptz: 'string', timestamp: 'string', date: 'string', interval: 'string' }),
   '--exclude-pattern', '{platform.schema_migrations,pgboss.*}', '--out-file', out],
  { stdio: 'inherit' },
);
if (r.status !== 0) process.exit(r.status ?? 1);
