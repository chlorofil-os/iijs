-- TEN-01: pin both cookie sessions and bearer refresh families to the issuing placement.
do $$
declare b iam.business_placement%rowtype;
begin
  select * into strict b from iam.business_placement;
  execute format('alter table iam.sessions add column tenant_id uuid default %L, add column placement_epoch integer default %L', b.tenant_id, b.epoch);
end $$;
alter table iam.sessions
  alter column tenant_id set not null,
  alter column tenant_id set default current_setting('app.tenant_id')::uuid,
  alter column placement_epoch set not null,
  alter column placement_epoch set default current_setting('app.placement_epoch')::integer;
comment on column iam.sessions.tenant_id is 'Dedicated business of the issuing session, including its refresh family.';
comment on column iam.sessions.placement_epoch is 'Placement generation when this session was issued. Moves require a fresh login.';
create policy policy_sessions_placement on iam.sessions as restrictive for all to calc_app
  using ((select platform.actor_kind()) = 'system' or
    (tenant_id = nullif(current_setting('app.tenant_id',true),'')::uuid and
     placement_epoch = nullif(current_setting('app.placement_epoch',true),'')::integer));
comment on policy policy_sessions_placement on iam.sessions is 'Session authentication and renewal require the issuing business and epoch.';

-- ENT-01: only the implemented modules are installed in the dedicated free configuration.
create table platform.module_access (
  singleton boolean primary key default true check (singleton),
  revision integer not null default 1 check (revision > 0),
  installed text[] not null,
  included text[] not null,
  enabled text[] not null,
  ready text[] not null
);
comment on table platform.module_access is 'Current dedicated module state. Changes to any input advance the revision.';
comment on column platform.module_access.singleton is 'A dedicated installation has one effective policy.';
comment on column platform.module_access.revision is 'Optimistic policy revision carried by clients.';
comment on column platform.module_access.installed is 'Modules deployed in this installation.';
comment on column platform.module_access.included is 'Commercial grant independent of tenant choices.';
comment on column platform.module_access.enabled is 'Modules requested by the business administrator.';
comment on column platform.module_access.ready is 'Modules with their required providers and approvals in place.';
insert into platform.module_access (installed,included,enabled,ready)
  select modules,modules,modules,modules from (select array['calculator','quotations'] as modules) m;
grant select,update(enabled,revision) on platform.module_access to calc_app;
alter table platform.module_access enable row level security;
alter table platform.module_access force row level security;
create policy policy_module_access_read on platform.module_access for select to calc_app,calc_migrator
  using ((select platform.actor_kind()) in ('agent','staff','partner','system'));
create policy policy_module_access_write on platform.module_access for update to calc_app,calc_migrator
  using ((select platform.actor_kind()) = 'system' or ((select platform.actor_kind()) = 'staff'
    and exists(select 1 from iam.user_roles where user_id = (select platform.actor_user_id()) and role_name='super_admin')));
comment on policy policy_module_access_read on platform.module_access is 'Only business actors and explicit jobs can resolve module state.';
comment on policy policy_module_access_write on platform.module_access is 'Only super administrators and provisioning can change business preferences.';
select platform.comment_unlabelled_objects();
