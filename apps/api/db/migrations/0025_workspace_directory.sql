-- 0025_workspace_directory.sql
-- Workspace directory, WS-07 (specs/19 "## WS-07", doc 13 §3 "Workspaces per role"): who each workspace
-- belongs to, so that the contract surface lists only the caller's workspaces and provisions the
-- workspaces of each role once.
--
-- Defaults taken:
--  * Memberships are derived from two columns of workspace.workspaces rather than a separate
--    workspace.memberships table (specs/19 WS-07 allows "derived from owner_user_id", confirm):
--    owner_user_id is the user a personal workspace (book, desk) belongs to; shared_role_names lists the
--    role names whose holders share a staff workspace (the operations board, the tariff board). Either
--    makes the caller an owner of the whole workspace. Card-level sharing is WS-04's (grants, links).
--  * workspace_kind is book, desk, board or tariff-board. A workspace a client creates is a book.
--  * provision_key names a workspace the server provisions ('book:<user id>', 'desk:<user id>', 'board',
--    'tariff-board'), unique, so provisioning is idempotent; NULL for one a client created. The
--    workspace id of a provisioned workspace is derived from this key, so a concurrent provisioning
--    meets the primary key.
--  * owner_user_id references iam.users by id only, never by foreign key (specs/19: workspace rows refer to
--    other rows by id only).
--  * Existing workspaces (dev data from the auth none slice) have no owner: they become books shared with
--    role super_admin, the default role of the development sign-in, so a dev database keeps them
--    reachable. (confirm)
--  * The columns are set at insert and never updated: calc_app keeps its column-limited UPDATE grant.

alter table workspace.workspaces add column workspace_kind text not null default 'book';
alter table workspace.workspaces add column owner_user_id uuid;
alter table workspace.workspaces add column shared_role_names text[] not null default '{}';
alter table workspace.workspaces add column provision_key text;

update workspace.workspaces set shared_role_names = array['super_admin'] where owner_user_id is null;

alter table workspace.workspaces add constraint ck_workspaces_workspace_kind
  check (workspace_kind in ('book', 'desk', 'board', 'tariff-board'));
alter table workspace.workspaces add constraint ck_workspaces_provision_key
  check (provision_key is null or provision_key ~ '^(book|desk):[0-9a-f-]{36}$' or provision_key in ('board', 'tariff-board'));
alter table workspace.workspaces add constraint uq_workspaces_provision_key unique (provision_key);
create index ix_workspaces_owner_user_id on workspace.workspaces (owner_user_id) where owner_user_id is not null;
create index ix_workspaces_shared_role_names on workspace.workspaces using gin (shared_role_names);

comment on column workspace.workspaces.workspace_kind is 'Kind of workspace (WS-07): book (agent or customer, also any extra book a client creates), desk (partner), board (operations and finance) or tariff-board (tariff admin). Set at insert.';
comment on column workspace.workspaces.owner_user_id is 'User (iam.users.user_id, by id only) a personal workspace belongs to; owner of every card. NULL for a shared staff workspace.';
comment on column workspace.workspaces.shared_role_names is 'Role names (iam role names) whose holders share this workspace as owners, such as operations and finance for the board; empty for a personal workspace.';
comment on column workspace.workspaces.provision_key is 'Key of a workspace the server provisions per role (book:<user id>, desk:<user id>, board, tariff-board), unique so provisioning is idempotent; NULL for a workspace a client created.';
comment on constraint ck_workspaces_workspace_kind on workspace.workspaces is 'The kind is book, desk, board or tariff-board.';
comment on constraint ck_workspaces_provision_key on workspace.workspaces is 'A provisioning key is book:<uuid>, desk:<uuid>, board or tariff-board.';
comment on constraint uq_workspaces_provision_key on workspace.workspaces is 'One workspace per provisioning key: provisioning never creates a second one.';
comment on index workspace.ix_workspaces_owner_user_id is 'Personal workspaces by owner, for the scoped workspace list.';
comment on index workspace.ix_workspaces_shared_role_names is 'Shared workspaces by role name (array overlap), for the scoped workspace list.';

select platform.comment_unlabelled_objects();

-- The existing permissive policies check actor kind. Restrict each to visible workspaces.
create policy policy_workspaces_members on workspace.workspaces as restrictive for all to calc_app
  using (
    (select platform.actor_kind()) = 'system'
    or owner_user_id = (select platform.actor_user_id())
    or ((select platform.actor_kind()) = 'staff' and exists (
      select 1 from iam.user_roles r where r.user_id = (select platform.actor_user_id())
        and r.role_name = any(shared_role_names)
    ))
  );
comment on policy policy_workspaces_members on workspace.workspaces is 'Personal ownership or an active shared staff role. System jobs are explicit.';

do $$
declare t text;
begin
  foreach t in array array['cards','tombstones','mutations'] loop
    execute format('create policy policy_%s_members on workspace.%I as restrictive for all to calc_app
      using (workspace_id in (select workspace_id from workspace.workspaces))', t, t);
    execute format('comment on policy policy_%s_members on workspace.%I is %L', t, t, 'Require visibility of the parent workspace.');
  end loop;
end $$;
comment on table workspace.workspaces is 'Workspaces scoped by owner or staff membership. Card and sync rows inherit visibility.';
