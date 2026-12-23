-- 0007_policies.sql
-- Policies: 3 tables (policies.policyholders, policies.policies, policies.motor).
--
-- Override (a): policy numbers are unique per owner, not globally:
--   UNIQUE (partner_id, insurer_id, insurer_policy_number)
-- (insurer_id is included because a policy number is only meaningful per insurer; the
-- override's example omitted it.) Cross-partner duplicate detection is
-- policies.policy_number_taken_elsewhere(insurer_id, number, own_partner_id): SECURITY DEFINER,
-- boolean only, owned by calc_definer, EXECUTE for calc_app only (created in 0010). A partner inserting a number another
-- partner holds simply succeeds; no unique-violation error reveals another partner's row.
-- Defaults taken:
--  * policyholder must belong to the same partner (composite FK (partner_id, policyholder_id) to policyholders (partner_id, policyholder_id)).
--  * product: motor => NULL; health => individual|floater|personal_accident; non_motor => sfp|cpm|car|ear|wcec
--    (specs 04 / analysis; the five non-motor codes are kept as in the reference lists, meaning to be confirmed).
--    NULL allowed for health and non_motor (design: stubs).
--  * own damage + third party premium = net_premium_amount and "motor line_of_business <=> policies.motor row exists"
--    are enforced by DEFERRED constraint triggers (checked at COMMIT, so policy and detail insert together).
--  * policies.partner_id / created_by_user_id / created_at / insurer_id are frozen after insert.
--  * motor.vehicle_registration_number has no pattern CHECK (only trimmed, upper case, not empty), so the Bharat
--    series (for example 22BH1234AA) is accepted as it is (specs/11 section 3 M-9); the format is validated by the app.

create table policies.policyholders (
  policyholder_id uuid        not null default platform.uuid_v7(),
  partner_id      uuid        not null,
  full_name       text        not null,
  mobile_number   text        not null,
  email_address   text,
  postal_address  text,
  anonymised_at   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint pk_policyholders primary key (policyholder_id),
  constraint fk_policyholders_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint uq_policyholders_partner_id_mobile_number unique (partner_id, mobile_number),
  constraint uq_policyholders_partner_id_policyholder_id unique (partner_id, policyholder_id),
  constraint ck_policyholders_mobile_number check (
    (anonymised_at is null and mobile_number ~ '^\+[1-9][0-9]{7,14}$') or (anonymised_at is not null and mobile_number = 'anonymised:' || policyholder_id::text)),
  constraint ck_policyholders_full_name check (btrim(full_name) <> '')
);
create trigger trigger_policyholders_freeze before update on policies.policyholders
  for each row execute function platform.freeze_columns('policyholder_id', 'partner_id', 'created_at');
create trigger trigger_policyholders_updated_at before update on policies.policyholders
  for each row execute function platform.set_updated_at();
create trigger trigger_policyholders_no_delete before delete on policies.policyholders
  for each row execute function platform.forbid_delete();

create table policies.policies (
  policy_id             uuid          not null default platform.uuid_v7(),
  insurer_id            uuid          not null,
  insurer_policy_number text          not null,
  partner_id            uuid          not null,
  policyholder_id       uuid          not null,
  line_of_business      text          not null,
  product               text,
  net_premium_amount    numeric(12,2) not null,
  payment_type          text          not null,
  policy_start_on       date          not null,
  policy_end_on         date          not null,
  issued_on             date,
  reporting_on          date          generated always as (coalesce(issued_on, policy_start_on)) stored,
  status                text          not null default 'booked',
  cancelled_on          date,
  source_quote_id       uuid,
  sum_insured_amount    numeric(12,2),
  created_by_user_id    uuid          not null,
  created_at            timestamptz   not null default now(),
  updated_at            timestamptz   not null default now(),
  constraint pk_policies primary key (policy_id),
  constraint fk_policies_insurer_id foreign key (insurer_id) references catalog.insurers (insurer_id) on delete restrict,
  constraint fk_policies_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint fk_policies_partner_id_policyholder_id foreign key (partner_id, policyholder_id) references policies.policyholders (partner_id, policyholder_id) on delete restrict,
  constraint fk_policies_source_quote_id foreign key (source_quote_id) references quotes.quotes (quote_id) on delete restrict,
  constraint fk_policies_created_by_user_id foreign key (created_by_user_id) references iam.users (user_id) on delete restrict,
  constraint uq_policies_partner_id_policy_id unique (partner_id, policy_id),
  constraint uq_policies_partner_id_insurer_id_insurer_policy_number unique (partner_id, insurer_id, insurer_policy_number),
  constraint ck_policies_insurer_policy_number_format check (insurer_policy_number = upper(btrim(insurer_policy_number)) and insurer_policy_number <> ''),
  constraint ck_policies_line_of_business check (line_of_business in ('motor', 'health', 'non_motor')),
  constraint ck_policies_product check (
    (line_of_business = 'motor' and product is null)
    or (line_of_business = 'health' and (product is null or product in ('individual', 'floater', 'personal_accident')))
    or (line_of_business = 'non_motor' and (product is null or product in ('sfp', 'cpm', 'car', 'ear', 'wcec')))),
  constraint ck_policies_net_premium_amount check (net_premium_amount >= 0),
  constraint ck_policies_sum_insured_amount check (sum_insured_amount is null or sum_insured_amount >= 0),
  constraint ck_policies_payment_type check (payment_type in ('online', 'cut_and_pay')),
  constraint ck_policies_period check (policy_end_on > policy_start_on),
  constraint ck_policies_status check (status in ('booked', 'cancelled')),
  constraint ck_policies_cancelled check ((status = 'cancelled') = (cancelled_on is not null))
);
create index ix_policies_insurer_id on policies.policies (insurer_id);
create index ix_policies_partner_id_policyholder_id on policies.policies (partner_id, policyholder_id);
create index ix_policies_source_quote_id on policies.policies (source_quote_id);
create index ix_policies_created_by_user_id on policies.policies (created_by_user_id);
create index ix_policies_partner_id_reporting_on on policies.policies (partner_id, reporting_on);
create trigger trigger_policies_freeze before update on policies.policies
  for each row execute function platform.freeze_columns('policy_id', 'insurer_id', 'partner_id', 'created_by_user_id', 'created_at');
create trigger trigger_policies_updated_at before update on policies.policies
  for each row execute function platform.set_updated_at();
create trigger trigger_policies_no_delete before delete on policies.policies
  for each row execute function platform.forbid_delete();

create table policies.motor (
  policy_id                   uuid          not null,
  cover_type                  text          not null,
  vehicle_class_code          text          not null,
  vehicle_subtype             text,
  fuel_type                   text          not null,
  vehicle_registration_number text          not null,
  vehicle_make                text          not null,
  vehicle_model               text          not null,
  seat_count                  smallint      not null,
  engine_capacity_cc          integer,
  own_damage_premium_amount   numeric(12,2) not null,
  third_party_premium_amount  numeric(12,2) not null,
  created_at                  timestamptz   not null default now(),
  updated_at                  timestamptz   not null default now(),
  constraint pk_motor primary key (policy_id),
  constraint fk_motor_policy_id foreign key (policy_id) references policies.policies (policy_id) on delete cascade,
  constraint fk_motor_vehicle_class_code foreign key (vehicle_class_code) references catalog.vehicle_classes (vehicle_class_code) on delete restrict,
  constraint ck_motor_cover_type check (cover_type in ('comprehensive', 'liability_only', 'own_damage_only')),
  constraint ck_motor_fuel_type check (fuel_type in ('petrol', 'diesel', 'cng_lpg', 'electric')),
  constraint ck_motor_vehicle_registration_number check (vehicle_registration_number = upper(btrim(vehicle_registration_number)) and vehicle_registration_number <> ''),
  constraint ck_motor_seat_count check (seat_count > 0),
  constraint ck_motor_engine_capacity_cc check (engine_capacity_cc is null or engine_capacity_cc > 0),
  constraint ck_motor_premium_amounts check (own_damage_premium_amount >= 0 and third_party_premium_amount >= 0),
  constraint ck_motor_liability_only check (cover_type <> 'liability_only' or own_damage_premium_amount = 0),
  constraint ck_motor_own_damage_only check (cover_type <> 'own_damage_only' or third_party_premium_amount = 0)
);
create index ix_motor_vehicle_class_code on policies.motor (vehicle_class_code);
create trigger trigger_motor_freeze before update on policies.motor
  for each row execute function platform.freeze_columns('policy_id', 'created_at');
create trigger trigger_motor_updated_at before update on policies.motor
  for each row execute function platform.set_updated_at();

create function policies.assert_motor_consistent() returns trigger language plpgsql as $$
declare
  checked_policy_id uuid;
  found_policy record;
begin
  if tg_table_name = 'policies' then
    checked_policy_id := new.policy_id;
  elsif tg_op = 'DELETE' then
    checked_policy_id := old.policy_id;
  else
    checked_policy_id := new.policy_id;
  end if;
  select p.line_of_business, p.net_premium_amount, m.policy_id as motor_policy_id,
         m.own_damage_premium_amount + m.third_party_premium_amount as motor_total_amount
    into found_policy
    from policies.policies p
    left join policies.motor m on m.policy_id = p.policy_id
   where p.policy_id = checked_policy_id;
  if not found then
    return null;  -- policy itself gone
  end if;
  if found_policy.line_of_business = 'motor' and found_policy.motor_policy_id is null then
    raise exception 'motor policy % has no policies.motor row', checked_policy_id using errcode = 'check_violation';
  elsif found_policy.line_of_business <> 'motor' and found_policy.motor_policy_id is not null then
    raise exception 'non-motor policy % must not have a policies.motor row', checked_policy_id using errcode = 'check_violation';
  elsif found_policy.line_of_business = 'motor' and found_policy.motor_total_amount <> found_policy.net_premium_amount then
    raise exception 'policy %: own_damage_premium_amount + third_party_premium_amount (%) <> net_premium_amount (%)', checked_policy_id, found_policy.motor_total_amount, found_policy.net_premium_amount
      using errcode = 'check_violation';
  end if;
  return null;
end $$;
create constraint trigger constraint_trigger_policies_motor_consistent after insert or update of net_premium_amount, line_of_business on policies.policies
  deferrable initially deferred for each row execute function policies.assert_motor_consistent();
create constraint trigger constraint_trigger_motor_consistent after insert or update of own_damage_premium_amount, third_party_premium_amount or delete on policies.motor
  deferrable initially deferred for each row execute function policies.assert_motor_consistent();

-- ================================================================ comments
comment on table policies.policyholders is 'People insured under a partner''s policies (PII): one row per partner and mobile number. Admin-editable by the owning partner and staff; never deleted, anonymised in place (values replaced, mobile becomes anonymised:<id>). Written by partners (own rows) and staff.';
comment on column policies.policyholders.policyholder_id is 'Primary key, UUID v7. Immutable.';
comment on column policies.policyholders.partner_id is 'Partner who owns the policyholder; immutable. Policies must use a policyholder of the same partner (composite foreign key).';
comment on column policies.policyholders.full_name is 'Policyholder full name, free text, never empty; PII. Replaced when anonymised.';
comment on column policies.policyholders.mobile_number is 'Mobile number in E.164 format, unique per partner; PII. Becomes anonymised:<policyholder_id> when anonymised.';
comment on column policies.policyholders.email_address is 'E-mail address, free text; PII. NULL when not provided.';
comment on column policies.policyholders.postal_address is 'Postal address, free text; PII. NULL when not provided.';
comment on column policies.policyholders.anonymised_at is 'UTC instant the personal data was replaced. NULL means the data is intact.';
comment on column policies.policyholders.created_at is 'UTC instant the row was created; set by the database, immutable.';
comment on column policies.policyholders.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on table policies.policies is 'Booked insurance policy of any line of business: insurer, partner, policyholder, premium, dates and status. Admin-editable by the owning partner and staff while keeping an audit trail; never deleted (cancelled by status). Motor policies must have a policies.motor detail row whose premium parts add up to net_premium_amount (checked at commit).';
comment on column policies.policies.policy_id is 'Primary key, UUID v7. Immutable.';
comment on column policies.policies.insurer_id is 'Insurer that issued the policy; immutable.';
comment on column policies.policies.insurer_policy_number is 'Policy number assigned by the insurer, stored trimmed and upper case; unique per partner and insurer (not globally, so another partner''s number is never revealed).';
comment on column policies.policies.partner_id is 'Partner who booked the policy; immutable; row level security scopes access to it.';
comment on column policies.policies.policyholder_id is 'Policyholder insured by the policy; must belong to the same partner.';
comment on column policies.policies.line_of_business is 'Line of business. Allowed values: motor, health, non_motor.';
comment on column policies.policies.product is 'Product within the line. NULL for motor; health: individual, floater, personal_accident; non_motor: sfp, cpm, car, ear, wcec (codes kept from the reference lists, meaning to be confirmed). NULL is allowed for health and non_motor (stub).';
comment on column policies.policies.net_premium_amount is 'Premium before GST in INR, numeric(12,2), zero or more; the basis of gross written premium reports. For motor equals own plus third party premium.';
comment on column policies.policies.payment_type is 'How the premium was settled. Allowed values: online, cut_and_pay (cut-n-pay: the partner keeps the commission out of collected premium, so no payout is made).';
comment on column policies.policies.policy_start_on is 'First day of cover (ISO date, IST business date).';
comment on column policies.policies.policy_end_on is 'Last day of cover (ISO date); must be after policy_start_on.';
comment on column policies.policies.issued_on is 'Date the insurer issued the policy (ISO date). NULL when not recorded; reporting then uses policy_start_on.';
comment on column policies.policies.reporting_on is 'Generated date used for reports and commission periods: issued_on if present, otherwise policy_start_on.';
comment on column policies.policies.status is 'Allowed values: booked, cancelled. cancelled requires cancelled_on.';
comment on column policies.policies.cancelled_on is 'Date the policy was cancelled (ISO date). NULL exactly when status is booked.';
comment on column policies.policies.source_quote_id is 'Quote the policy was booked from, when it came from the calculator. NULL for policies booked without a quote.';
comment on column policies.policies.sum_insured_amount is 'Sum insured in INR, numeric(12,2). NULL when not recorded.';
comment on column policies.policies.created_by_user_id is 'User who booked the policy; immutable.';
comment on column policies.policies.created_at is 'UTC instant the row was created; set by the database, immutable.';
comment on column policies.policies.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on table policies.motor is 'Motor detail of a policy (cover, vehicle, own damage and third party premium split); exactly one row for each policy whose line_of_business is motor and none otherwise (enforced at commit). Admin-editable with the policy; deleted only with the policy. Written by partners (own rows) and staff.';
comment on column policies.motor.policy_id is 'Policy the detail belongs to; primary key; deleted with the policy.';
comment on column policies.motor.cover_type is 'Package booked. Allowed values: comprehensive, liability_only (third party only, own damage premium must be 0; booking term SATP), own_damage_only (stand-alone own damage, third party premium must be 0; booking term SAOD).';
comment on column policies.motor.vehicle_class_code is 'Vehicle class of the insured vehicle, from catalog.vehicle_classes.';
comment on column policies.motor.vehicle_subtype is 'Finer vehicle distinction validated by the app (for example school bus, scooter or bike, tractor with or without trailer). NULL when not applicable.';
comment on column policies.motor.fuel_type is 'Fuel of the vehicle. Allowed values: petrol, diesel, cng_lpg (compressed natural gas or liquefied petroleum gas), electric. Mapped by the engine to the tariff powertrain.';
comment on column policies.motor.vehicle_registration_number is 'Vehicle registration number, stored trimmed and upper case without spaces; never empty. Kept un-anonymised; not granted to the read-only role.';
comment on column policies.motor.vehicle_make is 'Manufacturer of the vehicle, free text.';
comment on column policies.motor.vehicle_model is 'Model of the vehicle, free text.';
comment on column policies.motor.seat_count is 'Number of seats of the vehicle, above 0.';
comment on column policies.motor.engine_capacity_cc is 'Engine capacity in cubic centimetres (cc), above 0. NULL when not recorded.';
comment on column policies.motor.own_damage_premium_amount is 'Own damage part of the net premium in INR, numeric(12,2), zero or more.';
comment on column policies.motor.third_party_premium_amount is 'Third party part of the net premium in INR, numeric(12,2), zero or more.';
comment on column policies.motor.created_at is 'UTC instant the row was created; set by the database, immutable.';
comment on column policies.motor.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on function policies.assert_motor_consistent() is 'Deferred constraint trigger function: a motor policy has exactly one policies.motor row, a non-motor policy has none, and own damage plus third party premium equals net_premium_amount.';
comment on trigger constraint_trigger_policies_motor_consistent on policies.policies is 'Deferred (checked at COMMIT) so a policy and its motor row can be inserted together; verifies the motor detail row and premium split.';
comment on trigger constraint_trigger_motor_consistent on policies.motor is 'Deferred (checked at COMMIT); verifies the policy has this motor row and that the premium split equals net_premium_amount.';
comment on constraint uq_policies_partner_id_insurer_id_insurer_policy_number on policies.policies is 'Business rule: an insurer policy number is unique per partner and insurer; cross-partner duplicates are found with policies.policy_number_taken_elsewhere() so no duplicate-key error reveals another partner''s data.';
comment on constraint fk_policies_partner_id_policyholder_id on policies.policies is 'Business rule: a policy may only reference a policyholder of its own partner (composite foreign key).';
comment on constraint ck_policies_product on policies.policies is 'Business rule: product is NULL for motor, individual/floater/personal_accident for health, sfp/cpm/car/ear/wcec for non_motor.';
comment on constraint ck_policies_period on policies.policies is 'Business rule: the cover ends after it starts.';
comment on constraint ck_policies_cancelled on policies.policies is 'Business rule: a policy is cancelled exactly when it has a cancellation date.';
comment on constraint ck_motor_liability_only on policies.motor is 'Business rule: a liability-only package carries no own damage premium.';
comment on constraint ck_motor_own_damage_only on policies.motor is 'Business rule: a stand-alone own damage package carries no third party premium.';

select platform.comment_unlabelled_objects();
