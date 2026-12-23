-- IAM-10 privacy: DELETE /me anonymises the caller in the caller's own transaction (specs/16 "## IAM-10" behaviour 2;
-- doc 08 §4). The policies of 0010 let a partner or agent actor change only an active row of their own into an
-- active row, and reach iam.challenges not at all, so the anonymisation and the trigger of 0002 could not do their
-- work under the user's own actor:
--  * policy_users_self_anonymise: a partner or agent actor may turn their own invited or active row into an
--    anonymised one (the only status change a user makes on their own row);
--  * policy_challenges_anonymised_select and policy_challenges_anonymised_delete: any actor may see and delete
--    the open challenges of an anonymised user, so the trigger iam.users_on_status_change removes them whoever
--    anonymises the user. Both are needed: the trigger's DELETE reads user_id and consumed_at, so PostgreSQL
--    applies the SELECT policies to the rows as well, and 0010 gives iam.challenges to the authentication and
--    system actors only (staff are left out of its staff loop); without the SELECT policy the rows are
--    filtered out and nothing is deleted, without an error;
--  * policy_consents_authentication_select and policy_consents_authentication_insert: registration (IAM-05,
--    actor kind authentication) records the consent of the new user in its own transaction (behaviour 1);
--  * trigger_users_anonymised_totp_enrolments: a waiting TOTP enrolment (0030, split from iam.totp after 0002)
--    is authentication material too and goes with the TOTP row (confirm).
-- Staff and system actors reach every row of iam.users and iam.totp_enrolments (0010, 0030), not of
-- iam.challenges; calc_app already holds the column grants.

create policy policy_users_self_anonymise on iam.users for update to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()) and status in ('invited', 'active'))
  with check ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()) and status = 'anonymised');
comment on policy policy_users_self_anonymise on iam.users is 'Row level security: a partner or agent actor may anonymise their own invited or active row (DELETE /me); the new row must be anonymised.';

create policy policy_challenges_anonymised_select on iam.challenges for select to calc_app, calc_migrator
  using (consumed_at is null and user_id is not null
         and exists (select 1 from iam.users u where u.user_id = challenges.user_id and u.status = 'anonymised'));
comment on policy policy_challenges_anonymised_select on iam.challenges is 'Row level security: the open challenges of an anonymised user are visible to any actor, so the DELETE of the anonymisation trigger (which reads the rows) reaches them; they are gone when the transaction commits.';

create policy policy_challenges_anonymised_delete on iam.challenges for delete to calc_app, calc_migrator
  using (consumed_at is null and user_id is not null
         and exists (select 1 from iam.users u where u.user_id = challenges.user_id and u.status = 'anonymised'));
comment on policy policy_challenges_anonymised_delete on iam.challenges is 'Row level security: the open challenges of an anonymised user may be deleted by any actor, so anonymisation removes them in the same transaction.';

create policy policy_consents_authentication_select on iam.consents for select to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'authentication');
comment on policy policy_consents_authentication_select on iam.consents is 'Row level security: the authentication actor reads consents, so registration does not record a consent already in force twice.';

create policy policy_consents_authentication_insert on iam.consents for insert to calc_app, calc_migrator
  with check ((select platform.actor_kind()) = 'authentication');
comment on policy policy_consents_authentication_insert on iam.consents is 'Row level security: the authentication actor records the consent of a user who registers (IAM-10 behaviour 1).';

create function iam.users_delete_totp_enrolments() returns trigger language plpgsql as $$
begin
  delete from iam.totp_enrolments where user_id = new.user_id;
  return new;
end $$;
comment on function iam.users_delete_totp_enrolments() is 'Trigger function: when a user becomes anonymised, deletes their waiting TOTP enrolment.';

create trigger trigger_users_anonymised_totp_enrolments after update of status on iam.users
  for each row when (new.status = 'anonymised' and old.status is distinct from new.status)
  execute function iam.users_delete_totp_enrolments();
comment on trigger trigger_users_anonymised_totp_enrolments on iam.users is 'Deletes the waiting TOTP enrolment of a user who becomes anonymised.';
