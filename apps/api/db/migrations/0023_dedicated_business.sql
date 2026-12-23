-- TEN-01: one installation identity per dedicated database. Provisioning owns this row.
create table iam.business_placement (
  singleton boolean primary key default true check (singleton),
  tenant_id uuid not null default gen_random_uuid(),
  epoch integer not null default 1 check (epoch > 0),
  is_active boolean not null default true
);
insert into iam.business_placement default values;
comment on table iam.business_placement is 'Dedicated database identity and placement fence. No user or workspace data.';
comment on column iam.business_placement.singleton is 'Only one business can own this database.';
comment on column iam.business_placement.tenant_id is 'Operator-provisioned business identity, independent of partners.';
comment on column iam.business_placement.epoch is 'Placement generation checked before repository access.';
comment on column iam.business_placement.is_active is 'False while suspended or moving.';
grant select on iam.business_placement to calc_app, calc_readonly;

-- Lock the placement until commit without granting UPDATE to the application.
create function iam.lock_business_placement() returns setof iam.business_placement
  language sql security definer set search_path = pg_catalog
  as $$ select * from iam.business_placement where is_active for share $$;
revoke all on function iam.lock_business_placement() from public;
grant execute on function iam.lock_business_placement() to calc_app;
comment on function iam.lock_business_placement() is 'Serialize suspension and moves against active business transactions.';
select platform.comment_unlabelled_objects();
