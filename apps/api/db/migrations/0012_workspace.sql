-- 0012_workspace.sql
-- @privileged   (runner directive: do not SET ROLE calc_migrator at the start of this file)
-- Workspace store, first slice of WS-01 (specs/19 "## WS-01"): schema workspace and the table
-- workspace.workspaces, enough for the ChloroFilOS contract to list workspaces (L1) and to read and
-- write the opaque workspace document (L0). The cards and tombstones tables of WS-01 come with the
-- full unit, in a later file. Domain rows are referenced by id only, never by FK (specs/13 section 3).
--
-- The schema is created with a privileged connection (calc_migrator holds no CREATE on the database),
-- then handed to calc_migrator exactly like the eight context schemas in 0001; everything after the
-- SET LOCAL ROLE below is owned by calc_migrator.
--
-- Defaults taken:
--  * Schema name workspace (specs/19 calls it that, marked confirm).
--  * workspace_id is client-minted (contract Workspace.id), so the column has no default.
--  * The revision column is document_revision, not document_rev: doc 05 section 0 allows no abbreviation
--    outside the statutory list. The contract field rev maps to it in the repository.
--  * document is the opaque WorkspaceDocument {tree, ui}: stored as received, only checked to be a JSON
--    object; the server never reads inside it. NULL (with document_revision 0) until the first write.
--  * document_revision moves by exactly 1 or not at all, and a changed document must move it (trigger), so a
--    compare-and-set on it is a safe stale-write check. A write of an identical document may advance it too.
--  * RLS: ENABLED and FORCED as everywhere else (0010). One setting-keyed policy TO calc_app, calc_migrator
--    (0011) lets any signed-in actor kind (staff, system, partner, agent; not authentication) read and write
--    every workspace. (confirm: per-owner and per-grant scoping needs the owner column and the WS-04 grants;
--    this dev slice runs with auth none, so the policy only requires that withTransaction set an actor.)
--  * calc_readonly gets nothing: no USAGE on the schema, no grant, no policy. The document is free-form
--    client content that may hold personal data, like the other tables 0011 keeps out of its reach.

-- ---------------------------------------------------------------- schema (privileged)
create schema if not exists workspace;
alter schema workspace owner to calc_migrator;
revoke all on schema workspace from public;
alter default privileges for role calc_migrator in schema workspace revoke all on tables from public, calc_app, calc_readonly;
alter default privileges for role calc_migrator in schema workspace revoke all on sequences from public, calc_app, calc_readonly;
alter default privileges for role calc_migrator in schema workspace revoke all on functions from public, calc_app, calc_readonly;

-- everything below is owned by calc_migrator
set local role calc_migrator;

-- ---------------------------------------------------------------- comment helper covers the workspace schema
-- Same body as 0001, with workspace added to the schema list.
create or replace function platform.comment_unlabelled_objects() returns void
language plpgsql as $$
declare
  context_schemas constant text[] := array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform', 'workspace'];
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

-- ---------------------------------------------------------------- workspaces
create table workspace.workspaces (
  workspace_id      uuid        not null,
  title             text        not null,
  document          jsonb,
  document_revision bigint      not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint pk_workspaces primary key (workspace_id),
  constraint ck_workspaces_title check (btrim(title) <> ''),
  constraint ck_workspaces_document check (document is null or jsonb_typeof(document) = 'object'),
  constraint ck_workspaces_document_revision check (document_revision >= 0),
  constraint ck_workspaces_document_present check ((document is null) = (document_revision = 0))
);

-- document_revision advances by exactly 1 or stays put; a changed document must advance it.
create function workspace.workspaces_document_revision_guard() returns trigger language plpgsql as $$
begin
  if new.document_revision <> old.document_revision and new.document_revision <> old.document_revision + 1 then
    raise exception 'workspaces: document_revision may only advance by exactly 1 (from % to %)', old.document_revision, new.document_revision
      using errcode = 'check_violation';
  end if;
  if new.document is distinct from old.document and new.document_revision <> old.document_revision + 1 then
    raise exception 'workspaces: a write of document must advance document_revision by 1' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger trigger_workspaces_document_revision before update on workspace.workspaces
  for each row execute function workspace.workspaces_document_revision_guard();
create trigger trigger_workspaces_updated_at before update on workspace.workspaces
  for each row execute function platform.set_updated_at();

-- ---------------------------------------------------------------- privileges
revoke all on all tables in schema workspace from public, calc_app, calc_readonly;
revoke all on all sequences in schema workspace from public, calc_app, calc_readonly;
revoke all on all functions in schema workspace from public;
revoke create on schema workspace from public, calc_app, calc_readonly;
grant usage on schema workspace to calc_app;
grant select, insert, delete, update (title, document, document_revision, updated_at) on workspace.workspaces to calc_app;

-- ---------------------------------------------------------------- RLS
alter table workspace.workspaces enable row level security;
alter table workspace.workspaces force row level security;
create policy policy_workspaces_actor on workspace.workspaces for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'));

-- ---------------------------------------------------------------- comments
comment on schema workspace is 'ChloroFilOS workspace store (unit WS-01): workspace documents, and later their cards and tombstones. Content is opaque client data; domain rows are referenced by id only, never by foreign key. Written by the contract routes through calc_app.';

comment on table workspace.workspaces is 'One row per workspace of the ChloroFilOS contract (the L1 workspace list) with its opaque workspace document (L0). Written by the contract routes; any signed-in actor kind may read and write (per-owner scoping to be confirmed with the grants of WS-04).';
comment on column workspace.workspaces.workspace_id is 'Primary key: workspace id minted by the client (contract Workspace.id, UUID v4), stored as received; no database default.';
comment on column workspace.workspaces.title is 'Display title of the workspace shown in the workspace list; not blank.';
comment on column workspace.workspaces.document is 'Opaque WorkspaceDocument of the contract, a JSON object {tree, ui}, stored exactly as received and never interpreted by the server. NULL until the first document write.';
comment on column workspace.workspaces.document_revision is 'Revision of document (the contract rev): 0 while document is NULL, then advanced by exactly 1 on every document write (trigger), so it serves as the stale-write check. Never negative.';
comment on column workspace.workspaces.created_at is 'UTC instant the workspace was created; set by the database default.';
comment on column workspace.workspaces.updated_at is 'UTC instant of the last change to the row (title or document); set by trigger on every UPDATE.';

comment on constraint ck_workspaces_title on workspace.workspaces is 'The title is not blank (not empty after trimming whitespace).';
comment on constraint ck_workspaces_document on workspace.workspaces is 'The workspace document, when present, is a JSON object (the contract WorkspaceDocument {tree, ui}).';
comment on constraint ck_workspaces_document_revision on workspace.workspaces is 'The document revision is zero or more.';
comment on constraint ck_workspaces_document_present on workspace.workspaces is 'Revision 0 means no document yet: document is NULL exactly when document_revision is 0.';
comment on trigger trigger_workspaces_document_revision on workspace.workspaces is 'Rejects an UPDATE that moves document_revision by anything but 0 or 1, or changes document without advancing document_revision by 1.';
comment on policy policy_workspaces_actor on workspace.workspaces is 'Row level security for calc_app and calc_migrator: any set actor kind except authentication (staff, system, partner, agent) reads and writes every workspace; an unset actor sees nothing. Interim for the dev slice with auth none (confirm: per-owner and per-grant scoping with WS-04).';
comment on function workspace.workspaces_document_revision_guard() is 'Trigger function for workspace.workspaces: document_revision moves by 0 or exactly 1, and a changed document must advance it by 1; raises check_violation otherwise.';
comment on function platform.comment_unlabelled_objects() is 'Migration helper: writes a catalog-derived COMMENT on every constraint, index, trigger and row level security policy in the eight context schemas and the workspace schema that has no comment yet.';

select platform.comment_unlabelled_objects();
