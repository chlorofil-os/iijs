-- POL-05: what became of a policy that ends: a link from the policy that renews it, what was decided about it, and one view that
-- says in which state each policy is, read by the list, the reminders and the report alike.
alter table policies.policies add column renewal_of_policy_id uuid,
  add constraint fk_policies_partner_id_renewal_of_policy_id foreign key (partner_id, renewal_of_policy_id) references policies.policies (partner_id, policy_id) on delete restrict,
  add constraint ck_policies_renewal_of_other check (renewal_of_policy_id <> policy_id);
create unique index uq_policies_renewal_of_policy_id on policies.policies (renewal_of_policy_id) where renewal_of_policy_id is not null and status = 'booked';
create index ix_policies_partner_id_policy_end_on on policies.policies (partner_id, policy_end_on);
create index ix_policies_policy_end_on on policies.policies (policy_end_on, policy_id) where status = 'booked';
create index ix_motor_vehicle_registration_number on policies.motor (vehicle_registration_number);
comment on column policies.policies.renewal_of_policy_id is 'The policy of the same partner that this one renews. NULL for new business and for renewals booked without the link. Set when booked, never changed.';
comment on constraint fk_policies_partner_id_renewal_of_policy_id on policies.policies is 'A policy renews one of the same partner only.';
comment on constraint ck_policies_renewal_of_other on policies.policies is 'A policy does not renew itself.';
comment on index policies.uq_policies_renewal_of_policy_id is 'A policy is renewed by one booked policy; a cancelled renewal frees it.';

create table policies.renewals (
  policy_id        uuid        not null,
  partner_id       uuid        not null,
  quote_id         uuid,
  lost_reason      text,
  lost_note        text,
  lost_at          timestamptz,
  lost_by_user_id  uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint pk_renewals primary key (policy_id),
  constraint fk_renewals_partner_id_policy_id foreign key (partner_id, policy_id) references policies.policies (partner_id, policy_id) on delete restrict,
  constraint fk_renewals_quote_id foreign key (quote_id) references quotes.quotes (quote_id) on delete restrict,
  constraint fk_renewals_lost_by_user_id foreign key (lost_by_user_id) references iam.users (user_id) on delete restrict,
  constraint ck_renewals_lost_reason check (lost_reason is null or lost_reason = any (array['price', 'other_agent', 'insurer_direct', 'vehicle_sold', 'not_reachable', 'other'])),
  constraint ck_renewals_lost check ((lost_reason is null) = (lost_at is null) and (lost_reason is null) = (lost_by_user_id is null) and (lost_reason is not null or lost_note is null)),
  constraint ck_renewals_lost_note check (lost_note is null or char_length(lost_note) between 1 and 500)
);
create index ix_renewals_partner_id on policies.renewals (partner_id);
create index ix_renewals_quote_id on policies.renewals (quote_id);
create index ix_renewals_lost_by_user_id on policies.renewals (lost_by_user_id);
create trigger trigger_renewals_freeze before update on policies.renewals for each row execute function platform.freeze_columns('policy_id', 'partner_id', 'created_at');
create trigger trigger_renewals_updated_at before update on policies.renewals for each row execute function platform.set_updated_at();
create trigger trigger_renewals_no_delete before delete on policies.renewals for each row execute function platform.forbid_delete();
alter table policies.renewals enable row level security;
alter table policies.renewals force row level security;
grant select, insert, update (quote_id, lost_reason, lost_note, lost_at, lost_by_user_id) on policies.renewals to calc_app;
grant select on policies.renewals to calc_readonly;
create policy policy_renewals_staff on policies.renewals for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system')) with check ((select platform.actor_kind()) in ('staff', 'system'));
create policy policy_renewals_own on policies.renewals for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()))
  with check ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_renewals_readonly on policies.renewals for select to calc_readonly using (true);
comment on table policies.renewals is 'What was decided about the renewal of a policy: the quote made for it, or why the customer did not renew. No row means that nothing happened yet.';
comment on column policies.renewals.policy_id is 'The policy that ends. Primary key.';
comment on column policies.renewals.partner_id is 'Partner of that policy, repeated for row level security.';
comment on column policies.renewals.quote_id is 'The latest quote made for the renewal. NULL when none was.';
comment on column policies.renewals.lost_reason is 'Why the customer did not renew. Allowed values: price, other_agent, insurer_direct, vehicle_sold, not_reachable, other. NULL while the renewal is open.';
comment on column policies.renewals.lost_note is 'Note to the reason, free text. Required by the application for the reason other.';
comment on column policies.renewals.lost_at is 'UTC instant the renewal was given up. Set together with lost_reason.';
comment on column policies.renewals.lost_by_user_id is 'The user who gave the reason.';
comment on column policies.renewals.created_at is 'UTC instant of the first decision; set by the database.';
comment on column policies.renewals.updated_at is 'UTC instant of the last change; set by the database.';
comment on policy policy_renewals_staff on policies.renewals is 'Staff and the system reach every renewal.';
comment on policy policy_renewals_own on policies.renewals is 'A partner reaches the renewals of its own policies.';
comment on policy policy_renewals_readonly on policies.renewals is 'The read-only role reads every renewal.';

create view policies.renewal_states with (security_invoker = true) as
select p.policy_id, p.partner_id, p.policy_end_on, n.policy_id as renewed_by_policy_id, r.quote_id, r.lost_reason, r.lost_note,
  case when n.policy_id is not null then 'renewed' when r.lost_reason is not null then 'lost' when r.quote_id is not null then 'quoted' else 'due' end as state
from policies.policies p
left join policies.motor m on m.policy_id = p.policy_id
left join policies.renewals r on r.policy_id = p.policy_id
left join lateral (
  select x.policy_id from policies.policies x left join policies.motor y on y.policy_id = x.policy_id
   where x.partner_id = p.partner_id and x.status = 'booked' and x.policy_id <> p.policy_id
     and (x.renewal_of_policy_id = p.policy_id
          or (x.renewal_of_policy_id is null and y.vehicle_registration_number = m.vehicle_registration_number
              and x.policy_start_on > p.policy_start_on and x.policy_start_on between p.policy_end_on - 60 and p.policy_end_on + 90))
   order by (x.renewal_of_policy_id = p.policy_id) desc nulls last, x.policy_start_on limit 1) n on true
where p.status = 'booked';
grant select on policies.renewal_states to calc_app, calc_readonly;
comment on view policies.renewal_states is 'The state of the renewal of every booked policy: due, quoted, renewed or lost. Renewed also covers a later policy of the same partner for the same vehicle that starts within 60 days before and 90 days after the end, since imported policies carry no link.';
comment on column policies.renewal_states.policy_id is 'The policy that ends.';
comment on column policies.renewal_states.partner_id is 'Its partner.';
comment on column policies.renewal_states.policy_end_on is 'Its last day.';
comment on column policies.renewal_states.renewed_by_policy_id is 'The booked policy that renews it. NULL when none does.';
comment on column policies.renewal_states.quote_id is 'The latest quote made for the renewal.';
comment on column policies.renewal_states.lost_reason is 'Why the customer did not renew, when the renewal was given up.';
comment on column policies.renewal_states.lost_note is 'Note to that reason.';
comment on column policies.renewal_states.state is 'One of due, quoted, renewed, lost. A renewed policy counts as renewed whatever was noted before.';
select platform.comment_unlabelled_objects();
