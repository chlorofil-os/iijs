-- IAM-08: an authenticator that is scanned but not confirmed. Kept apart from iam.totp, whose
-- secret never changes, so an enrolled authenticator keeps working until its successor is proved.
create table iam.totp_enrolments (
  user_id          uuid        not null,
  secret_encrypted bytea       not null,
  created_at       timestamptz not null default now(),
  constraint pk_totp_enrolments primary key (user_id),
  constraint fk_totp_enrolments_user_id foreign key (user_id) references iam.users (user_id) on delete cascade
);
create index ix_totp_enrolments_created_at on iam.totp_enrolments (created_at);
create trigger trigger_totp_enrolments_immutable before update on iam.totp_enrolments
  for each row execute function platform.restrict_update();

revoke all on iam.totp_enrolments from public, calc_app, calc_readonly;
grant select, insert, delete on iam.totp_enrolments to calc_app;

alter table iam.totp_enrolments enable row level security;
alter table iam.totp_enrolments force row level security;
create policy policy_totp_enrolments_staff on iam.totp_enrolments for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system')) with check ((select platform.actor_kind()) in ('staff', 'system'));
create policy policy_totp_enrolments_self on iam.totp_enrolments for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()))
  with check ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()));
create policy policy_totp_enrolments_authentication_select on iam.totp_enrolments for select to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'authentication');

comment on table iam.totp_enrolments is 'Authenticator (TOTP) enrolments waiting for their first code, at most one per user. Confirming one moves its secret to iam.totp and deletes the row; the rest are purged an hour after creation.';
comment on column iam.totp_enrolments.user_id is 'Owner and primary key: one waiting enrolment per user.';
comment on column iam.totp_enrolments.secret_encrypted is 'TOTP shared secret encrypted with AES-GCM (key-version prefix). Secret; not granted to the read-only role.';
comment on column iam.totp_enrolments.created_at is 'UTC instant of enrolment start; set by the database. The enrolment is valid for one hour.';
comment on constraint pk_totp_enrolments on iam.totp_enrolments is 'One waiting enrolment per user.';
comment on constraint fk_totp_enrolments_user_id on iam.totp_enrolments is 'The owner is a user; the row goes with the user.';
comment on index iam.pk_totp_enrolments is 'Index that enforces constraint pk_totp_enrolments.';
comment on index iam.ix_totp_enrolments_created_at is 'Finds the enrolments past their hour for the purge.';
comment on trigger trigger_totp_enrolments_immutable on iam.totp_enrolments is 'Rejects every UPDATE: a new enrolment replaces the row.';
comment on policy policy_totp_enrolments_staff on iam.totp_enrolments is 'Row level security: staff and system actors reach every row; the module limits staff to their own.';
comment on policy policy_totp_enrolments_self on iam.totp_enrolments is 'Row level security: partner and agent actors reach their own row only.';
comment on policy policy_totp_enrolments_authentication_select on iam.totp_enrolments is 'Row level security: the authentication actor reads the secret to check a first code.';
select platform.comment_unlabelled_objects();
