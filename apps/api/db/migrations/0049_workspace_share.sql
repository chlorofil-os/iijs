-- 0049_workspace_share.sql
-- Workspace sharing, WS-04 (specs/19 "## WS-04", doc 13 §2 "Sharing a quote", contract L4): grants of a
-- role on a card subtree to a user, and link tokens that give the viewer role to whoever redeems them.
--
-- Defaults taken:
--  * workspace.grants holds a role on a card's subtree for one user (the contract's `user` principal). The
--    contract's `email` and `group` principals are not stored: the workspace schema holds no PII and
--    calc-v2 has no groups (confirm). The role column is access_role (viewer, editor, owner: the contract
--    Role), so it is not mistaken for the IAM role names of iam.user_roles.
--  * A redeemed link becomes a grant of its role for the redeeming user (contract redeemLinkToken: "the
--    backend may convert the redemption into a grant"), with link_id naming the link. Such a grant lives
--    only while its link does: the access queries ignore it once the link expired, and revoking the link
--    deletes it. The contract's grant list shows direct grants only (link_id NULL), as the reference
--    server does.
--  * workspace.links stores only token_hash, SHA-256 hex of a CSPRNG token of at least 128 bits (doc 05 §0,
--    specs/19 WS-04 behaviour 1); the token itself is never stored. A link gives the viewer role only
--    (doc 13 §2), checked here as well. Revoking sets revoked_at; the row stays so that the same token is
--    never live again.
--  * A direct grant changed by another owner (same card and user, new role) takes that owner as
--    created_by_user_id: the granter is whoever set the current role, so the revocation on UserDisabled
--    and UserAnonymised removes the roles the user gave and keeps those it did not (confirm).
--  * Users (grantee, creator) are referenced by id only, never by foreign key (specs/19: workspace rows
--    refer to other rows by id only). Cards are referenced by foreign key inside the schema: a grant or a
--    link on a card that is deleted for good (tombstoned) or whose workspace is deleted goes with it.
--  * Visibility: a grantee reaches the workspace row, so the restrictive membership policy of 0025 is
--    widened to users holding a live grant. A partner or other non-staff user never reaches a board or a
--    tariff board through a grant (specs/19 WS-01 behaviour 5, doc 13 §3). The check is the SECURITY
--    DEFINER function workspace.is_grantee, owned by calc_definer (as the duplicate checks of 0010), so the
--    policy of workspace.workspaces does not query workspace.grants under calc_app's policies, whose
--    membership policy reads workspace.workspaces (no policy recursion).
--  * Redemption is the SECURITY DEFINER function workspace.redeem_link: the redeemer is not yet a member
--    and cannot see the link or write a grant into a workspace it does not reach. It finds a live link by
--    token_hash, refuses a board or tariff board to a non-staff actor, and for an actor with a user id
--    records the grant (idempotent per link and user).
--  * A user's grants and links are revoked (deleted, revoked_at set) when the user is disabled or
--    anonymised, by the WS-04 handlers of UserDisabled and UserAnonymised (doc 14 §5) as the system actor.
--  * No audit rows: the WS units write none (confirm). calc_readonly gets nothing.

-- ---------------------------------------------------------------- links
create table workspace.links (
  link_id            uuid        not null default platform.uuid_v7(),
  workspace_id       uuid        not null,
  card_id            text        not null,
  token_hash         text        not null,
  access_role        text        not null default 'viewer',
  created_by_user_id uuid        not null,
  created_at         timestamptz not null default now(),
  expires_at         timestamptz,
  revoked_at         timestamptz,
  constraint pk_links primary key (link_id),
  constraint uq_links_token_hash unique (token_hash),
  constraint fk_links_workspace_id_card_id foreign key (workspace_id, card_id)
    references workspace.cards (workspace_id, card_id) on delete cascade,
  constraint ck_links_token_hash check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint ck_links_access_role check (access_role = 'viewer'),
  constraint ck_links_revoked_at check (revoked_at is null or revoked_at >= created_at)
);
create index ix_links_workspace_id_card_id on workspace.links (workspace_id, card_id);
create index ix_links_created_by_user_id on workspace.links (created_by_user_id);

create trigger trigger_links_restrict before update on workspace.links
  for each row execute function platform.restrict_update('revoked_at');

-- ---------------------------------------------------------------- grants
create table workspace.grants (
  grant_id           uuid        not null default platform.uuid_v7(),
  workspace_id       uuid        not null,
  card_id            text        not null,
  grantee_user_id    uuid        not null,
  access_role        text        not null,
  link_id            uuid,
  created_by_user_id uuid        not null,
  created_at         timestamptz not null default now(),
  constraint pk_grants primary key (grant_id),
  constraint fk_grants_workspace_id_card_id foreign key (workspace_id, card_id)
    references workspace.cards (workspace_id, card_id) on delete cascade,
  constraint fk_grants_link_id foreign key (link_id) references workspace.links (link_id) on delete cascade,
  constraint ck_grants_access_role check (access_role in ('viewer', 'editor', 'owner')),
  constraint ck_grants_link_viewer check (link_id is null or access_role = 'viewer')
);
create unique index uq_grants_workspace_id_card_id_grantee_user_id on workspace.grants (workspace_id, card_id, grantee_user_id)
  where link_id is null;
create unique index uq_grants_link_id_grantee_user_id on workspace.grants (link_id, grantee_user_id)
  where link_id is not null;
create index ix_grants_workspace_id_card_id on workspace.grants (workspace_id, card_id);
create index ix_grants_link_id on workspace.grants (link_id);
create index ix_grants_grantee_user_id_workspace_id on workspace.grants (grantee_user_id, workspace_id);
create index ix_grants_created_by_user_id on workspace.grants (created_by_user_id);

create trigger trigger_grants_restrict before update on workspace.grants
  for each row execute function platform.restrict_update('access_role', 'created_by_user_id');

-- ---------------------------------------------------------------- privileges and RLS
revoke all on workspace.links, workspace.grants from public, calc_app, calc_readonly;
grant select, insert, update (revoked_at) on workspace.links to calc_app;
grant select, insert, delete, update (access_role, created_by_user_id) on workspace.grants to calc_app;

alter table workspace.links enable row level security;
alter table workspace.links force row level security;
alter table workspace.grants enable row level security;
alter table workspace.grants force row level security;

create policy policy_links_actor on workspace.links for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'));
create policy policy_links_members on workspace.links as restrictive for all to calc_app
  using ((select platform.actor_kind()) = 'system' or workspace_id in (select workspace_id from workspace.workspaces))
  with check ((select platform.actor_kind()) = 'system' or workspace_id in (select workspace_id from workspace.workspaces));
create policy policy_links_creator on workspace.links as restrictive for insert to calc_app
  with check ((select platform.actor_kind()) = 'system' or created_by_user_id = (select platform.actor_user_id()));

create policy policy_grants_actor on workspace.grants for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'))
  with check ((select platform.actor_kind()) in ('staff', 'system', 'partner', 'agent'));
create policy policy_grants_members on workspace.grants as restrictive for all to calc_app
  using ((select platform.actor_kind()) = 'system'
    or grantee_user_id = (select platform.actor_user_id())
    or workspace_id in (select workspace_id from workspace.workspaces))
  with check ((select platform.actor_kind()) = 'system' or workspace_id in (select workspace_id from workspace.workspaces));
create policy policy_grants_creator on workspace.grants as restrictive for insert to calc_app
  with check ((select platform.actor_kind()) = 'system' or created_by_user_id = (select platform.actor_user_id()));
create policy policy_grants_regranter on workspace.grants as restrictive for update to calc_app
  using (true)
  with check ((select platform.actor_kind()) = 'system' or created_by_user_id = (select platform.actor_user_id()));

-- ---------------------------------------------------------------- calc_definer: grantee check and redemption
grant usage on schema workspace, platform to calc_definer;
grant execute on function platform.actor_kind(), platform.actor_user_id(), platform.uuid_v7() to calc_definer;
grant select (workspace_id, workspace_kind) on workspace.workspaces to calc_definer;
grant select (link_id, workspace_id, card_id, token_hash, access_role, created_by_user_id, expires_at, revoked_at) on workspace.links to calc_definer;
grant select (grant_id, workspace_id, card_id, grantee_user_id, access_role, link_id, created_by_user_id, created_at),
      insert (workspace_id, card_id, grantee_user_id, access_role, link_id, created_by_user_id) on workspace.grants to calc_definer;
create policy policy_workspaces_definer on workspace.workspaces for select to calc_definer using (true);
create policy policy_links_definer on workspace.links for select to calc_definer using (true);
create policy policy_grants_definer_select on workspace.grants for select to calc_definer using (true);
create policy policy_grants_definer_insert on workspace.grants for insert to calc_definer with check (link_id is not null);

-- Functions are created by calc_migrator, then ownership moves to calc_definer (needs CREATE on the
-- schema for the duration of the ALTER only), as in 0010. search_path is pinned; bodies are qualified.
create function workspace.is_grantee(in_workspace_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1
      from workspace.grants g
      left join workspace.links l on l.link_id = g.link_id
     where g.workspace_id = in_workspace_id
       and g.grantee_user_id = platform.actor_user_id()
       and (g.link_id is null or (l.revoked_at is null and (l.expires_at is null or l.expires_at > now()))))
$$;

create function workspace.redeem_link(in_token_hash text)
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

comment on function workspace.is_grantee(uuid) is 'SECURITY DEFINER, owned by calc_definer, EXECUTE for calc_app only. True when the actor user holds a live grant in the workspace: a direct grant, or one from a redeemed link that is neither revoked nor expired. Used by policy_workspaces_members; boolean only.';
comment on function workspace.redeem_link(text) is 'SECURITY DEFINER, owned by calc_definer, EXECUTE for calc_app only. Finds the live link with this token hash (not revoked, not expired, and not on a board or tariff board unless the actor is staff); for an actor with a user id records the viewer grant of that link for the user (once per link and user) and returns it, otherwise returns only where the link points. No row when there is no such link.';

-- ACLs first (as owner calc_migrator), then ownership; the ACL entries move with the owner.
revoke all on function workspace.is_grantee(uuid) from public;
revoke all on function workspace.redeem_link(text) from public;
grant execute on function workspace.is_grantee(uuid) to calc_app;
grant execute on function workspace.redeem_link(text) to calc_app;
grant create on schema workspace to calc_definer;
alter function workspace.is_grantee(uuid) owner to calc_definer;
alter function workspace.redeem_link(text) owner to calc_definer;
revoke create on schema workspace from calc_definer;

-- ---------------------------------------------------------------- workspaces: grantees reach the workspace
alter policy policy_workspaces_members on workspace.workspaces
  using (
    (select platform.actor_kind()) = 'system'
    or owner_user_id = (select platform.actor_user_id())
    or ((select platform.actor_kind()) = 'staff' and exists (
      select 1 from iam.user_roles r where r.user_id = (select platform.actor_user_id())
        and r.role_name = any(shared_role_names)
    ))
    or ((workspace_kind not in ('board', 'tariff-board') or (select platform.actor_kind()) = 'staff')
        and workspace.is_grantee(workspace_id))
  );
comment on policy policy_workspaces_members on workspace.workspaces is 'Personal ownership, an active shared staff role, or a live WS-04 grant (workspace.is_grantee); a grant never opens a board or tariff board to a non-staff actor. System jobs are explicit.';

-- ---------------------------------------------------------------- comments
comment on table workspace.links is 'Link tokens of WS-04 (contract L4): whoever redeems the link gets the viewer role on the card subtree until the link expires or is revoked. Only the SHA-256 of the token is stored.';
comment on column workspace.links.link_id is 'Primary key, UUID v7; the contract LinkToken.id.';
comment on column workspace.links.workspace_id is 'Workspace of the shared card (workspace.workspaces); the link goes with the card.';
comment on column workspace.links.card_id is 'Root of the shared subtree: root or a lower-case card UUID (workspace.cards).';
comment on column workspace.links.token_hash is 'SHA-256 (hex) of the link token, a CSPRNG value of at least 128 bits. The token itself is never stored.';
comment on column workspace.links.access_role is 'Role the link gives: always viewer (doc 13 §2: a link gives the viewer role only).';
comment on column workspace.links.created_by_user_id is 'User (iam.users.user_id, by id only) who made the link; its grants are revoked when that user is disabled or anonymised.';
comment on column workspace.links.created_at is 'UTC instant the link was made; set by the database.';
comment on column workspace.links.expires_at is 'UTC instant from which the link opens nothing; NULL for a link without expiry.';
comment on column workspace.links.revoked_at is 'UTC instant the link was revoked; NULL while it was not. The only updatable column.';
comment on constraint ck_links_token_hash on workspace.links is 'The token hash is 64 lower-case hex characters (SHA-256).';
comment on constraint ck_links_access_role on workspace.links is 'A link gives the viewer role only (doc 13 §2).';
comment on constraint ck_links_revoked_at on workspace.links is 'A link is not revoked before it was made.';
comment on constraint fk_links_workspace_id_card_id on workspace.links is 'The link is on an existing card; deleting the card or its workspace deletes the link.';
comment on index workspace.ix_links_workspace_id_card_id is 'Links by card, for the contract link list and the card foreign key.';
comment on index workspace.ix_links_created_by_user_id is 'Links by creator, for the revocation when a user is disabled or anonymised.';
comment on trigger trigger_links_restrict on workspace.links is 'Only revoked_at may change on a link.';
comment on policy policy_links_actor on workspace.links is 'Row level security for calc_app and calc_migrator: any set actor kind except authentication.';
comment on policy policy_links_members on workspace.links is 'Restrictive: links of the workspaces the actor reaches. System jobs are explicit.';
comment on policy policy_links_creator on workspace.links is 'Restrictive on insert: a new link names the actor user as its creator. System jobs are explicit.';
comment on policy policy_links_definer on workspace.links is 'calc_definer reads every link, for workspace.is_grantee and workspace.redeem_link.';

comment on table workspace.grants is 'Grants of WS-04 (contract L4): a role on a card subtree for one user, given directly by an owner or by redeeming a link. A grant from a link lives only while the link does.';
comment on column workspace.grants.grant_id is 'Primary key, UUID v7; the contract Grant.id.';
comment on column workspace.grants.workspace_id is 'Workspace of the shared card (workspace.workspaces); the grant goes with the card.';
comment on column workspace.grants.card_id is 'Root of the shared subtree: root or a lower-case card UUID (workspace.cards).';
comment on column workspace.grants.grantee_user_id is 'User (iam.users.user_id, by id only) who holds the role; the contract user principal id.';
comment on column workspace.grants.access_role is 'Role held on the subtree: viewer, editor or owner (contract Role). Updatable: a grant to the same user on the same card replaces the role, and created_by_user_id with it.';
comment on column workspace.grants.link_id is 'Link (workspace.links) whose redemption made the grant; NULL for a direct grant.';
comment on column workspace.grants.created_by_user_id is 'User (iam.users.user_id, by id only) who granted the current role: the owner who shared or last changed it, or the creator of the redeemed link. The revocation on UserDisabled and UserAnonymised goes by it.';
comment on column workspace.grants.created_at is 'UTC instant the grant was made; set by the database.';
comment on constraint ck_grants_access_role on workspace.grants is 'The role is viewer, editor or owner.';
comment on constraint ck_grants_link_viewer on workspace.grants is 'A grant from a link holds the viewer role only.';
comment on constraint fk_grants_workspace_id_card_id on workspace.grants is 'The grant is on an existing card; deleting the card or its workspace deletes the grant.';
comment on constraint fk_grants_link_id on workspace.grants is 'The link the grant came from; a deleted link takes its grants.';
comment on index workspace.uq_grants_workspace_id_card_id_grantee_user_id is 'One direct grant per card and user: a new grant replaces the role (contract createGrant upserts on card and principal).';
comment on index workspace.uq_grants_link_id_grantee_user_id is 'One grant per link and user: redeeming a link again records nothing new.';
comment on index workspace.ix_grants_workspace_id_card_id is 'Grants by card, for the grant list and the card foreign key.';
comment on index workspace.ix_grants_link_id is 'Grants by link, for the link foreign key and the revocation of a link.';
comment on index workspace.ix_grants_grantee_user_id_workspace_id is 'Grants by grantee, for the access check and the workspace list of a user.';
comment on index workspace.ix_grants_created_by_user_id is 'Grants by granting user, for the revocation when a user is disabled or anonymised.';
comment on trigger trigger_grants_restrict on workspace.grants is 'Only access_role and created_by_user_id may change on a grant: changing the role makes the changing owner its granter.';
comment on policy policy_grants_actor on workspace.grants is 'Row level security for calc_app and calc_migrator: any set actor kind except authentication.';
comment on policy policy_grants_members on workspace.grants is 'Restrictive: the grants the actor user holds and those of the workspaces it reaches. System jobs are explicit.';
comment on policy policy_grants_creator on workspace.grants is 'Restrictive on insert: a new grant names the actor user as the granting user. System jobs are explicit.';
comment on policy policy_grants_regranter on workspace.grants is 'Restrictive on update: a changed grant names the actor user as the granting user. System jobs are explicit.';
comment on policy policy_grants_definer_select on workspace.grants is 'calc_definer reads every grant, for workspace.is_grantee and workspace.redeem_link.';
comment on policy policy_grants_definer_insert on workspace.grants is 'calc_definer inserts the grants of redeemed links only (workspace.redeem_link).';
comment on policy policy_workspaces_definer on workspace.workspaces is 'calc_definer reads the workspace kind, for workspace.redeem_link.';

select platform.comment_unlabelled_objects();
