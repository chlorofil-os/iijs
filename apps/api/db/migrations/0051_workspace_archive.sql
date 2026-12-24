-- 0051_workspace_archive.sql
-- Workspace archive, WS-07 and IAM-10 (specs/19 "## WS-07" behaviour 6, doc 08 §4): when a person deletes their
-- account (DELETE /me), their personal workspaces are archived, not deleted.
--
-- Defaults taken (doc 11 OQ-74):
--  * An archived workspace keeps its cards but no user reaches it: policy_workspaces_members (0025, widened to
--    WS-04 grantees by 0049) leaves it to the system actor alone, so its owner, staff holding a role it is shared
--    with and users holding a live grant on one of its cards all lose it. Every row that follows the visibility
--    of its workspace goes with it: cards, tombstones, mutations, links, the grants of other users, activity,
--    pending notifications and workspace channels. A grantee still reads its own grant rows, which open nothing.
--    The WS-05 delivery job runs as the system actor, so a notification scheduled before the archive is still
--    delivered (open, doc 27).
--  * workspace.redeem_link (0049) runs as calc_definer, outside that policy: it now skips an archived workspace,
--    so a link to one answers as unknown and no grant is written into it. workspace.is_grantee (0049) is only
--    called inside the policy, under its archive test. A stream ticket (0048) is issued, and its stream opened, only
--    after the caller's own read of the workspace (WS-03 canStream), so an archived one answers 404 there.
--  * It is frozen: only archived_at itself may change afterwards (trigger), whatever the actor.
--  * calc_app holds no UPDATE on archived_at. workspace.archive_workspaces_of() sets it, for the acting user's own
--    workspaces or as the system actor. A row that its own actor may no longer see cannot be written under that
--    actor's policies, so the function is SECURITY DEFINER, owned by calc_definer (doc 05 §11.4) as the functions
--    of 0049; under its own policy calc_definer may only move a personal workspace in use into the archive.
--  * Shared staff workspaces have no owner and are not touched.

-- ---------------------------------------------------------------- the column
alter table workspace.workspaces add column archived_at timestamptz;
comment on column workspace.workspaces.archived_at is 'UTC instant the workspace was archived because its owner deleted their account; NULL while it is in use. An archived workspace is frozen and only the system actor reaches it.';

-- ---------------------------------------------------------------- visibility: an archived workspace is the system's alone
alter policy policy_workspaces_members on workspace.workspaces
  using (
    (select platform.actor_kind()) = 'system'
    or (archived_at is null and (
      owner_user_id = (select platform.actor_user_id())
      or ((select platform.actor_kind()) = 'staff' and exists (
        select 1 from iam.user_roles r where r.user_id = (select platform.actor_user_id())
          and r.role_name = any(shared_role_names)
      ))
      or ((workspace_kind not in ('board', 'tariff-board') or (select platform.actor_kind()) = 'staff')
          and workspace.is_grantee(workspace_id))
    ))
  );
comment on policy policy_workspaces_members on workspace.workspaces is 'Row level security, restrictive: a workspace in use is visible to its owner, to staff who hold an active role it is shared with, and to a user holding a live WS-04 grant in it (workspace.is_grantee), though a grant never opens a board or tariff board to a non-staff actor; an archived workspace (archived_at set) only to the system actor. System jobs are explicit.';

-- ---------------------------------------------------------------- frozen
create function workspace.workspaces_archive_guard() returns trigger language plpgsql as $$
begin
  raise exception 'workspaces: an archived workspace may not change' using errcode = 'check_violation';
end $$;
revoke all on function workspace.workspaces_archive_guard() from public;
comment on function workspace.workspaces_archive_guard() is 'Trigger function for workspace.workspaces: rejects a change to an archived workspace; raises check_violation.';
create trigger trigger_workspaces_archive before update on workspace.workspaces
  for each row when (old.archived_at is not null and new.archived_at is not null)
  execute function workspace.workspaces_archive_guard();
comment on trigger trigger_workspaces_archive on workspace.workspaces is 'Rejects every UPDATE of an archived workspace, by any actor, except one that takes it out of the archive.';

-- ---------------------------------------------------------------- calc_definer: archiving
grant select (owner_user_id, archived_at), update (archived_at) on workspace.workspaces to calc_definer;
create policy policy_workspaces_definer_archive on workspace.workspaces for update to calc_definer
  using (owner_user_id is not null and archived_at is null)
  with check (owner_user_id is not null and archived_at is not null);
comment on policy policy_workspaces_definer_archive on workspace.workspaces is 'calc_definer moves a personal workspace in use into the archive (sets archived_at), for workspace.archive_workspaces_of; it updates no shared staff workspace and takes none out of the archive.';
comment on policy policy_workspaces_definer on workspace.workspaces is 'calc_definer reads every workspace: its kind and archive instant for workspace.redeem_link, its owner and archive instant for workspace.archive_workspaces_of.';

-- Created by calc_migrator, then ownership moves to calc_definer (needs CREATE on the schema for the duration of
-- the ALTER only), as in 0049. search_path is pinned; the body is qualified.
create function workspace.archive_workspaces_of(in_owner_user_id uuid)
returns integer language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp as $$
declare
  archived_count integer;
begin
  if platform.actor_kind() is distinct from 'system' and platform.actor_user_id() is distinct from in_owner_user_id then
    raise exception 'workspaces: only the owner or the system may archive the workspaces of a user'
      using errcode = 'insufficient_privilege';
  end if;
  update workspace.workspaces
     set archived_at = now()
   where owner_user_id = in_owner_user_id
     and archived_at is null;
  get diagnostics archived_count = row_count;
  return archived_count;
end $$;
comment on function workspace.archive_workspaces_of(uuid) is 'SECURITY DEFINER, owned by calc_definer, EXECUTE for calc_app only. Archives the personal workspaces in use of a user (sets archived_at), called by that user or the system actor; returns how many were archived.';

-- ---------------------------------------------------------------- redeem_link: an archived workspace is not redeemed
-- The function of 0049 is owned by calc_definer, which calc_migrator (NOINHERIT) does not own through its
-- membership: it is replaced as calc_definer, then the file goes on as calc_migrator. Only the archive test of the
-- link lookup is new.
grant create on schema workspace to calc_definer;
set local role calc_definer;

create or replace function workspace.redeem_link(in_token_hash text)
returns table (
  redeemed_grant_id    uuid,
  link_workspace_id    uuid,
  link_card_id         text,
  link_access_role     text,
  link_created_by_user_id uuid,
  redeemed_at          timestamptz
)
language plpgsql volatile security definer
set search_path = pg_catalog, pg_temp as $$
declare
  found_link record;
  redeemer   uuid := platform.actor_user_id();
  kind       text := platform.actor_kind();
  found_grant record;
begin
  select l.link_id, l.workspace_id, l.card_id, l.access_role, l.created_by_user_id
    into found_link
    from workspace.links l
    join workspace.workspaces w on w.workspace_id = l.workspace_id
   where l.token_hash = in_token_hash
     and l.revoked_at is null
     and (l.expires_at is null or l.expires_at > now())
     and w.archived_at is null
     and (w.workspace_kind not in ('board', 'tariff-board') or kind = 'staff');
  if not found then
    return;
  end if;
  if redeemer is null or kind is null or kind not in ('staff', 'partner', 'agent') then
    -- No user to hold a grant (an anonymous caller): only where the link points.
    return query select null::uuid, found_link.workspace_id, found_link.card_id, found_link.access_role,
                        found_link.created_by_user_id, null::timestamptz;
    return;
  end if;
  insert into workspace.grants (workspace_id, card_id, grantee_user_id, access_role, link_id, created_by_user_id)
  values (found_link.workspace_id, found_link.card_id, redeemer, found_link.access_role, found_link.link_id,
          found_link.created_by_user_id)
  on conflict (link_id, grantee_user_id) where link_id is not null do nothing;
  select g.grant_id, g.created_at into found_grant
    from workspace.grants g
   where g.link_id = found_link.link_id and g.grantee_user_id = redeemer;
  return query select found_grant.grant_id, found_link.workspace_id, found_link.card_id, found_link.access_role,
                      found_link.created_by_user_id, found_grant.created_at;
end $$;
comment on function workspace.redeem_link(text) is 'SECURITY DEFINER, owned by calc_definer, EXECUTE for calc_app only. Finds the live link with this token hash (not revoked, not expired, not in an archived workspace, and not on a board or tariff board unless the actor is staff); for an actor with a user id records the viewer grant of that link for the user (once per link and user) and returns it, otherwise returns only where the link points. No row when there is no such link.';

set local role calc_migrator;

-- ACLs first (as owner calc_migrator), then ownership; the ACL entries move with the owner.
revoke all on function workspace.archive_workspaces_of(uuid) from public;
grant execute on function workspace.archive_workspaces_of(uuid) to calc_app;
alter function workspace.archive_workspaces_of(uuid) owner to calc_definer;
revoke create on schema workspace from calc_definer;

select platform.comment_unlabelled_objects();
