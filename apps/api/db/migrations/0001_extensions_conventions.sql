-- 0001_extensions_conventions.sql
-- @privileged   (runner directive: do not SET ROLE calc_migrator at the start of this file)
-- Extensions, roles, the eight context schemas, shared helper functions (schema platform).
--
-- Runner contract: the runner wraps every file in ONE transaction and records it in
-- platform.schema_migrations; files contain no BEGIN/COMMIT. Forward-only: no down files.
-- This first file needs a privileged connection (extension + CREATE ROLE + schema
-- ownership transfer). Later files run under SET LOCAL ROLE calc_migrator (set by the
-- runner), with app.actor_kind = 'system' so FORCE ROW LEVEL SECURITY lets data
-- migrations through.
--
-- Defaults taken where the design is ambiguous (see also the other headers):
--  * Ids: PG16 has no uuidv7(); platform.uuid_v7() below is the SQL fallback. Server-minted
--    ids are generated in the app, the column DEFAULT is a convenience for seeds and tests.
--    Session / challenge / refresh ids default to gen_random_uuid() (v4): they are
--    security-adjacent and must not leak creation time (RFC 9562, web survey).
--  * Constraint and index names: pk_ fk_ uq_ ck_ ix_ ex_ prefixes, then table, then column/rule.
--    Triggers are named trigger_<table>_<rule>, constraint triggers constraint_trigger_<table>_<rule>,
--    row level security policies policy_<table>_<who>; no name uses an abbreviation.
--  * Secret columns end in _hash or _encrypted and nothing else does (pan_encrypted, pan_hash,
--    bank_account_encrypted, ...).
--  * Column names: snake_case full words. Ids are <thing>_id, timestamps <event>_at (timestamptz),
--    calendar dates <event>_on (date), booleans is_* / has_*, money *_amount (numeric(12,2), INR),
--    percentages *_percent (numeric(7,3), 0 to 100), counts *_count, status columns are named status.
--    Abbreviations are kept only for statutory or standard terms (GST, TDS, PAN, GSTIN, KYC, IFSC, UTR,
--    OTP, TOTP, PIN, IP, CSRF, SHA-256) and each is explained in the column comment.
--  * Self-describing schema: every schema, table, column, function, sequence, trigger, constraint,
--    index and policy has a COMMENT, written in the migration that creates it (the helper
--    platform.comment_unlabelled_objects() fills the generated text for constraints, indexes, triggers
--    and policies that have no hand-written comment). npm run db:check-comments enforces it.

create extension if not exists btree_gist with schema public;

-- ---------------------------------------------------------------- roles
-- Cluster-level, created idempotently. No passwords here: the runner sets them from
-- CALC_MIGRATOR_PASSWORD / CALC_APP_PASSWORD / CALC_READONLY_PASSWORD (ALTER ROLE ... LOGIN).
-- Without the env var a role stays NOLOGIN (fail closed).
do $$
declare role_name text;
begin
  foreach role_name in array array['calc_migrator', 'calc_app', 'calc_readonly', 'calc_definer'] loop
    if not exists (select 1 from pg_roles where rolname = role_name) then
      execute format('create role %I nologin nosuperuser nocreatedb nocreaterole noinherit nobypassrls', role_name);
    end if;
    -- re-assert the safety attributes on every run (never touches LOGIN/PASSWORD)
    execute format('alter role %I nosuperuser nocreatedb nocreaterole nobypassrls', role_name);
  end loop;
end $$;

do $$
declare database_name text := current_database();
begin
  execute format('revoke all on database %I from public', database_name);
  execute format('grant connect on database %I to calc_migrator, calc_app, calc_readonly', database_name);
end $$;

-- calc_migrator must be able to hand ownership of the SECURITY DEFINER functions to calc_definer
grant calc_definer to calc_migrator;

-- One Postgres schema per bounded context (specs/05 section 1). Only calc_migrator creates
-- objects: it owns every schema, nobody else holds CREATE on any of them (or on public).
-- calc_app / calc_readonly get USAGE per schema in 0010. All SQL in the repo is schema-qualified;
-- no role relies on search_path.
do $$
declare schema_name text;
begin
  foreach schema_name in array array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform'] loop
    execute format('create schema if not exists %I', schema_name);
    execute format('alter schema %I owner to calc_migrator', schema_name);
    execute format('revoke all on schema %I from public', schema_name);
    -- objects created by calc_migrator get no implicit grants: every privilege is explicit (0010)
    execute format('alter default privileges for role calc_migrator in schema %I revoke all on tables from public, calc_app, calc_readonly', schema_name);
    execute format('alter default privileges for role calc_migrator in schema %I revoke all on sequences from public, calc_app, calc_readonly', schema_name);
    execute format('alter default privileges for role calc_migrator in schema %I revoke all on functions from public, calc_app, calc_readonly', schema_name);
  end loop;
end $$;
-- PUBLIC gets EXECUTE on new functions by default; withdraw that for everything calc_migrator creates.
alter default privileges for role calc_migrator revoke execute on functions from public;
-- nobody but the owner creates objects in public (btree_gist lives there)
revoke create on schema public from public, calc_app, calc_readonly, calc_definer;

-- The runner creates schema platform and platform.schema_migrations before this file runs (as the
-- connecting user); ownership moves to calc_migrator here.
alter table platform.schema_migrations owner to calc_migrator;

-- everything below is owned by calc_migrator
set local role calc_migrator;

-- ---------------------------------------------------------------- functions
-- UUID v7 (RFC 9562): 48-bit unix-ms timestamp + version/variant bits + random.
-- Fallback only; PG18 has a native uuidv7().
create function platform.uuid_v7() returns uuid
language sql volatile parallel safe as $$
  select encode(
    set_bit(
      set_bit(
        overlay(uuid_send(gen_random_uuid())
                placing substring(int8send(floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from 3)
                from 1 for 6),
        52, 1),
      53, 1),
    'hex')::uuid
$$;

-- Financial year, April to March, e.g. 2025-04-01 -> '2025-26'.
create function platform.financial_year(on_date date) returns text
language sql immutable strict parallel safe as $$
  select start_year::text || '-' || lpad(((start_year + 1) % 100)::text, 2, '0')
  from (select extract(year from on_date)::int - (extract(month from on_date) < 4)::int as start_year) s
$$;

create function platform.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Append-only: no UPDATE, no DELETE.
create function platform.forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception '% on %.% is not allowed: rows are immutable', tg_op, tg_table_schema, tg_table_name
    using errcode = 'restrict_violation';
end $$;

create function platform.forbid_delete() returns trigger
language plpgsql as $$
begin
  raise exception 'DELETE on %.% is not allowed', tg_table_schema, tg_table_name
    using errcode = 'restrict_violation';
end $$;

create function platform.forbid_truncate() returns trigger
language plpgsql as $$
begin
  raise exception 'TRUNCATE on %.% is not allowed', tg_table_schema, tg_table_name
    using errcode = 'restrict_violation';
end $$;

-- UPDATE may change only the columns named in TG_ARGV; everything else is frozen.
create function platform.restrict_update() returns trigger
language plpgsql as $$
declare
  new_row constant jsonb := to_jsonb(new);
  old_row constant jsonb := to_jsonb(old);
begin
  if (new_row - tg_argv) is distinct from (old_row - tg_argv) then
    raise exception 'UPDATE on %.% may only change: %', tg_table_schema, tg_table_name, array_to_string(tg_argv, ', ')
      using errcode = 'restrict_violation';
  end if;
  return new;
end $$;

-- UPDATE may NOT change the columns named in TG_ARGV; everything else is free. A named column
-- that does not exist in the row is a trigger definition error and raises, instead of comparing
-- NULL with NULL and silently freezing nothing.
create function platform.freeze_columns() returns trigger
language plpgsql as $$
declare
  new_row constant jsonb := to_jsonb(new);
  old_row constant jsonb := to_jsonb(old);
  column_name text;
begin
  foreach column_name in array tg_argv loop
    if not (new_row ? column_name) then
      raise exception 'freeze_columns on %.%: column % does not exist', tg_table_schema, tg_table_name, column_name
        using errcode = 'undefined_column';
    end if;
    if new_row -> column_name is distinct from old_row -> column_name then
      raise exception 'column %.%.% is immutable', tg_table_schema, tg_table_name, column_name
        using errcode = 'restrict_violation';
    end if;
  end loop;
  return new;
end $$;

-- Versioned rows: the only legal UPDATEs are (1) closing an open valid_during (set the
-- upper bound, same lower bound) and (2) one-time approval (approved_by_user_id + approved_at
-- from NULL). Rows with neither column simply never use (2).
create function platform.allow_close_only() returns trigger
language plpgsql as $$
declare
  ignored_columns constant text[] := array['valid_during', 'approved_by_user_id', 'approved_at', 'scope_rank', 'specificity_count'];
  new_row constant jsonb := to_jsonb(new);
  old_row constant jsonb := to_jsonb(old);
begin
  if (new_row - ignored_columns) is distinct from (old_row - ignored_columns) then
    raise exception 'versioned row %.%: only closing valid_during or approving is allowed', tg_table_schema, tg_table_name
      using errcode = 'restrict_violation';
  end if;
  if new.valid_during is distinct from old.valid_during then
    if not (upper_inf(old.valid_during)
            and not isempty(new.valid_during)
            and lower(new.valid_during) = lower(old.valid_during)
            and not upper_inf(new.valid_during)) then
      raise exception 'versioned row %.%: valid_during may only be closed (open upper bound -> finite)', tg_table_schema, tg_table_name
        using errcode = 'restrict_violation';
    end if;
  end if;
  if (new_row -> 'approved_at') is distinct from (old_row -> 'approved_at')
     or (new_row -> 'approved_by_user_id') is distinct from (old_row -> 'approved_by_user_id') then
    if (old_row ->> 'approved_at') is not null then
      raise exception 'versioned row %.%: approval cannot change once set', tg_table_schema, tg_table_name
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------- jsonb shape helpers
-- Immutable predicates for CHECK constraints on jsonb columns. They test shape only (keys and
-- value types), never business meaning. Money inside jsonb is a JSON string, never a JSON number.

-- True when the value is a JSON string holding a plain decimal ("100", "-12.50"); with a scale,
-- exactly that many decimals ("1260.00" for scale 2). False for numbers, null and every other type.
create function platform.jsonb_is_decimal_string(value jsonb, scale integer default null) returns boolean
language sql immutable parallel safe as $$
  select coalesce(jsonb_typeof(value) = 'string'
    and (value #>> '{}') ~ case when scale is null then '^-?[0-9]+(\.[0-9]+)?$' else '^-?[0-9]+\.[0-9]{' || scale || '}$' end, false)
$$;

-- True when the document is a JSON object that has every one of the required keys.
create function platform.jsonb_has_keys(doc jsonb, required_keys text[]) returns boolean
language sql immutable parallel safe as $$
  select coalesce(jsonb_typeof(doc) = 'object' and doc ?& required_keys, false)
$$;

-- True when the document is an object and every listed value that is present (key paths with
-- dots for nesting, for example 'zero_dep.amount') is a decimal string; absent keys and JSON
-- null pass.
create function platform.jsonb_paths_are_decimal_strings(doc jsonb, key_paths text[], scale integer default null) returns boolean
language sql immutable parallel safe as $$
  select coalesce(jsonb_typeof(doc) = 'object' and not exists (
    select 1 from unnest(key_paths) as key_path
     where jsonb_typeof(doc #> string_to_array(key_path, '.')) not in ('null')
       and not platform.jsonb_is_decimal_string(doc #> string_to_array(key_path, '.'), scale)), false)
$$;

-- True when no value stored under a key ending in _amount, at any depth, is anything other than
-- a decimal string (or JSON null).
create function platform.jsonb_amount_keys_are_decimal_strings(doc jsonb) returns boolean
language sql immutable parallel safe as $$
  with recursive walk(key_name, node) as (
    select null::text, doc
    union all
    select child.key_name, child.node
      from walk
      cross join lateral (
        select e.key as key_name, e.value as node
          from jsonb_each(case when jsonb_typeof(walk.node) = 'object' then walk.node else '{}'::jsonb end) e
        union all
        select null, a.value
          from jsonb_array_elements(case when jsonb_typeof(walk.node) = 'array' then walk.node else '[]'::jsonb end) a) child)
  select not exists (
    select 1 from walk
     where key_name ~ '_amount$' and jsonb_typeof(node) <> 'null' and not platform.jsonb_is_decimal_string(node))
$$;

-- True when the value is a non-empty JSON array whose elements are all objects with every required
-- key, and each listed key that is present holds a decimal string with the given scale.
create function platform.jsonb_array_of_objects_ok(doc jsonb, required_keys text[], decimal_keys text[], scale integer default null) returns boolean
language sql immutable parallel safe as $$
  select coalesce(jsonb_typeof(doc) = 'array' and jsonb_array_length(doc) > 0 and not exists (
    select 1 from jsonb_array_elements(doc) element
     where not platform.jsonb_has_keys(element, required_keys)
        or not platform.jsonb_paths_are_decimal_strings(element, decimal_keys, scale)), false)
$$;

-- True when the document is an object in which every value is an object whose keys all come from
-- the allowed list (an empty object passes).
create function platform.jsonb_values_are_objects_with_keys(doc jsonb, allowed_keys text[]) returns boolean
language sql immutable parallel safe as $$
  select coalesce(jsonb_typeof(doc) = 'object' and not exists (
    select 1 from jsonb_each(doc) e
     where jsonb_typeof(e.value) <> 'object' or exists (select 1 from jsonb_object_keys(e.value) k where k <> all (allowed_keys))), false)
$$;

-- True when the document is an object and each listed key that is present holds a JSON string.
create function platform.jsonb_keys_are_strings(doc jsonb, string_keys text[]) returns boolean
language sql immutable parallel safe as $$
  select coalesce(jsonb_typeof(doc) = 'object' and not exists (
    select 1 from unnest(string_keys) as key_name
     where doc ? key_name and jsonb_typeof(doc -> key_name) <> 'string'), false)
$$;

-- ---------------------------------------------------------------- comment helper
-- Fills a generated COMMENT on every constraint, index, trigger and row level security policy
-- in the eight context schemas that has none yet. Hand-written comments are never replaced.
-- Each migration states its business-rule comments first, then calls this function last, so
-- every object is described by the migration that creates it. Text is derived from the catalog
-- definition, so it states exactly what the object does.
create function platform.comment_unlabelled_objects() returns void
language plpgsql as $$
declare
  context_schemas constant text[] := array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform'];
  item record;
  description text;
begin
  for item in
    select c.conname, c.contype, format('%I.%I', n.nspname, t.relname) as table_name, pg_get_constraintdef(c.oid) as definition
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = any (context_schemas) and c.contype in ('p', 'f', 'u', 'c', 'x')
       and obj_description(c.oid, 'pg_constraint') is null
  loop
    description := case item.contype
      when 'p' then 'Primary key of the table: ' || item.definition
      when 'f' then 'Foreign key: ' || item.definition
      when 'u' then 'Uniqueness rule: ' || item.definition
      when 'x' then 'Exclusion rule: ' || item.definition
      else 'Row check: ' || item.definition end;
    execute format('comment on constraint %I on %s is %L', item.conname, item.table_name, description);
  end loop;

  for item in
    select i.relname as index_name, format('%I.%I', n.nspname, i.relname) as qualified_name, pg_get_indexdef(i.oid) as definition,
           (select k.conname from pg_constraint k where k.conindid = i.oid limit 1) as constraint_name
      from pg_class i
      join pg_namespace n on n.oid = i.relnamespace
     where i.relkind = 'i' and n.nspname = any (context_schemas) and obj_description(i.oid, 'pg_class') is null
  loop
    description := case when item.constraint_name is not null
      then 'Index that enforces constraint ' || item.constraint_name
      else 'Index for lookups and joins (also the covering index of any foreign key on the same columns): ' || item.definition end;
    execute format('comment on index %s is %L', item.qualified_name, description);
  end loop;

  for item in
    select g.tgname, format('%I.%I', n.nspname, t.relname) as table_name, f.proname as function_name,
           pg_get_triggerdef(g.oid) as definition
      from pg_trigger g
      join pg_class t on t.oid = g.tgrelid
      join pg_namespace n on n.oid = t.relnamespace
      join pg_proc f on f.oid = g.tgfoid
     where not g.tgisinternal and n.nspname = any (context_schemas) and obj_description(g.oid, 'pg_trigger') is null
  loop
    description := case item.function_name
      when 'set_updated_at' then 'Sets updated_at to the current time on every UPDATE of the row.'
      when 'forbid_delete' then 'Rejects every DELETE on the table: rows are never removed.'
      when 'forbid_truncate' then 'Rejects TRUNCATE on the table.'
      when 'forbid_mutation' then 'Rejects every UPDATE and DELETE on the table: rows are append-only.'
      when 'restrict_update' then 'Rejects an UPDATE that changes any column other than: '
        || replace(substring(item.definition from '\((.*)\)$'), '''', '')
      when 'freeze_columns' then 'Rejects an UPDATE that changes any of these columns: '
        || replace(substring(item.definition from '\((.*)\)$'), '''', '')
      when 'allow_close_only' then 'Versioned row: the only legal UPDATEs close an open valid_during or record the one-time approval.'
      else 'Runs function ' || item.function_name || ': ' || item.definition end;
    execute format('comment on trigger %I on %s is %L', item.tgname, item.table_name, description);
  end loop;

  for item in
    select p.polname, p.polcmd, format('%I.%I', n.nspname, t.relname) as table_name,
           case when p.polroles = array[0::oid] then 'PUBLIC'
                else (select string_agg(r.rolname, ', ' order by r.rolname) from pg_roles r where r.oid = any (p.polroles)) end as role_names,
           pg_get_expr(p.polqual, p.polrelid) as using_expression,
           pg_get_expr(p.polwithcheck, p.polrelid) as check_expression
      from pg_policy p
      join pg_class t on t.oid = p.polrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = any (context_schemas) and obj_description(p.oid, 'pg_policy') is null
  loop
    description := format('Row level security, command %s, for role(s) %s.',
      case item.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end,
      item.role_names)
      || coalesce(' Existing rows pass when: ' || item.using_expression || '.', '')
      || coalesce(' New or changed rows must satisfy: ' || item.check_expression || '.', '');
    execute format('comment on policy %I on %s is %L', item.polname, item.table_name, description);
  end loop;
end $$;

-- ---------------------------------------------------------------- comments
comment on schema iam is 'Identity and access management (IAM): users, roles, sessions, passkeys, one-time challenges, refresh tokens, consents and the per-role authentication policy. Passwordless only: no password is stored anywhere. Written by the authentication module (calc_app, actor kind authentication) and by staff.';
comment on schema catalog is 'Reference lists shared by every context: the vehicle class lookup and the insurer master. Seeded by migration 0003 and the seed runner; edited by staff.';
comment on schema tariff is 'Rate cards: effective-dated, immutable (once published) tariff content with its checksum: bands, own damage rates, third party amounts, parameters and tax rules. Written by the seed runner or tariff admins while a card is a draft.';
comment on schema quotes is 'Server-verified premium quotes: one immutable row per accepted calculation plus a PII side table. Written by the quote endpoint only.';
comment on schema partners is 'Partners (sales persons, dealers, advisors) with their KYC data and effective-dated tax profile. KYC and tax data are written by staff only.';
comment on schema policies is 'Booked insurance policies, their policyholders and the motor detail row. Written by partners (own rows) and staff.';
comment on schema commission is 'Commission rules, the append-only commission ledger (entries), payout batches with their items, and the effective-dated TDS and commission GST rates. Written by the engine, finance and operations.';
comment on schema platform is 'Shared services: audit log, key-value settings, gapless number sequences, uploaded document metadata, the migration ledger and the helper functions (id generation, financial year, trigger functions, session setting readers).';

comment on table platform.schema_migrations is 'Migration ledger: one row per applied migration file with its SHA-256 checksum. Written only by the migration runner (npm run db:migrate); append-only in practice, a changed applied file is refused.';
comment on column platform.schema_migrations.migration_name is 'File name of the applied migration, for example 0001_extensions_conventions.sql. Primary key; written by the migration runner.';
comment on column platform.schema_migrations.file_checksum is 'Lowercase hex SHA-256 of the migration file content at the time it was applied. The runner refuses to start if an applied file has since changed.';
comment on column platform.schema_migrations.applied_at is 'UTC instant at which the runner recorded the migration as applied. Set by the database default.';

comment on function platform.uuid_v7() is 'Returns a UUID version 7 (RFC 9562: 48-bit Unix millisecond timestamp plus random bits), so ids sort by creation time. SQL fallback because PostgreSQL 16 has no native uuidv7().';
comment on function platform.financial_year(date) is 'Returns the Indian financial year (April to March) of a date as text, for example 2025-04-01 gives 2025-26 and 2026-03-31 gives 2025-26.';
comment on function platform.set_updated_at() is 'Trigger function: sets NEW.updated_at to now() on UPDATE.';
comment on function platform.forbid_mutation() is 'Trigger function: raises restrict_violation on any UPDATE or DELETE; makes a table append-only.';
comment on function platform.forbid_delete() is 'Trigger function: raises restrict_violation on any DELETE; rows are retired by status or anonymisation, never removed.';
comment on function platform.forbid_truncate() is 'Trigger function: raises restrict_violation on TRUNCATE.';
comment on function platform.restrict_update() is 'Trigger function: an UPDATE may change only the columns named in the trigger arguments; every other column is frozen.';
comment on function platform.freeze_columns() is 'Trigger function: an UPDATE may not change the columns named in the trigger arguments; all other columns stay editable. A named column that does not exist in the row raises undefined_column instead of freezing nothing.';
comment on function platform.allow_close_only() is 'Trigger function for versioned rows: the only legal UPDATEs are closing an open valid_during (finite upper bound, same lower bound) and setting approved_by_user_id and approved_at once; the generated rank columns are ignored.';
comment on function platform.jsonb_is_decimal_string(jsonb, integer) is 'Shape predicate for CHECK constraints: true when the value is a JSON string holding a plain decimal, with exactly the given number of decimals when a scale is passed. Money in jsonb is always such a string, never a JSON number.';
comment on function platform.jsonb_has_keys(jsonb, text[]) is 'Shape predicate for CHECK constraints: true when the document is a JSON object that has every required key.';
comment on function platform.jsonb_paths_are_decimal_strings(jsonb, text[], integer) is 'Shape predicate for CHECK constraints: true when the document is an object and every listed key path (dots for nesting) that is present holds a decimal string, with the given scale when passed; absent keys and JSON null pass.';
comment on function platform.jsonb_amount_keys_are_decimal_strings(jsonb) is 'Shape predicate for CHECK constraints: true when every value under a key ending in _amount, at any depth, is a decimal string or JSON null.';
comment on function platform.jsonb_array_of_objects_ok(jsonb, text[], text[], integer) is 'Shape predicate for CHECK constraints: true when the value is a non-empty array of objects that all carry the required keys and whose listed decimal keys, when present, are decimal strings of the given scale.';
comment on function platform.jsonb_values_are_objects_with_keys(jsonb, text[]) is 'Shape predicate for CHECK constraints: true when the document is an object whose every value is an object using only keys from the allowed list; an empty object passes.';
comment on function platform.jsonb_keys_are_strings(jsonb, text[]) is 'Shape predicate for CHECK constraints: true when the document is an object and each listed key that is present holds a JSON string; other keys are not examined.';
comment on function platform.comment_unlabelled_objects() is 'Migration helper: writes a catalog-derived COMMENT on every constraint, index, trigger and row level security policy in the eight context schemas that has no comment yet.';

select platform.comment_unlabelled_objects();
