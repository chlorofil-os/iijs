-- 0008_commission_payouts.sql
-- Commission and payouts: 5 tables (rules, entries, batches,
-- items, tax_rates).
--
-- Composite FK (partner_id, policy_id) -> policies (partner_id, policy_id), MATCH SIMPLE (specs/05).
-- Override (a) applied (differs from specs/05 11.4, which keeps these global): batches.utr and invoice_number are unique PER PARTNER
-- (partner_id, utr) / (partner_id, invoice_number), not global; a global UNIQUE
-- would let a partner probe another partner's bank references through the error.
-- Defaults taken:
--  * rules: motor-only dimensions (vehicle_class_code, vehicle_subtype, fuel_type, cover_type,
--    engine_capacity_cc_range, seat_count_range, vehicle_make) require line_of_business = 'motor'. approved_by_user_id and approved_at are set
--    together. The only legal UPDATEs are approval (once) and closing valid_during.
--    The series exclusion is NOT conditional on approval, so a draft version cannot overlap
--    an approved one of the same series.
--  * entries: kind accrual/no_rule carry non-negative GST/TDS components; a
--    reversal must target an accrual or adjustment of the same partner and policy.
--  * batches: transition map draft -> approved|cancelled; approved -> paid|failed|
--    cancelled; paid -> reconciled|reversed; reconciled -> reversed; failed -> cancelled.
--    On draft -> approved the trigger checks total_payable_amount = sum(entries' payable_amount) and
--    that the batch is not empty. After leaving draft, total_payable_amount, approved_by_user_id and the
--    invoice columns are frozen. paid/reconciled additionally need utr and paid_on. Once a batch is paid, reconciled,
--    reversed or failed its paid_amount, utr, paid_on and payment_mode are frozen too. An approved batch always has an invoice.
--    payment_mode is free lowercase text (design lists no values).
--  * items.batch_id FK is RESTRICT (a draft batch is emptied before deletion).
--  * tax_rates.pan_status takes '-' (n/a), valid, invalid, missing.
--  * entries.gst_rate_percent snapshots the GST rate applied (required for accrual and adjustment, optional for
--    no_rule and reversal). A reversal is the exact negation of its target's commission, GST and TDS amounts and
--    has the same settlement method. GST is either IGST alone or CGST and SGST (equality of the two is not enforced).
--  * entries.posted_on is the TDS date (date of credit) and the generated tax_year its bucket; commission_period_on and
--    financial_year stay the business period (specs/04 section 4, specs/11 section 3 M-1). posted_on has no default:
--    the app passes the IST posting date.
--  * batches.invoice_number is at most 16 characters (CGST Rule 46, specs/11 section 3 M-8); the allowed characters
--    are checked by the app when it formats the number (specs/16 AP-12), not here.
--  * Not modelled (design): idempotency keys on entries; TDS challan tracking.

create table commission.rules (
  rule_id                         uuid          not null default platform.uuid_v7(),
  rule_series_id                  uuid          not null,
  valid_during                    daterange     not null,
  partner_id                      uuid,
  partner_type                    text,
  insurer_id                      uuid,
  line_of_business                text          not null,
  vehicle_class_code              text,
  vehicle_subtype                 text,
  fuel_type                       text,
  cover_type                      text,
  engine_capacity_cc_range        int4range,
  seat_count_range                int4range,
  vehicle_make                    text,
  commission_basis                text          not null,
  own_damage_commission_percent   numeric(7,3)  not null default 0,
  third_party_commission_percent  numeric(7,3)  not null default 0,
  net_premium_commission_percent  numeric(7,3)  not null default 0,
  flat_commission_amount          numeric(12,2) not null default 0,
  priority                        smallint      not null default 0,
  created_by_user_id              uuid          not null,
  approved_by_user_id             uuid,
  approved_at                     timestamptz,
  created_at                      timestamptz   not null default now(),
  scope_rank                      smallint      generated always as (case when partner_id is not null then 3
                                    when partner_type is not null then 2 else 1 end) stored,
  specificity_count               smallint      generated always as ((insurer_id is not null)::int + (vehicle_class_code is not null)::int
                                    + (vehicle_subtype is not null)::int + (fuel_type is not null)::int + (cover_type is not null)::int
                                    + (engine_capacity_cc_range is not null)::int + (seat_count_range is not null)::int + (vehicle_make is not null)::int) stored,
  constraint pk_rules primary key (rule_id),
  constraint fk_rules_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint fk_rules_insurer_id foreign key (insurer_id) references catalog.insurers (insurer_id) on delete restrict,
  constraint fk_rules_vehicle_class_code foreign key (vehicle_class_code) references catalog.vehicle_classes (vehicle_class_code) on delete restrict,
  constraint fk_rules_created_by_user_id foreign key (created_by_user_id) references iam.users (user_id) on delete restrict,
  constraint fk_rules_approved_by_user_id foreign key (approved_by_user_id) references iam.users (user_id) on delete restrict,
  constraint ex_rules_series_no_overlap exclude using gist (rule_series_id with =, valid_during with &&),
  constraint ck_rules_valid_during check (not isempty(valid_during) and not lower_inf(valid_during)),
  constraint ck_rules_line_of_business check (line_of_business in ('motor', 'health', 'non_motor')),
  constraint ck_rules_partner_type check (partner_type is null or partner_type in ('sales_person', 'dealer', 'advisor')),
  constraint ck_rules_fuel_type check (fuel_type is null or fuel_type in ('petrol', 'diesel', 'cng_lpg', 'electric')),
  constraint ck_rules_cover_type check (cover_type is null or cover_type in ('comprehensive', 'liability_only', 'own_damage_only')),
  constraint ck_rules_ranges check ((engine_capacity_cc_range is null or not isempty(engine_capacity_cc_range)) and (seat_count_range is null or not isempty(seat_count_range))),
  constraint ck_rules_motor_dimensions check (line_of_business = 'motor' or (vehicle_class_code is null and vehicle_subtype is null and fuel_type is null
    and cover_type is null and engine_capacity_cc_range is null and seat_count_range is null and vehicle_make is null)),
  constraint ck_rules_commission_basis check ((commission_basis = 'own_damage_third_party' and line_of_business = 'motor' and net_premium_commission_percent = 0)
    or (commission_basis = 'net_premium' and own_damage_commission_percent = 0 and third_party_commission_percent = 0)),
  constraint ck_rules_percents check (own_damage_commission_percent between 0 and 100 and third_party_commission_percent between 0 and 100 and net_premium_commission_percent between 0 and 100),
  constraint ck_rules_flat_commission_amount check (flat_commission_amount >= 0),
  constraint ck_rules_scope check (partner_id is null or partner_type is null),
  constraint ck_rules_maker_not_checker check (approved_by_user_id is null or approved_by_user_id <> created_by_user_id),
  constraint ck_rules_approval_pair check ((approved_by_user_id is null) = (approved_at is null))
);
create index ix_rules_partner_id on commission.rules (partner_id);
create index ix_rules_insurer_id on commission.rules (insurer_id);
create index ix_rules_vehicle_class_code on commission.rules (vehicle_class_code);
create index ix_rules_created_by_user_id on commission.rules (created_by_user_id);
create index ix_rules_approved_by_user_id on commission.rules (approved_by_user_id);
create index ix_rules_resolution_order on commission.rules (line_of_business, scope_rank desc, specificity_count desc, priority desc, rule_id desc)
  where approved_at is not null;
create trigger trigger_rules_close_only before update on commission.rules
  for each row execute function platform.allow_close_only();
create trigger trigger_rules_no_delete before delete on commission.rules
  for each row execute function platform.forbid_delete();

create table commission.entries (
  entry_id                    uuid          not null default platform.uuid_v7(),
  partner_id                  uuid          not null,
  policy_id                   uuid,
  entry_kind                  text          not null,
  reversed_entry_id           uuid,
  rule_id                     uuid,
  settlement_method           text          not null default 'payout',
  commission_period_on        date          not null,
  financial_year              text          not null generated always as (platform.financial_year(commission_period_on)) stored,
  posted_on                   date          not null,
  tax_year                    text          not null generated always as (platform.financial_year(posted_on)) stored,
  own_damage_base_amount      numeric(12,2) not null,
  third_party_base_amount     numeric(12,2) not null,
  net_premium_base_amount     numeric(12,2) not null,
  commission_amount           numeric(12,2) not null,
  cgst_amount                 numeric(12,2) not null default 0,
  sgst_amount                 numeric(12,2) not null default 0,
  igst_amount                 numeric(12,2) not null default 0,
  gst_rate_percent            numeric(7,3),
  tds_section                 text,
  tds_rate_percent            numeric(7,3)  not null default 0,
  tds_base_amount             numeric(12,2) not null default 0,
  tds_amount                  numeric(12,2) not null default 0,
  tds_cumulative_before_amount numeric(12,2) not null default 0,
  payable_amount              numeric(12,2) not null,
  entry_reason                text,
  created_by_user_id          uuid,
  created_at                  timestamptz   not null default now(),
  constraint pk_entries primary key (entry_id),
  constraint fk_entries_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint fk_entries_partner_id_policy_id foreign key (partner_id, policy_id) references policies.policies (partner_id, policy_id) on delete restrict,
  constraint fk_entries_reversed_entry_id foreign key (reversed_entry_id) references commission.entries (entry_id) on delete restrict,
  constraint fk_entries_rule_id foreign key (rule_id) references commission.rules (rule_id) on delete restrict,
  constraint fk_entries_created_by_user_id foreign key (created_by_user_id) references iam.users (user_id) on delete restrict,
  constraint uq_entries_reversed_entry_id unique (reversed_entry_id),
  constraint ck_entries_entry_kind check (entry_kind in ('accrual', 'no_rule', 'reversal', 'adjustment')),
  constraint ck_entries_settlement_method check (settlement_method in ('payout', 'cut_and_pay')),
  constraint ck_entries_tds_rate_percent check (tds_rate_percent between 0 and 100),
  constraint ck_entries_gst_rate_percent check (gst_rate_percent between 0 and 100),
  constraint ck_entries_gst_rate_required check (entry_kind in ('no_rule', 'reversal') or gst_rate_percent is not null),
  constraint ck_entries_gst_split check (igst_amount = 0 or (cgst_amount = 0 and sgst_amount = 0)),
  constraint ck_entries_tds_section check (tds_amount <= 0 or tds_section is not null),
  constraint ck_entries_payable_amount check (payable_amount = commission_amount + cgst_amount + sgst_amount + igst_amount - tds_amount),
  constraint ck_entries_shape check (
    (entry_kind in ('accrual', 'no_rule') and policy_id is not null and reversed_entry_id is null and commission_amount >= 0)
    or (entry_kind = 'reversal' and reversed_entry_id is not null and commission_amount <= 0)
    or (entry_kind = 'adjustment' and entry_reason is not null and created_by_user_id is not null)),
  constraint ck_entries_no_rule_shape check (entry_kind <> 'no_rule' or (rule_id is null and commission_amount = 0)),
  constraint ck_entries_accrual_rule check (entry_kind <> 'accrual' or rule_id is not null),
  constraint ck_entries_non_negative_components check (entry_kind not in ('accrual', 'no_rule')
    or (cgst_amount >= 0 and sgst_amount >= 0 and igst_amount >= 0 and tds_amount >= 0 and tds_base_amount >= 0 and tds_cumulative_before_amount >= 0))
);
create index ix_entries_partner_id_commission_period_on on commission.entries (partner_id, commission_period_on);
create index ix_entries_partner_id_tax_year on commission.entries (partner_id, tax_year);
create index ix_entries_policy_id on commission.entries (policy_id);
create index ix_entries_partner_id_policy_id on commission.entries (partner_id, policy_id);
create index ix_entries_rule_id on commission.entries (rule_id);
create index ix_entries_created_by_user_id on commission.entries (created_by_user_id);

create function commission.entries_check_reversal() returns trigger language plpgsql as $$
declare target record;
begin
  if new.entry_kind = 'reversal' then
    select partner_id, policy_id, entry_kind, settlement_method, commission_amount, cgst_amount, sgst_amount, igst_amount, tds_amount
      into target from commission.entries where entry_id = new.reversed_entry_id;
    if not found or target.partner_id <> new.partner_id or target.entry_kind not in ('accrual', 'adjustment')
       or target.policy_id is distinct from new.policy_id then
      raise exception 'reversal must target an accrual or adjustment of the same partner and policy'
        using errcode = 'check_violation';
    end if;
    if new.settlement_method <> target.settlement_method then
      raise exception 'reversal must have the settlement method of the entry it reverses (%)', target.settlement_method
        using errcode = 'check_violation';
    end if;
    if new.commission_amount <> -target.commission_amount or new.cgst_amount <> -target.cgst_amount
       or new.sgst_amount <> -target.sgst_amount or new.igst_amount <> -target.igst_amount
       or new.tds_amount <> -target.tds_amount then
      raise exception 'reversal commission, GST and TDS amounts must be the exact negation of the entry it reverses'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
create trigger trigger_entries_reversal before insert on commission.entries
  for each row execute function commission.entries_check_reversal();
create trigger trigger_entries_immutable before update or delete on commission.entries
  for each row execute function platform.forbid_mutation();
create trigger trigger_entries_no_truncate before truncate on commission.entries
  for each statement execute function platform.forbid_truncate();

create table commission.batches (
  batch_id             uuid          not null default platform.uuid_v7(),
  partner_id           uuid          not null,
  period_start_on      date          not null,
  period_end_on        date          not null,
  status               text          not null default 'draft',
  created_by_user_id   uuid          not null,
  approved_by_user_id  uuid,
  total_payable_amount numeric(12,2) not null default 0,
  paid_amount          numeric(12,2),
  payment_mode         text,
  utr                  text,
  paid_on              date,
  invoice_number       text,
  invoice_financial_year text,
  invoice_snapshot     jsonb,
  created_at           timestamptz   not null default now(),
  updated_at           timestamptz   not null default now(),
  constraint pk_batches primary key (batch_id),
  constraint fk_batches_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint fk_batches_created_by_user_id foreign key (created_by_user_id) references iam.users (user_id) on delete restrict,
  constraint fk_batches_approved_by_user_id foreign key (approved_by_user_id) references iam.users (user_id) on delete restrict,
  constraint uq_batches_partner_id_utr unique (partner_id, utr),
  constraint uq_batches_partner_id_invoice_number unique (partner_id, invoice_number),
  constraint ck_batches_status check (status in ('draft', 'approved', 'paid', 'reconciled', 'failed', 'reversed', 'cancelled')),
  constraint ck_batches_period check (period_end_on >= period_start_on),
  constraint ck_batches_maker_not_checker check (approved_by_user_id is null or approved_by_user_id <> created_by_user_id),
  constraint ck_batches_approved check (status in ('draft', 'cancelled') or approved_by_user_id is not null),
  constraint ck_batches_paid_amount check (status not in ('paid', 'reconciled') or paid_amount = total_payable_amount),
  constraint ck_batches_paid_references check (status not in ('paid', 'reconciled') or (utr is not null and paid_on is not null)),
  constraint ck_batches_amounts check (total_payable_amount >= 0 and (paid_amount is null or paid_amount >= 0)),
  constraint ck_batches_payment_mode check (payment_mode is null or payment_mode ~ '^[a-z][a-z0-9_]*$'),
  constraint ck_batches_invoice check (invoice_number is null or (invoice_financial_year is not null and invoice_snapshot is not null)),
  constraint ck_batches_invoice_number_length check (invoice_number is null or char_length(invoice_number) <= 16),
  constraint ck_batches_invoice_financial_year check (invoice_financial_year is null or invoice_financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  constraint ck_batches_invoice_snapshot check (invoice_snapshot is null or (
    platform.jsonb_has_keys(invoice_snapshot, array['schema_version', 'legal_name', 'reverse_charge'])
    and jsonb_typeof(invoice_snapshot -> 'legal_name') = 'string' and btrim(invoice_snapshot ->> 'legal_name') <> ''
    and jsonb_typeof(invoice_snapshot -> 'reverse_charge') = 'boolean'
    and platform.jsonb_amount_keys_are_decimal_strings(invoice_snapshot))),
  constraint ck_batches_approved_invoice check (approved_by_user_id is null or (invoice_number is not null and invoice_snapshot is not null))
);
create index ix_batches_partner_id_status on commission.batches (partner_id, status);
create index ix_batches_created_by_user_id on commission.batches (created_by_user_id);
create index ix_batches_approved_by_user_id on commission.batches (approved_by_user_id);

create function commission.batches_guard() returns trigger language plpgsql as $$
declare
  items_payable_amount numeric(12,2);
  item_count integer;
  transition_allowed boolean;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'payout batch is % and cannot be deleted', old.status using errcode = 'restrict_violation';
    end if;
    return old;
  end if;
  if new.status <> old.status then
    transition_allowed := case old.status
      when 'draft'      then new.status in ('approved', 'cancelled')
      when 'approved'   then new.status in ('paid', 'failed', 'cancelled')
      when 'paid'       then new.status in ('reconciled', 'reversed')
      when 'reconciled' then new.status in ('reversed')
      when 'failed'     then new.status in ('cancelled')
      else false end;
    if not transition_allowed then
      raise exception 'payout batch: transition % -> % is not allowed', old.status, new.status using errcode = 'restrict_violation';
    end if;
  end if;
  if old.status = 'draft' and new.status = 'approved' then
    select coalesce(sum(e.payable_amount), 0), count(*) into items_payable_amount, item_count
      from commission.items i join commission.entries e on e.entry_id = i.entry_id
     where i.batch_id = old.batch_id;
    if item_count = 0 or items_payable_amount <> new.total_payable_amount then
      raise exception 'payout batch approval: total_payable_amount (%) must equal the sum of % item(s) (%)', new.total_payable_amount, item_count, items_payable_amount
        using errcode = 'check_violation';
    end if;
  elsif old.status <> 'draft' then
    if new.total_payable_amount is distinct from old.total_payable_amount or new.approved_by_user_id is distinct from old.approved_by_user_id
       or new.invoice_number is distinct from old.invoice_number or new.invoice_financial_year is distinct from old.invoice_financial_year
       or new.invoice_snapshot is distinct from old.invoice_snapshot then
      raise exception 'payout batch: total_payable_amount, approved_by_user_id and invoice columns are frozen after approval'
        using errcode = 'restrict_violation';
    end if;
    if old.status in ('paid', 'reconciled', 'reversed', 'failed')
       and (new.paid_amount is distinct from old.paid_amount or new.utr is distinct from old.utr
            or new.paid_on is distinct from old.paid_on or new.payment_mode is distinct from old.payment_mode) then
      raise exception 'payout batch: paid_amount, utr, paid_on and payment_mode are frozen once the batch is %', old.status
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end $$;
create trigger trigger_batches_freeze before update on commission.batches
  for each row execute function platform.freeze_columns('batch_id', 'partner_id', 'period_start_on', 'period_end_on', 'created_by_user_id', 'created_at');
create trigger trigger_batches_guard before update or delete on commission.batches
  for each row execute function commission.batches_guard();
create trigger trigger_batches_updated_at before update on commission.batches
  for each row execute function platform.set_updated_at();

create table commission.items (
  batch_id   uuid        not null,
  entry_id   uuid        not null,
  created_at timestamptz not null default now(),
  constraint pk_items primary key (batch_id, entry_id),
  constraint fk_items_batch_id foreign key (batch_id) references commission.batches (batch_id) on delete restrict,
  constraint fk_items_entry_id foreign key (entry_id) references commission.entries (entry_id) on delete restrict,
  constraint uq_items_entry_id unique (entry_id)
);

create function commission.items_guard() returns trigger language plpgsql as $$
declare
  batch record;
  entry record;
begin
  select status, partner_id into batch from commission.batches where batch_id = case when tg_op = 'DELETE' then old.batch_id else new.batch_id end;
  if batch.status is distinct from 'draft' then
    raise exception 'payout items can change only while the batch is draft (batch is %)', batch.status using errcode = 'restrict_violation';
  end if;
  if tg_op = 'INSERT' then
    select partner_id, settlement_method, entry_kind into entry from commission.entries where entry_id = new.entry_id;
    if entry.settlement_method is distinct from 'payout' or entry.entry_kind = 'no_rule' or entry.partner_id is distinct from batch.partner_id then
      raise exception 'entry % cannot be batched (needs settlement method payout, a payable kind and the batch partner)', new.entry_id
        using errcode = 'check_violation';
    end if;
    return new;
  end if;
  return old;
end $$;
create trigger trigger_items_guard before insert or delete on commission.items
  for each row execute function commission.items_guard();
create trigger trigger_items_no_update before update on commission.items
  for each row execute function platform.forbid_mutation();

create table commission.tax_rates (
  tax_rate_id             uuid          not null default platform.uuid_v7(),
  tax_kind                text          not null,
  tax_section             text          not null,
  tax_category            text          not null,
  pan_status              text          not null default '-',
  valid_during            daterange     not null,
  rate_percent              numeric(7,3)  not null,
  annual_threshold_amount   numeric(12,2),
  is_catch_up_on_threshold  boolean       not null default true,
  created_at                timestamptz   not null default now(),
  constraint pk_tax_rates primary key (tax_rate_id),
  constraint ex_tax_rates_no_overlap exclude using gist
    (tax_kind with =, tax_section with =, tax_category with =, pan_status with =, valid_during with &&),
  constraint ck_tax_rates_tax_kind check (tax_kind in ('tds', 'commission_gst')),
  constraint ck_tax_rates_tax_category check (tax_category in ('individual', 'company', 'huf', 'other')),
  constraint ck_tax_rates_pan_status check (pan_status in ('-', 'valid', 'invalid', 'missing')),
  constraint ck_tax_rates_valid_during check (not isempty(valid_during) and not lower_inf(valid_during)),
  constraint ck_tax_rates_rate_percent check (rate_percent between 0 and 100),
  constraint ck_tax_rates_annual_threshold_amount check (annual_threshold_amount is null or annual_threshold_amount >= 0),
  constraint ck_tax_rates_keys check (btrim(tax_section) <> '' and btrim(tax_category) <> '')
);
create trigger trigger_tax_rates_close_only before update on commission.tax_rates
  for each row execute function platform.allow_close_only();
create trigger trigger_tax_rates_no_delete before delete on commission.tax_rates
  for each row execute function platform.forbid_delete();

-- ================================================================ comments
comment on table commission.rules is 'Commission rules: versioned rows in a series, each saying which commission percentages or flat amount apply to which partner, insurer and motor dimensions (a NULL dimension means any). Immutable once written except one-time approval and closing valid_during; never deleted; versions of a series never overlap; approved by a different user than the maker. Written by finance/operations.';
comment on column commission.rules.rule_id is 'Primary key, UUID v7; entries reference the exact rule version that priced them.';
comment on column commission.rules.rule_series_id is 'Groups the successive versions of one logical rule; versions in a series never overlap in time.';
comment on column commission.rules.valid_during is 'Dates the version applies to, half-open daterange with a finite lower bound. The upper bound can be closed once.';
comment on column commission.rules.partner_id is 'Partner the rule is specific to. NULL means not partner-specific; mutually exclusive with partner_type.';
comment on column commission.rules.partner_type is 'Partner type the rule applies to: sales_person, dealer or advisor. NULL means any type; mutually exclusive with partner_id.';
comment on column commission.rules.insurer_id is 'Insurer the rule applies to. NULL means any insurer.';
comment on column commission.rules.line_of_business is 'Line of business the rule applies to. Allowed values: motor, health, non_motor. Motor-only dimensions require motor.';
comment on column commission.rules.vehicle_class_code is 'Vehicle class the rule applies to (motor only). NULL means any class.';
comment on column commission.rules.vehicle_subtype is 'Vehicle subtype the rule applies to (motor only), matching policies.motor.vehicle_subtype. NULL means any.';
comment on column commission.rules.fuel_type is 'Fuel the rule applies to (motor only). Allowed values: petrol, diesel, cng_lpg, electric. NULL means any.';
comment on column commission.rules.cover_type is 'Package the rule applies to (motor only). Allowed values: comprehensive, liability_only, own_damage_only. NULL means any.';
comment on column commission.rules.engine_capacity_cc_range is 'Engine capacity range in cubic centimetres (cc) the rule applies to (motor only), integer range, not empty. NULL means any capacity.';
comment on column commission.rules.seat_count_range is 'Seat count range the rule applies to (motor only), integer range, not empty. NULL means any seat count.';
comment on column commission.rules.vehicle_make is 'Vehicle make the rule applies to (motor only), for example the misc-d make list. NULL means any make.';
comment on column commission.rules.commission_basis is 'What the percentages apply to. Allowed values: own_damage_third_party (own damage and third party premium parts, motor only, net premium percent must be 0), net_premium (net premium, own damage and third party percents must be 0).';
comment on column commission.rules.own_damage_commission_percent is 'Commission as a percentage of the own damage premium, numeric(7,3), 0 to 100. Zero unless commission_basis is own_damage_third_party.';
comment on column commission.rules.third_party_commission_percent is 'Commission as a percentage of the third party premium, numeric(7,3), 0 to 100. Zero unless commission_basis is own_damage_third_party.';
comment on column commission.rules.net_premium_commission_percent is 'Commission as a percentage of the net premium, numeric(7,3), 0 to 100. Zero unless commission_basis is net_premium.';
comment on column commission.rules.flat_commission_amount is 'Flat commission in INR, numeric(12,2), zero or more, added to the percentage commission. Default 0.';
comment on column commission.rules.priority is 'Tie-breaker, higher wins, applied after scope rank and specificity count when resolving the rule. Default 0.';
comment on column commission.rules.created_by_user_id is 'User who created (made) the rule version.';
comment on column commission.rules.approved_by_user_id is 'User who approved (checked) the version; never the creator. NULL until approved; only approved versions are used.';
comment on column commission.rules.approved_at is 'UTC instant of approval. NULL until approved; set together with approved_by_user_id.';
comment on column commission.rules.created_at is 'UTC instant the version was created; set by the database.';
comment on column commission.rules.scope_rank is 'Generated: 3 for a partner-specific rule, 2 for a partner-type rule, 1 otherwise. Higher ranks win during resolution.';
comment on column commission.rules.specificity_count is 'Generated: number of optional dimensions the rule sets (insurer, class, subtype, fuel, cover type, engine capacity range, seat range, make). More specific rules win after scope rank.';

comment on table commission.entries is 'Commission ledger: signed, append-only rows (accrual, no_rule, reversal, adjustment), each a full snapshot of bases, commission, GST and TDS. Never updated or deleted; corrections are new rows. Settlement status is derived from batch membership. Written by the engine and finance.';
comment on column commission.entries.entry_id is 'Primary key, UUID v7.';
comment on column commission.entries.partner_id is 'Partner the commission is owed to.';
comment on column commission.entries.policy_id is 'Policy the entry earns on (same partner by composite foreign key). NULL only for adjustments without a policy.';
comment on column commission.entries.entry_kind is 'Allowed values: accrual (commission earned at booking), no_rule (booking with no matching rule, zero commission), reversal (negates an earlier accrual or adjustment), adjustment (manual clawback or correction, needs entry_reason).';
comment on column commission.entries.reversed_entry_id is 'The entry this reversal negates; at most one reversal per entry. NULL unless entry_kind is reversal.';
comment on column commission.entries.rule_id is 'Rule version that priced an accrual. NULL for no_rule, reversal and adjustment rows.';
comment on column commission.entries.settlement_method is 'How the commission is settled. Allowed values: payout (paid through a payout batch), cut_and_pay (cut-n-pay: partner keeps it out of collected premium, never batched).';
comment on column commission.entries.commission_period_on is 'Date that fixes the commission period (the policy reporting date, IST business date); drives the business financial year used by statements and reports. The TDS date is posted_on, not this column.';
comment on column commission.entries.financial_year is 'Generated Indian financial year (April to March) of commission_period_on, for example 2026-27; the business period for statements and reports, not the TDS bucket.';
comment on column commission.entries.posted_on is 'Calendar date (IST) the entry was posted, which is the date the commission is credited to the partner; the TDS date. Fixes the tax year, the TDS section and rate row and the threshold bucket.';
comment on column commission.entries.tax_year is 'Generated tax year (April to March) of posted_on, formatted like financial_year, for example 2026-27; the bucket for the TDS threshold and cumulative. Can differ from financial_year when a March policy is posted in April.';
comment on column commission.entries.own_damage_base_amount is 'Own damage premium the commission was based on, in INR, numeric(12,2), snapshotted at accrual.';
comment on column commission.entries.third_party_base_amount is 'Third party premium the commission was based on, in INR, numeric(12,2), snapshotted at accrual.';
comment on column commission.entries.net_premium_base_amount is 'Net premium the commission was based on, in INR, numeric(12,2), snapshotted at accrual.';
comment on column commission.entries.commission_amount is 'Commission in INR, numeric(12,2): zero or more for accrual and no_rule, zero or less for a reversal.';
comment on column commission.entries.cgst_amount is 'Central GST (CGST) charged on the commission in INR, numeric(12,2); used when partner and company are in the same state. Default 0.';
comment on column commission.entries.sgst_amount is 'State GST (SGST) charged on the commission in INR, numeric(12,2); used with CGST for same-state supply. Default 0.';
comment on column commission.entries.igst_amount is 'Integrated GST (IGST) charged on the commission in INR, numeric(12,2); used for different-state supply, in which case CGST and SGST are 0. Default 0.';
comment on column commission.entries.tds_section is 'TDS section applied to the entry. NULL when no TDS applies; required when tds_amount is above zero.';
comment on column commission.entries.gst_rate_percent is 'GST rate applied to the commission, as a percentage numeric(7,3), 0 to 100; a snapshot of the rate at booking (from commission.tax_rates). Required for accrual and adjustment entries; NULL allowed for no_rule and reversal.';
comment on column commission.entries.tds_rate_percent is 'TDS rate applied as a percentage, numeric(7,3), 0 to 100. Default 0.';
comment on column commission.entries.tds_base_amount is 'Amount TDS is calculated on, in INR, numeric(12,2): the commission excluding GST. Default 0.';
comment on column commission.entries.tds_amount is 'TDS deducted in INR, numeric(12,2). Default 0.';
comment on column commission.entries.tds_cumulative_before_amount is 'Cumulative commission of the partner in the tax year (tax_year) in INR before this entry, numeric(12,2): the sum of commission_amount over the earlier entries, reversals and adjustments included; recorded at that moment for the threshold check. Default 0.';
comment on column commission.entries.payable_amount is 'Amount payable in INR, numeric(12,2): always commission_amount + cgst_amount + sgst_amount + igst_amount - tds_amount.';
comment on column commission.entries.entry_reason is 'Free-text reason; required for adjustments (clawback, bounced payment). NULL otherwise. Not granted to the read-only role.';
comment on column commission.entries.created_by_user_id is 'User who posted the entry manually. NULL for system-generated rows; required for adjustments.';
comment on column commission.entries.created_at is 'UTC instant the entry was posted; set by the database.';

comment on table commission.batches is 'Payout batch: the payable entries of one partner for one period, moving through draft, approved, paid, reconciled, failed, reversed, cancelled. Admin-editable only along the allowed transitions; total and invoice are frozen at approval; only drafts can be deleted. Written by finance (maker) and approved by a different user (checker).';
comment on column commission.batches.batch_id is 'Primary key, UUID v7.';
comment on column commission.batches.partner_id is 'Partner being paid; immutable. Only this partner''s payout entries can be added.';
comment on column commission.batches.period_start_on is 'First day of the commission period covered (ISO date); immutable.';
comment on column commission.batches.period_end_on is 'Last day of the commission period covered (ISO date), not before period_start_on; immutable.';
comment on column commission.batches.status is 'Batch state. Allowed values: draft, approved, paid, reconciled, failed, reversed, cancelled. Transitions: draft to approved or cancelled; approved to paid, failed or cancelled; paid to reconciled or reversed; reconciled to reversed; failed to cancelled.';
comment on column commission.batches.created_by_user_id is 'User who created (made) the batch; immutable.';
comment on column commission.batches.approved_by_user_id is 'User who approved (checked) the batch; never the creator; required once past draft (except cancelled). Frozen after approval.';
comment on column commission.batches.total_payable_amount is 'Total payable in INR, numeric(12,2); at approval it must equal the sum of the payable amounts of its items; frozen afterwards. Default 0.';
comment on column commission.batches.paid_amount is 'Amount actually paid in INR, numeric(12,2); must equal total_payable_amount for paid and reconciled batches. NULL until paid.';
comment on column commission.batches.payment_mode is 'Payment mode as lower-case text (letters, digits, underscore). The set of modes is not enumerated. NULL until paid.';
comment on column commission.batches.utr is 'Unique Transaction Reference (UTR) of the bank transfer; unique per partner; required for paid and reconciled. NULL until paid.';
comment on column commission.batches.paid_on is 'Date of payment (ISO date); required for paid and reconciled. NULL until paid.';
comment on column commission.batches.invoice_number is 'Gapless invoice number generated at approval (prefix, financial year, serial), drawn from the per-supplier series of platform.number_sequences; at most 16 characters (CGST Rule 46) and unique per partner. NULL until an invoice exists.';
comment on column commission.batches.invoice_financial_year is 'Financial year the invoice number was issued in, formatted YYYY-YY like platform.number_sequences, for example 2026-27; required when invoice_number is set.';
comment on column commission.batches.invoice_snapshot is 'JSON object snapshot of the invoice at approval (statutory, exempt from anonymisation). Required keys: schema_version, legal_name (non-empty string, the legal-name snapshot) and reverse_charge (boolean); other keys are free, but any key ending in _amount holds a decimal string. Required when invoice_number is set and when the batch is approved. Not granted to the read-only role.';
comment on column commission.batches.created_at is 'UTC instant the batch was created; set by the database, immutable.';
comment on column commission.batches.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on table commission.items is 'Membership of commission entries in payout batches: one row per entry, inserted or deleted only while the batch is draft, never updated. Only payout-settled entries of the batch partner can be added. Written by finance.';
comment on column commission.items.batch_id is 'Batch the entry is paid in; part of the primary key.';
comment on column commission.items.entry_id is 'Commission entry included in the batch; part of the primary key and unique (an entry is paid at most once).';
comment on column commission.items.created_at is 'UTC instant the entry was added to the batch; set by the database.';

comment on table commission.tax_rates is 'Effective-dated tax rates for commission payouts: TDS and GST on commission, by section, category and PAN status, with an optional annual threshold. Versioned: the only update is closing valid_during; never deleted; no overlap for the same key. Written by finance.';
comment on column commission.tax_rates.tax_rate_id is 'Primary key, UUID v7.';
comment on column commission.tax_rates.tax_kind is 'Allowed values: tds (tax deducted at source from commission), commission_gst (GST charged on commission).';
comment on column commission.tax_rates.tax_section is 'Tax section code the rate falls under; for tax_kind tds it is the TDS section. Its meaning for commission_gst is to be confirmed.';
comment on column commission.tax_rates.tax_category is 'Partner tax category the rate applies to; matches partners.tax_profiles.tax_category (individual, company, huf, other).';
comment on column commission.tax_rates.pan_status is 'PAN status the rate applies to. Allowed values: valid, invalid, missing, or hyphen meaning not applicable (the hyphen is used by rates that do not depend on PAN).';
comment on column commission.tax_rates.valid_during is 'Dates the rate applies to, half-open daterange with a finite lower bound. The upper bound can be closed once.';
comment on column commission.tax_rates.rate_percent is 'Rate as a percentage, numeric(7,3), 0 to 100.';
comment on column commission.tax_rates.annual_threshold_amount is 'Annual per-partner commission in INR, numeric(12,2), below which no tax is deducted. NULL means no threshold.';
comment on column commission.tax_rates.is_catch_up_on_threshold is 'True when crossing the annual TDS threshold deducts catch-up TDS over the full FY net active commission minus prior TDS deducted (default true per Sec 194D).';
comment on column commission.tax_rates.created_at is 'UTC instant the rate row was created; set by the database.';

comment on function commission.entries_check_reversal() is 'Trigger function: a reversal entry must target an accrual or adjustment of the same partner and the same policy, use its settlement method, and carry the exact negation of its commission, CGST, SGST, IGST and TDS amounts.';
comment on function commission.batches_guard() is 'Trigger function enforcing the payout batch state machine; at draft to approved it checks total_payable_amount equals the sum of item payable amounts and that the batch is not empty; after draft it freezes total, approver and invoice columns; once paid, reconciled, reversed or failed it also freezes paid_amount, utr, paid_on and payment_mode; only drafts can be deleted.';
comment on function commission.items_guard() is 'Trigger function: batch items can be inserted or deleted only while the batch is draft; an inserted entry must be payout-settled, payable (not no_rule) and belong to the batch partner.';
comment on constraint ex_rules_series_no_overlap on commission.rules is 'Business rule: versions of one rule series never overlap in time, approved or not, so a draft cannot overlap an approved version.';
comment on constraint ex_tax_rates_no_overlap on commission.tax_rates is 'Business rule: for the same kind, section, category and PAN status, tax rate periods never overlap.';
comment on constraint ck_rules_commission_basis on commission.rules is 'Business rule: the own damage / third party basis is motor only and uses only those two percentages; the net premium basis uses only the net premium percentage.';
comment on constraint ck_rules_maker_not_checker on commission.rules is 'Business rule: the approver is never the creator.';
comment on constraint ck_entries_payable_amount on commission.entries is 'Business rule: payable equals commission plus CGST, SGST and IGST minus TDS.';
comment on constraint ck_entries_shape on commission.entries is 'Business rule: accrual and no_rule need a policy, no reversed entry and non-negative commission; a reversal needs a reversed entry and non-positive commission; an adjustment needs a reason and a creator.';
comment on constraint ck_entries_gst_rate_required on commission.entries is 'Business rule: accrual and adjustment entries record the GST rate applied; no_rule and reversal entries may leave it empty.';
comment on constraint ck_entries_gst_split on commission.entries is 'Business rule: GST is either IGST alone (different state) or CGST and SGST (same state); IGST excludes the other two. CGST and SGST are not required to be equal.';
comment on constraint ck_entries_tds_section on commission.entries is 'Business rule: an entry that deducts TDS names the TDS section.';
comment on constraint ck_batches_invoice_number_length on commission.batches is 'Business rule: a GST invoice number is at most 16 characters (CGST Rule 46).';
comment on index commission.ix_entries_partner_id_tax_year is 'Serves the TDS cumulative: the sum of commission and TDS over the entries of one partner in one tax year.';
comment on constraint ck_batches_approved_invoice on commission.batches is 'Business rule: an approved batch always has its invoice number and invoice snapshot.';
comment on constraint ck_batches_invoice_snapshot on commission.batches is 'Business rule: the invoice snapshot is an object with schema_version, legal_name (non-empty string) and reverse_charge (boolean); amounts inside are decimal strings.';
comment on constraint ck_batches_maker_not_checker on commission.batches is 'Business rule: the approver is never the creator.';
comment on constraint ck_batches_paid_amount on commission.batches is 'Business rule: a paid or reconciled batch was paid in full (paid_amount equals total_payable_amount).';
comment on constraint ck_batches_paid_references on commission.batches is 'Business rule: a paid or reconciled batch records the bank reference (UTR) and payment date.';
comment on constraint uq_batches_partner_id_utr on commission.batches is 'Business rule: a UTR is unique per partner, not globally, so a duplicate-key error never reveals another partner''s bank reference.';
comment on constraint uq_batches_partner_id_invoice_number on commission.batches is 'Business rule: an invoice number is unique per partner, not globally.';

select platform.comment_unlabelled_objects();
