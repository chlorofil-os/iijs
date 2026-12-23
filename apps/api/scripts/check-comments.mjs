// Fails when a schema, table, column, function, sequence, constraint, index, trigger or policy of the eight context
// schemas or of the workspace and reporting schemas has no COMMENT, or one shorter than 10 characters (specs/16 AP-03 behaviour 3).
//   npm run db:check-comments -w apps/api
// Env: same as db:migrate. Prints per kind how many objects carry a comment. Exit codes: 0 clean, 1 problems, 2 no database URL.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const SCHEMAS = ['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform', 'workspace', 'reporting'];
const MIN_LENGTH = 10;

const SQL = {
  schema: `select n.nspname as object, d.description from pg_namespace n
             left join pg_description d on d.objoid = n.oid and d.classoid = 'pg_namespace'::regclass and d.objsubid = 0
            where n.nspname = any($1)`,
  table: `select format('%I.%I', n.nspname, c.relname) as object, d.description from pg_class c
            join pg_namespace n on n.oid = c.relnamespace
            left join pg_description d on d.objoid = c.oid and d.classoid = 'pg_class'::regclass and d.objsubid = 0
           where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'f')`,
  column: `select format('%I.%I.%I', n.nspname, c.relname, a.attname) as object, d.description from pg_attribute a
             join pg_class c on c.oid = a.attrelid
             join pg_namespace n on n.oid = c.relnamespace
             left join pg_description d on d.objoid = c.oid and d.classoid = 'pg_class'::regclass and d.objsubid = a.attnum
            where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'f') and a.attnum > 0 and not a.attisdropped`,
  function: `select format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) as object, d.description from pg_proc p
               join pg_namespace n on n.oid = p.pronamespace
               left join pg_description d on d.objoid = p.oid and d.classoid = 'pg_proc'::regclass
              where n.nspname = any($1)`,
  sequence: `select format('%I.%I', n.nspname, c.relname) as object, d.description from pg_class c
               join pg_namespace n on n.oid = c.relnamespace
               left join pg_description d on d.objoid = c.oid and d.classoid = 'pg_class'::regclass and d.objsubid = 0
              where n.nspname = any($1) and c.relkind = 'S'`,
  constraint: `select format('%I.%I.%I', n.nspname, t.relname, k.conname) as object, d.description from pg_constraint k
                 join pg_class t on t.oid = k.conrelid
                 join pg_namespace n on n.oid = t.relnamespace
                 left join pg_description d on d.objoid = k.oid and d.classoid = 'pg_constraint'::regclass
                where n.nspname = any($1) and k.contype in ('p', 'f', 'u', 'c', 'x')`,
  index: `select format('%I.%I', n.nspname, i.relname) as object, d.description from pg_class i
            join pg_namespace n on n.oid = i.relnamespace
            left join pg_description d on d.objoid = i.oid and d.classoid = 'pg_class'::regclass and d.objsubid = 0
           where n.nspname = any($1) and i.relkind = 'i'`,
  trigger: `select format('%I.%I.%I', n.nspname, t.relname, g.tgname) as object, d.description from pg_trigger g
              join pg_class t on t.oid = g.tgrelid
              join pg_namespace n on n.oid = t.relnamespace
              left join pg_description d on d.objoid = g.oid and d.classoid = 'pg_trigger'::regclass
             where n.nspname = any($1) and not g.tgisinternal`,
  policy: `select format('%I.%I.%I', n.nspname, t.relname, p.polname) as object, d.description from pg_policy p
             join pg_class t on t.oid = p.polrelid
             join pg_namespace n on n.oid = t.relnamespace
             left join pg_description d on d.objoid = p.oid and d.classoid = 'pg_policy'::regclass
            where n.nspname = any($1)`,
};

// Every kind is required. Constraints are the named kinds the migrations write (primary key, foreign key, unique,
// check, exclusion): constraint triggers are covered as triggers, and the NOT NULL rows that PostgreSQL 18 keeps in
// pg_constraint are left out, because a NOT NULL is described by its column comment (confirm).
const REQUIRED = new Set(Object.keys(SQL));

export async function runCommentCheck(client) {
  const problems = [];
  const counts = {};
  for (const [kind, sql] of Object.entries(SQL)) {
    const { rows } = await client.query(sql, [SCHEMAS]);
    const missing = rows.filter((r) => !r.description || r.description.trim().length < MIN_LENGTH);
    counts[kind] = { total: rows.length, commented: rows.length - missing.length };
    if (REQUIRED.has(kind)) for (const m of missing) problems.push(`${kind} ${m.object}: ${m.description ? `comment too short (${m.description.trim().length} < ${MIN_LENGTH})` : 'no comment'}`);
  }
  return { problems, counts };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const url = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) { console.error('db:check-comments: set MIGRATE_DATABASE_URL or DATABASE_URL'); process.exit(2); }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { problems, counts } = await runCommentCheck(client);
    for (const [kind, c] of Object.entries(counts)) console.log(`${kind.padEnd(11)} ${c.commented}/${c.total} commented${REQUIRED.has(kind) ? ' (required)' : ''}`);
    console.log(`problems: ${problems.length}`);
    problems.forEach((p) => console.log(`  ${p}`));
    process.exitCode = problems.length ? 1 : 0;
  } finally { await client.end(); }
}
