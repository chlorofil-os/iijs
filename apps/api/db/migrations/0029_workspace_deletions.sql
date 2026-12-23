-- 0029_workspace_deletions.sql
-- Workspace directory, WS-07 (specs/19 "## WS-07"): the server remembers the workspaces a client deleted,
-- so that a deleted workspace id is never created again. A browser tab that still held a deleted workspace
-- re-created it: its sync engine reads the 404 of a pull or push as "missing" and seeds the workspace again
-- with PUT …/document If-None-Match: * (ChloroFilOS 0.4.1 dist/sync/engine.js), which the store took as a
-- create of a new workspace with the same id.
--
-- Defaults taken:
--  * A separate table workspace.deleted_workspaces rather than a deleted_at column on workspace.workspaces:
--    the row of a deleted workspace still goes (with its cards, tombstones and mutations, on delete cascade),
--    so no query of the store, the directory or sync has to leave deleted rows out, and the restrictive
--    membership policy of 0025 stays as it is. (confirm)
--  * The record is permanent and append-only (no UPDATE or DELETE grant, trigger forbid_mutation): workspace
--    ids are client-minted UUIDs, so a remembered id costs one small row and never blocks a new workspace.
--    (confirm: no retention purge; an undelete would be a new rule, not a row delete.)
--  * An id is refused for every caller, not only the one who deleted it. RLS lets any signed-in actor kind
--    read and insert (as policy_workspaces_actor of 0012): the rows hold only the id, the instant and the
--    deleting user's id, no client content, and the refusal must hold whoever re-creates the id.
--  * The database refuses the insert of a workspace row with a deleted id (trigger after insert, raising
--    SQLSTATE WS410), so a create that raced the delete cannot commit either: an INSERT … ON CONFLICT DO
--    NOTHING waits for the deleting transaction, then inserts; the trigger's query runs after that wait
--    with a fresh snapshot (read committed) and sees the committed record. The repository checks first and
--    maps WS410 to "not created".
--  * deleted_by_user_id references iam.users by id only, never by foreign key (specs/19: workspace rows refer
--    to other rows by id only); NULL for a system actor.

-- ---------------------------------------------------------------- deleted workspaces
create table workspace.deleted_workspaces (
  workspace_id       uuid        not null,
  deleted_at         timestamptz not null default now(),
  deleted_by_user_id uuid                 default platform.actor_user_id(),
  constraint pk_deleted_workspaces primary key (workspace_id)
);

create trigger trigger_deleted_workspaces_immutable before update or delete on workspace.deleted_workspaces
  for each row execute function platform.forbid_mutation();
create trigger trigger_deleted_workspaces_no_truncate before truncate on workspace.deleted_workspaces
  for each statement execute function platform.forbid_truncate();

-- ---------------------------------------------------------------- workspaces: a deleted id is never inserted again
create function workspace.workspaces_refuse_deleted_id() returns trigger language plpgsql as $$
begin
  if exists (select 1 from workspace.deleted_workspaces d where d.workspace_id = new.workspace_id) then
    raise exception 'workspaces: workspace % was deleted and cannot be created again', new.workspace_id
      using errcode = 'WS410';
  end if;
  return null;
end $$;
create trigger trigger_workspaces_refuse_deleted_id after insert on workspace.workspaces
  for each row execute function workspace.workspaces_refuse_deleted_id();

-- ---------------------------------------------------------------- privileges
revoke all on workspace.deleted_workspaces from public, calc_app, calc_readonly;
grant select, insert on workspace.deleted_workspaces to calc_app;
revoke all on function workspace.workspaces_refuse_deleted_id() from public;

-- ---------------------------------------------------------------- RLS
alter table workspace.deleted_workspaces enable row level security;
alter table workspace.deleted_workspaces force row level security;
create policy policy_deleted_workspaces_actor on workspace.deleted_workspaces for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'));

-- ---------------------------------------------------------------- comments
comment on table workspace.deleted_workspaces is 'Ids of the workspaces a client deleted (DELETE /workspaces/{ws}), kept for good so that no create, document PUT or sync push brings a deleted workspace back. Append-only; the workspace row itself is gone.';
comment on column workspace.deleted_workspaces.workspace_id is 'Primary key: id of the deleted workspace (workspace.workspaces.workspace_id before the delete); never used for a workspace again.';
comment on column workspace.deleted_workspaces.deleted_at is 'UTC instant the workspace was deleted; set by the database default.';
comment on column workspace.deleted_workspaces.deleted_by_user_id is 'User (iam.users.user_id, by id only) whose request deleted the workspace, from the transaction actor; NULL for a system actor.';
comment on constraint pk_deleted_workspaces on workspace.deleted_workspaces is 'One record per deleted workspace id.';
comment on index workspace.pk_deleted_workspaces is 'Index that enforces constraint pk_deleted_workspaces; the lookup of the deleted-id check.';
comment on trigger trigger_deleted_workspaces_immutable on workspace.deleted_workspaces is 'Rejects every UPDATE and DELETE: a deleted workspace id stays remembered.';
comment on trigger trigger_deleted_workspaces_no_truncate on workspace.deleted_workspaces is 'Rejects TRUNCATE on the table.';
comment on trigger trigger_workspaces_refuse_deleted_id on workspace.workspaces is 'Rejects (SQLSTATE WS410) the insert of a workspace row whose id is in workspace.deleted_workspaces, also when the create raced the delete.';
comment on policy policy_deleted_workspaces_actor on workspace.deleted_workspaces is 'Row level security for calc_app and calc_migrator: any set actor kind except authentication (staff, system, partner, agent) reads and inserts every record, so a deleted id is refused whoever re-creates it; an unset actor sees nothing.';
comment on function workspace.workspaces_refuse_deleted_id() is 'Trigger function for workspace.workspaces (after insert): raises SQLSTATE WS410 when the new workspace id was deleted before (workspace.deleted_workspaces).';

select platform.comment_unlabelled_objects();
