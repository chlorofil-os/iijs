-- 0004_tariff.sql
-- Tariff, regulatory guidelines and insurer overrides: 12 tables.
-- Rate card (header + 5 typed content tables: bands, own_damage_rates, third_party_amounts,
-- parameters, tax_rules), regulatory guideline config (header + override rules + disclosure rules),
-- and per-insurer override card (header + OD overrides + parameter overrides).
--
-- Defaults taken:
--  * "Scheduled" is a published card with a future valid_during. The exclusion constraint
--    is over every published card, so scheduled-vs-published overlap is rejected too.
--  * Status transitions (trigger): draft -> validated -> published, validated -> draft
--    (checksum cleared). A published card can only be closed (open upper bound -> finite).
--    Only drafts can be deleted. Content tables are frozen once the card leaves draft.
--  * checksum = lowercase hex SHA-256 (64 chars), computed by the app at validation; the
--    DB checks its shape and presence, not its value.
--  * parameters / tax_rules take vehicle_class_code '*' (any) so they carry no FK to
--    vehicle_classes (a FK cannot accept the sentinel); the shape is CHECKed. The three
--    rate tables that never use '*' do have the FK.
--  * bands: the rule that places a value in a band depends on band_kind (specs/03 section 7, specs/11 section 3 M-4).
--    engine_capacity, power_output and gross_vehicle_weight follow the tariff wording "exceeding ... not exceeding":
--    lower_bound < value <= upper_bound. age and seating_capacity are whole numbers: lower_bound <= value < upper_bound.
--    upper_bound NULL = open ended. Either way one band ends where the next starts, so the stored edges are contiguous
--    under both rules; the contiguity check is in check-tariff (AP-04).
--  * powertrain '-' = the tariff does not split that cell by fuel (all own damage rates, misc-d third party amounts), the same
--    sentinel as subclass and band. Lookup: exact powertrain first, then '-'.
--  * No seed rows: rate card content is imported as a draft card (design: import staging).

create table tariff.cards (
  rate_card_id        uuid        not null default platform.uuid_v7(),
  rate_card_code      text        not null,
  status              text        not null default 'draft',
  valid_during        daterange,
  checksum            text,
  source_reference    text,
  created_by_user_id  uuid        not null,
  approved_by_user_id uuid,
  created_at          timestamptz not null default now(),
  constraint pk_cards primary key (rate_card_id),
  constraint uq_cards_rate_card_code unique (rate_card_code),
  constraint fk_cards_created_by_user_id foreign key (created_by_user_id) references iam.users (user_id) on delete restrict,
  constraint fk_cards_approved_by_user_id foreign key (approved_by_user_id) references iam.users (user_id) on delete restrict,
  constraint ck_cards_status check (status in ('draft', 'validated', 'published')),
  constraint ck_cards_checksum check (checksum is null or checksum ~ '^[0-9a-f]{64}$'),
  constraint ck_cards_validated check (status = 'draft' or checksum is not null),
  constraint ck_cards_draft_checksum check (status <> 'draft' or checksum is null),
  constraint ck_cards_valid_during check (valid_during is null or (not isempty(valid_during) and not lower_inf(valid_during))),
  constraint ck_cards_published check (status <> 'published' or
    (valid_during is not null and checksum is not null and approved_by_user_id is not null and approved_by_user_id <> created_by_user_id)),
  constraint ex_cards_published_no_overlap exclude using gist (valid_during with &&) where (status = 'published')
);
create index ix_cards_created_by_user_id on tariff.cards (created_by_user_id);
create index ix_cards_approved_by_user_id on tariff.cards (approved_by_user_id);

create function tariff.cards_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'rate card % is % and cannot be deleted', old.rate_card_code, old.status using errcode = 'restrict_violation';
    end if;
    return old;
  end if;
  if (to_jsonb(new) - 'status' - 'valid_during' - 'approved_by_user_id' - 'checksum' - 'source_reference')
     is distinct from (to_jsonb(old) - 'status' - 'valid_during' - 'approved_by_user_id' - 'checksum' - 'source_reference') then
    raise exception 'rate card %: rate_card_id, rate_card_code, created_by_user_id and created_at are immutable', old.rate_card_code using errcode = 'restrict_violation';
  end if;
  if old.status = 'draft' then
    if new.status = 'published' then
      raise exception 'rate card %: a draft must be validated before it is published', old.rate_card_code using errcode = 'restrict_violation';
    end if;
  elsif old.status = 'validated' then
    if new.status = 'validated' then
      if to_jsonb(new) is distinct from to_jsonb(old) then
        raise exception 'rate card % is validated: edit is not allowed (return it to draft first)', old.rate_card_code using errcode = 'restrict_violation';
      end if;
    elsif new.status = 'draft' then
      if new.checksum is not null then
        raise exception 'rate card %: checksum must be cleared when returning to draft', old.rate_card_code using errcode = 'restrict_violation';
      end if;
    else -- published
      if new.checksum is distinct from old.checksum or new.source_reference is distinct from old.source_reference then
        raise exception 'rate card %: checksum and source_reference cannot change at publication', old.rate_card_code using errcode = 'restrict_violation';
      end if;
    end if;
  else -- published: immutable except closing valid_during
    if new.status <> 'published'
       or new.checksum is distinct from old.checksum or new.source_reference is distinct from old.source_reference
       or new.approved_by_user_id is distinct from old.approved_by_user_id then
      raise exception 'rate card % is published and immutable', old.rate_card_code using errcode = 'restrict_violation';
    end if;
    if new.valid_during is distinct from old.valid_during then
      if not (upper_inf(old.valid_during) and not isempty(new.valid_during)
              and lower(new.valid_during) = lower(old.valid_during) and not upper_inf(new.valid_during)) then
        raise exception 'rate card % is published: valid_during may only be closed', old.rate_card_code using errcode = 'restrict_violation';
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger trigger_cards_guard before update or delete on tariff.cards
  for each row execute function tariff.cards_guard();
create trigger trigger_cards_no_truncate before truncate on tariff.cards
  for each statement execute function platform.forbid_truncate();

-- Content tables are writable only while the parent card is a draft. An UPDATE checks both the
-- old and the new card, so a row cannot be moved out of a published card or into one.
-- (parent row already gone during a cascade delete of a draft -> allowed)
create function tariff.assert_rate_card_draft() returns trigger language plpgsql as $$
declare
  target_rate_card_id uuid;
  card_status text;
begin
  foreach target_rate_card_id in array case tg_op
      when 'INSERT' then array[new.rate_card_id]
      when 'DELETE' then array[old.rate_card_id]
      else array[old.rate_card_id, new.rate_card_id] end
  loop
    select status into card_status from tariff.cards where rate_card_id = target_rate_card_id;
    if card_status is not null and card_status <> 'draft' then
      raise exception '% on %.%: rate card is % (content is frozen)', tg_op, tg_table_schema, tg_table_name, card_status
        using errcode = 'restrict_violation';
    end if;
  end loop;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create table tariff.bands (
  rate_card_id       uuid          not null,
  vehicle_class_code text          not null,
  band_kind          text          not null,
  band_code          text          not null,
  lower_bound        numeric(12,3) not null,
  upper_bound        numeric(12,3),
  constraint pk_bands primary key (rate_card_id, vehicle_class_code, band_kind, band_code),
  constraint fk_bands_rate_card_id foreign key (rate_card_id) references tariff.cards (rate_card_id) on delete cascade,
  constraint fk_bands_vehicle_class_code foreign key (vehicle_class_code) references catalog.vehicle_classes (vehicle_class_code) on delete restrict,
  constraint ck_bands_band_kind check (band_kind in ('age', 'engine_capacity', 'power_output', 'gross_vehicle_weight', 'seating_capacity')),
  constraint ck_bands_band_code check (btrim(band_code) <> '' and band_code <> '-'),
  constraint ck_bands_bounds check (lower_bound >= 0 and (upper_bound is null or upper_bound > lower_bound))
);
create index ix_bands_vehicle_class_code on tariff.bands (vehicle_class_code);

create table tariff.own_damage_rates (
  rate_card_id       uuid         not null,
  vehicle_class_code text         not null,
  registration_zone  text         not null,
  powertrain         text         not null,
  tariff_subclass    text         not null default '-',
  vehicle_age_slab   text         not null default '-',
  band_code          text         not null default '-',
  rate_percent       numeric(7,3) not null,
  is_review_required boolean      not null default false,
  constraint pk_own_damage_rates primary key (rate_card_id, vehicle_class_code, registration_zone, powertrain, tariff_subclass, vehicle_age_slab, band_code),
  constraint fk_own_damage_rates_rate_card_id foreign key (rate_card_id) references tariff.cards (rate_card_id) on delete cascade,
  constraint fk_own_damage_rates_vehicle_class_code foreign key (vehicle_class_code) references catalog.vehicle_classes (vehicle_class_code) on delete restrict,
  constraint ck_own_damage_rates_powertrain check (powertrain in ('-', 'electric', 'non_electric', 'bio_fuel')),
  constraint ck_own_damage_rates_keys check (btrim(registration_zone) <> '' and btrim(tariff_subclass) <> '' and btrim(vehicle_age_slab) <> '' and btrim(band_code) <> ''),
  constraint ck_own_damage_rates_rate_percent check (rate_percent between 0 and 100)
);
create index ix_own_damage_rates_vehicle_class_code on tariff.own_damage_rates (vehicle_class_code);

create table tariff.third_party_amounts (
  rate_card_id       uuid          not null,
  vehicle_class_code text          not null,
  premium_component  text          not null,
  powertrain         text          not null,
  tariff_subclass    text          not null default '-',
  band_code          text          not null default '-',
  tenure_years       smallint      not null default 1,
  component_amount   numeric(12,2) not null,
  is_review_required boolean       not null default false,
  constraint pk_third_party_amounts primary key (rate_card_id, vehicle_class_code, premium_component, powertrain, tariff_subclass, band_code, tenure_years),
  constraint fk_third_party_amounts_rate_card_id foreign key (rate_card_id) references tariff.cards (rate_card_id) on delete cascade,
  constraint fk_third_party_amounts_vehicle_class_code foreign key (vehicle_class_code) references catalog.vehicle_classes (vehicle_class_code) on delete restrict,
  constraint ck_third_party_amounts_premium_component check (premium_component ~ '^[a-z][a-z0-9_]*$'),
  constraint ck_third_party_amounts_powertrain check (powertrain in ('-', 'electric', 'non_electric', 'bio_fuel')),
  constraint ck_third_party_amounts_keys check (btrim(tariff_subclass) <> '' and btrim(band_code) <> ''),
  constraint ck_third_party_amounts_tenure_years check (tenure_years between 1 and 5),
  constraint ck_third_party_amounts_component_amount check (component_amount >= 0)
);
create index ix_third_party_amounts_vehicle_class_code on tariff.third_party_amounts (vehicle_class_code);

create table tariff.parameters (
  rate_card_id       uuid          not null,
  vehicle_class_code text          not null,
  parameter_key      text          not null,
  parameter_value    numeric(12,3) not null,
  value_unit         text          not null,
  constraint pk_parameters primary key (rate_card_id, vehicle_class_code, parameter_key),
  constraint fk_parameters_rate_card_id foreign key (rate_card_id) references tariff.cards (rate_card_id) on delete cascade,
  constraint ck_parameters_vehicle_class_code check (vehicle_class_code = '*' or vehicle_class_code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint ck_parameters_parameter_key check (parameter_key ~ '^[a-z][a-z0-9_.]*$'),
  constraint ck_parameters_value_unit check (value_unit in ('rupees', 'percent', 'count', 'kg')),
  constraint ck_parameters_percent_range check (value_unit <> 'percent' or parameter_value between 0 and 100),
  constraint ck_parameters_count_range check (value_unit <> 'count' or (parameter_value >= 0 and parameter_value = trunc(parameter_value)))
);

create table tariff.tax_rules (
  rate_card_id       uuid         not null,
  vehicle_class_code text         not null,
  premium_line_code  text         not null,
  tax_group_code     text         not null,
  rate_percent       numeric(7,3) not null,
  constraint pk_tax_rules primary key (rate_card_id, vehicle_class_code, premium_line_code),
  constraint fk_tax_rules_rate_card_id foreign key (rate_card_id) references tariff.cards (rate_card_id) on delete cascade,
  constraint ck_tax_rules_vehicle_class_code check (vehicle_class_code = '*' or vehicle_class_code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint ck_tax_rules_premium_line_code check (premium_line_code = '*' or premium_line_code ~ '^[a-z][a-z0-9_.]*$'),
  constraint ck_tax_rules_tax_group_code check (btrim(tax_group_code) <> ''),
  constraint ck_tax_rules_rate_percent check (rate_percent between 0 and 100)
);

do $$
declare content_table text;
begin
  foreach content_table in array array['bands', 'own_damage_rates', 'third_party_amounts', 'parameters', 'tax_rules'] loop
    execute format('create trigger trigger_%1$s_draft_only before insert or update or delete on tariff.%1$I
                    for each row execute function tariff.assert_rate_card_draft()', content_table);
    execute format('create trigger trigger_%1$s_no_truncate before truncate on tariff.%1$I
                    for each statement execute function platform.forbid_truncate()', content_table);
  end loop;
end $$;

-- ---------------------------------------------------------------- regulatory guidelines (OQ-01, FR-C7)
create table tariff.guideline_cards (
  guideline_id        uuid        not null default platform.uuid_v7(),
  guideline_code      text        not null,
  status              text        not null default 'draft',
  valid_during        daterange,
  checksum            text,
  source_reference    text,
  created_by_user_id  uuid        not null,
  approved_by_user_id uuid,
  created_at          timestamptz not null default now(),
  constraint pk_guideline_cards primary key (guideline_id),
  constraint uq_guideline_cards_guideline_code unique (guideline_code),
  constraint fk_guideline_cards_created_by_user_id foreign key (created_by_user_id) references iam.users (user_id) on delete restrict,
  constraint fk_guideline_cards_approved_by_user_id foreign key (approved_by_user_id) references iam.users (user_id) on delete restrict,
  constraint ck_guideline_cards_status check (status in ('draft', 'validated', 'published')),
  constraint ck_guideline_cards_checksum check (checksum is null or checksum ~ '^[0-9a-f]{64}$'),
  constraint ck_guideline_cards_validated check (status = 'draft' or checksum is not null),
  constraint ck_guideline_cards_draft_checksum check (status <> 'draft' or checksum is null),
  constraint ck_guideline_cards_valid_during check (valid_during is null or (not isempty(valid_during) and not lower_inf(valid_during))),
  constraint ck_guideline_cards_published check (status <> 'published' or
    (valid_during is not null and checksum is not null and approved_by_user_id is not null and approved_by_user_id <> created_by_user_id)),
  constraint ex_guideline_cards_published_no_overlap exclude using gist (valid_during with &&) where (status = 'published')
);
create index ix_guideline_cards_created_by_user_id on tariff.guideline_cards (created_by_user_id);
create index ix_guideline_cards_approved_by_user_id on tariff.guideline_cards (approved_by_user_id);

create function tariff.guideline_cards_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'guideline card % is % and cannot be deleted', old.guideline_code, old.status using errcode = 'restrict_violation';
    end if;
    return old;
  end if;
  if (to_jsonb(new) - 'status' - 'valid_during' - 'approved_by_user_id' - 'checksum' - 'source_reference')
     is distinct from (to_jsonb(old) - 'status' - 'valid_during' - 'approved_by_user_id' - 'checksum' - 'source_reference') then
    raise exception 'guideline card %: guideline_id, guideline_code, created_by_user_id and created_at are immutable', old.guideline_code using errcode = 'restrict_violation';
  end if;
  if old.status = 'draft' then
    if new.status = 'published' then
      raise exception 'guideline card %: a draft must be validated before it is published', old.guideline_code using errcode = 'restrict_violation';
    end if;
  elsif old.status = 'validated' then
    if new.status = 'validated' then
      if to_jsonb(new) is distinct from to_jsonb(old) then
        raise exception 'guideline card % is validated: edit is not allowed (return it to draft first)', old.guideline_code using errcode = 'restrict_violation';
      end if;
    elsif new.status = 'draft' then
      if new.checksum is not null then
        raise exception 'guideline card %: checksum must be cleared when returning to draft', old.guideline_code using errcode = 'restrict_violation';
      end if;
    else
      if new.checksum is distinct from old.checksum or new.source_reference is distinct from old.source_reference then
        raise exception 'guideline card %: checksum and source_reference cannot change at publication', old.guideline_code using errcode = 'restrict_violation';
      end if;
    end if;
  else
    if new.status <> 'published'
       or new.checksum is distinct from old.checksum or new.source_reference is distinct from old.source_reference
       or new.approved_by_user_id is distinct from old.approved_by_user_id then
      raise exception 'guideline card % is published and immutable', old.guideline_code using errcode = 'restrict_violation';
    end if;
    if new.valid_during is distinct from old.valid_during then
      if not (upper_inf(old.valid_during) and not isempty(new.valid_during)
              and lower(new.valid_during) = lower(old.valid_during) and not upper_inf(new.valid_during)) then
        raise exception 'guideline card % is published: valid_during may only be closed', old.guideline_code using errcode = 'restrict_violation';
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger trigger_guideline_cards_guard before update or delete on tariff.guideline_cards
  for each row execute function tariff.guideline_cards_guard();
create trigger trigger_guideline_cards_no_truncate before truncate on tariff.guideline_cards
  for each statement execute function platform.forbid_truncate();

create function tariff.assert_guideline_draft() returns trigger language plpgsql as $$
declare
  target_guideline_id uuid;
  card_status text;
begin
  foreach target_guideline_id in array case tg_op
      when 'INSERT' then array[new.guideline_id]
      when 'DELETE' then array[old.guideline_id]
      else array[old.guideline_id, new.guideline_id] end
  loop
    select status into card_status from tariff.guideline_cards where guideline_id = target_guideline_id;
    if card_status is not null and card_status <> 'draft' then
      raise exception '% on %.%: guideline card is % (content is frozen)', tg_op, tg_table_schema, tg_table_name, card_status
        using errcode = 'restrict_violation';
    end if;
  end loop;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create table tariff.guideline_override_rules (
  guideline_id       uuid          not null,
  vehicle_class_code text          not null,
  target_kind        text          not null,
  target_key         text          not null,
  mutability         text          not null,
  min_value          numeric(12,3),
  max_value          numeric(12,3),
  rule_note          text,
  constraint pk_guideline_override_rules primary key (guideline_id, vehicle_class_code, target_kind, target_key),
  constraint fk_guideline_override_rules_guideline_id foreign key (guideline_id) references tariff.guideline_cards (guideline_id) on delete cascade,
  constraint ck_guideline_override_rules_vehicle_class_code check (vehicle_class_code = '*' or vehicle_class_code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint ck_guideline_override_rules_target_kind check (target_kind in ('own_damage_rate', 'od_discount_percent', 'third_party_amount', 'parameter', 'tax_rule', 'capability')),
  constraint ck_guideline_override_rules_target_key check (target_key = '*' or btrim(target_key) <> ''),
  constraint ck_guideline_override_rules_mutability check (mutability in ('locked', 'bounded', 'overridable')),
  constraint ck_guideline_override_rules_bounds check (
    (mutability <> 'bounded' or min_value is not null or max_value is not null)
    and (min_value is null or max_value is null or min_value <= max_value))
);
create trigger trigger_guideline_override_rules_draft_only before insert or update or delete on tariff.guideline_override_rules
  for each row execute function tariff.assert_guideline_draft();
create trigger trigger_guideline_override_rules_no_truncate before truncate on tariff.guideline_override_rules
  for each statement execute function platform.forbid_truncate();

create table tariff.guideline_disclosure_rules (
  guideline_id             uuid     not null,
  vehicle_class_code       text     not null,
  premium_line_code        text     not null,
  disclosure_section_code  text     not null,
  disclosure_section_label text     not null,
  sort_order               smallint not null,
  is_mandatory             boolean  not null default false,
  is_option_form_required  boolean  not null default false,
  constraint pk_guideline_disclosure_rules primary key (guideline_id, vehicle_class_code, premium_line_code),
  constraint fk_guideline_disclosure_rules_guideline_id foreign key (guideline_id) references tariff.guideline_cards (guideline_id) on delete cascade,
  constraint ck_guideline_disclosure_rules_vehicle_class_code check (vehicle_class_code = '*' or vehicle_class_code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint ck_guideline_disclosure_rules_premium_line_code check (premium_line_code = '*' or premium_line_code ~ '^[a-z][a-z0-9_.]*$'),
  constraint ck_guideline_disclosure_rules_section check (disclosure_section_code ~ '^[a-z][a-z0-9_]*$' and btrim(disclosure_section_label) <> ''),
  constraint ck_guideline_disclosure_rules_sort_order check (sort_order >= 0)
);
create trigger trigger_guideline_disclosure_rules_draft_only before insert or update or delete on tariff.guideline_disclosure_rules
  for each row execute function tariff.assert_guideline_draft();
create trigger trigger_guideline_disclosure_rules_no_truncate before truncate on tariff.guideline_disclosure_rules
  for each statement execute function platform.forbid_truncate();

-- ---------------------------------------------------------------- insurer override cards (OQ-01, FR-C5)
create table tariff.insurer_override_cards (
  insurer_override_id uuid        not null default platform.uuid_v7(),
  insurer_id          uuid        not null,
  override_code       text        not null,
  guideline_id        uuid        not null,
  status              text        not null default 'draft',
  valid_during        daterange,
  checksum            text,
  source_reference    text,
  created_by_user_id  uuid        not null,
  approved_by_user_id uuid,
  created_at          timestamptz not null default now(),
  constraint pk_insurer_override_cards primary key (insurer_override_id),
  constraint uq_insurer_override_cards_override_code unique (override_code),
  constraint fk_insurer_override_cards_insurer_id foreign key (insurer_id) references catalog.insurers (insurer_id) on delete restrict,
  constraint fk_insurer_override_cards_guideline_id foreign key (guideline_id) references tariff.guideline_cards (guideline_id) on delete restrict,
  constraint fk_insurer_override_cards_created_by_user_id foreign key (created_by_user_id) references iam.users (user_id) on delete restrict,
  constraint fk_insurer_override_cards_approved_by_user_id foreign key (approved_by_user_id) references iam.users (user_id) on delete restrict,
  constraint ck_insurer_override_cards_status check (status in ('draft', 'validated', 'published')),
  constraint ck_insurer_override_cards_checksum check (checksum is null or checksum ~ '^[0-9a-f]{64}$'),
  constraint ck_insurer_override_cards_validated check (status = 'draft' or checksum is not null),
  constraint ck_insurer_override_cards_draft_checksum check (status <> 'draft' or checksum is null),
  constraint ck_insurer_override_cards_valid_during check (valid_during is null or (not isempty(valid_during) and not lower_inf(valid_during))),
  constraint ck_insurer_override_cards_published check (status <> 'published' or
    (valid_during is not null and checksum is not null and approved_by_user_id is not null and approved_by_user_id <> created_by_user_id)),
  constraint ex_insurer_override_cards_published_no_overlap exclude using gist (insurer_id with =, valid_during with &&) where (status = 'published')
);
create index ix_insurer_override_cards_insurer_id on tariff.insurer_override_cards (insurer_id);
create index ix_insurer_override_cards_guideline_id on tariff.insurer_override_cards (guideline_id);
create index ix_insurer_override_cards_created_by_user_id on tariff.insurer_override_cards (created_by_user_id);
create index ix_insurer_override_cards_approved_by_user_id on tariff.insurer_override_cards (approved_by_user_id);

create function tariff.insurer_override_cards_guard() returns trigger language plpgsql as $$
declare
  guide_status text;
  violation text;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'insurer override card % is % and cannot be deleted', old.override_code, old.status using errcode = 'restrict_violation';
    end if;
    return old;
  end if;
  if (to_jsonb(new) - 'status' - 'valid_during' - 'approved_by_user_id' - 'checksum' - 'source_reference')
     is distinct from (to_jsonb(old) - 'status' - 'valid_during' - 'approved_by_user_id' - 'checksum' - 'source_reference') then
    raise exception 'insurer override card %: id, code, insurer_id, guideline_id, created_by_user_id and created_at are immutable', old.override_code using errcode = 'restrict_violation';
  end if;
  if old.status = 'draft' then
    if new.status = 'published' then
      raise exception 'insurer override card %: a draft must be validated before it is published', old.override_code using errcode = 'restrict_violation';
    end if;
    if new.status = 'validated' then
      select status into guide_status from tariff.guideline_cards where guideline_id = new.guideline_id;
      if guide_status is distinct from 'published' then
        raise exception 'insurer override card %: referenced guideline must be published', old.override_code using errcode = 'check_violation';
      end if;
      select format('OD override (%s) violates guideline rule %s', od.vehicle_class_code, r.mutability)
        into violation
        from tariff.insurer_own_damage_overrides od
        join lateral (
          select mutability, min_value, max_value from tariff.guideline_override_rules gr
           where gr.guideline_id = new.guideline_id
             and gr.vehicle_class_code in (od.vehicle_class_code, '*')
             and gr.target_kind = case when od.override_mode = 'discount_percent' then 'od_discount_percent' else 'own_damage_rate' end
             and gr.target_key in ('*', od.registration_zone)
           order by (gr.vehicle_class_code = od.vehicle_class_code) desc, (gr.target_key <> '*') desc
           limit 1
        ) r on true
       where od.insurer_override_id = new.insurer_override_id
         and (r.mutability = 'locked'
              or (r.mutability = 'bounded' and ((r.min_value is not null and od.override_value < r.min_value) or (r.max_value is not null and od.override_value > r.max_value))))
       limit 1;
      if violation is not null then
        raise exception 'insurer override card %: %', old.override_code, violation using errcode = 'check_violation';
      end if;
      select format('parameter override (%s/%s) violates guideline rule %s', p.vehicle_class_code, p.parameter_key, r.mutability)
        into violation
        from tariff.insurer_parameter_overrides p
        join lateral (
          select mutability, min_value, max_value from tariff.guideline_override_rules gr
           where gr.guideline_id = new.guideline_id
             and gr.vehicle_class_code in (p.vehicle_class_code, '*')
             and gr.target_kind = 'parameter'
             and gr.target_key in (p.parameter_key, '*')
           order by (gr.vehicle_class_code = p.vehicle_class_code) desc, (gr.target_key = p.parameter_key) desc
           limit 1
        ) r on true
       where p.insurer_override_id = new.insurer_override_id
         and (r.mutability = 'locked'
              or (r.mutability = 'bounded' and ((r.min_value is not null and p.parameter_value < r.min_value) or (r.max_value is not null and p.parameter_value > r.max_value))))
       limit 1;
      if violation is not null then
        raise exception 'insurer override card %: %', old.override_code, violation using errcode = 'check_violation';
      end if;
    end if;
  elsif old.status = 'validated' then
    if new.status = 'validated' then
      if to_jsonb(new) is distinct from to_jsonb(old) then
        raise exception 'insurer override card % is validated: edit is not allowed (return it to draft first)', old.override_code using errcode = 'restrict_violation';
      end if;
    elsif new.status = 'draft' then
      if new.checksum is not null then
        raise exception 'insurer override card %: checksum must be cleared when returning to draft', old.override_code using errcode = 'restrict_violation';
      end if;
    else
      if new.checksum is distinct from old.checksum or new.source_reference is distinct from old.source_reference then
        raise exception 'insurer override card %: checksum and source_reference cannot change at publication', old.override_code using errcode = 'restrict_violation';
      end if;
    end if;
  else
    if new.status <> 'published'
       or new.checksum is distinct from old.checksum or new.source_reference is distinct from old.source_reference
       or new.approved_by_user_id is distinct from old.approved_by_user_id then
      raise exception 'insurer override card % is published and immutable', old.override_code using errcode = 'restrict_violation';
    end if;
    if new.valid_during is distinct from old.valid_during then
      if not (upper_inf(old.valid_during) and not isempty(new.valid_during)
              and lower(new.valid_during) = lower(old.valid_during) and not upper_inf(new.valid_during)) then
        raise exception 'insurer override card % is published: valid_during may only be closed', old.override_code using errcode = 'restrict_violation';
      end if;
    end if;
  end if;
  return new;
end $$;
create trigger trigger_insurer_override_cards_guard before update or delete on tariff.insurer_override_cards
  for each row execute function tariff.insurer_override_cards_guard();
create trigger trigger_insurer_override_cards_no_truncate before truncate on tariff.insurer_override_cards
  for each statement execute function platform.forbid_truncate();

create function tariff.assert_insurer_override_draft() returns trigger language plpgsql as $$
declare
  target_override_id uuid;
  card_status text;
begin
  foreach target_override_id in array case tg_op
      when 'INSERT' then array[new.insurer_override_id]
      when 'DELETE' then array[old.insurer_override_id]
      else array[old.insurer_override_id, new.insurer_override_id] end
  loop
    select status into card_status from tariff.insurer_override_cards where insurer_override_id = target_override_id;
    if card_status is not null and card_status <> 'draft' then
      raise exception '% on %.%: insurer override card is % (content is frozen)', tg_op, tg_table_schema, tg_table_name, card_status
        using errcode = 'restrict_violation';
    end if;
  end loop;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

create table tariff.insurer_own_damage_overrides (
  insurer_override_id uuid         not null,
  vehicle_class_code  text         not null,
  registration_zone   text         not null default '-',
  powertrain          text         not null default '-',
  tariff_subclass     text         not null default '-',
  vehicle_age_slab    text         not null default '-',
  band_code           text         not null default '-',
  override_mode       text         not null,
  override_value      numeric(7,3) not null,
  constraint pk_insurer_own_damage_overrides primary key (insurer_override_id, vehicle_class_code, registration_zone, powertrain, tariff_subclass, vehicle_age_slab, band_code),
  constraint fk_insurer_own_damage_overrides_insurer_override_id foreign key (insurer_override_id) references tariff.insurer_override_cards (insurer_override_id) on delete cascade,
  constraint fk_insurer_own_damage_overrides_vehicle_class_code foreign key (vehicle_class_code) references catalog.vehicle_classes (vehicle_class_code) on delete restrict,
  constraint ck_insurer_own_damage_overrides_powertrain check (powertrain in ('-', 'electric', 'non_electric', 'bio_fuel')),
  constraint ck_insurer_own_damage_overrides_keys check (btrim(registration_zone) <> '' and btrim(tariff_subclass) <> '' and btrim(vehicle_age_slab) <> '' and btrim(band_code) <> ''),
  constraint ck_insurer_own_damage_overrides_mode check (override_mode in ('rate_percent', 'discount_percent')),
  constraint ck_insurer_own_damage_overrides_value check (override_value between 0 and 100)
);
create index ix_insurer_own_damage_overrides_vehicle_class_code on tariff.insurer_own_damage_overrides (vehicle_class_code);
create trigger trigger_insurer_own_damage_overrides_draft_only before insert or update or delete on tariff.insurer_own_damage_overrides
  for each row execute function tariff.assert_insurer_override_draft();
create trigger trigger_insurer_own_damage_overrides_no_truncate before truncate on tariff.insurer_own_damage_overrides
  for each statement execute function platform.forbid_truncate();

create table tariff.insurer_parameter_overrides (
  insurer_override_id uuid          not null,
  vehicle_class_code  text          not null,
  parameter_key       text          not null,
  parameter_value     numeric(12,3) not null,
  value_unit          text          not null,
  constraint pk_insurer_parameter_overrides primary key (insurer_override_id, vehicle_class_code, parameter_key),
  constraint fk_insurer_parameter_overrides_insurer_override_id foreign key (insurer_override_id) references tariff.insurer_override_cards (insurer_override_id) on delete cascade,
  constraint ck_insurer_parameter_overrides_vehicle_class_code check (vehicle_class_code = '*' or vehicle_class_code ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  constraint ck_insurer_parameter_overrides_parameter_key check (parameter_key ~ '^[a-z][a-z0-9_.]*$'),
  constraint ck_insurer_parameter_overrides_value_unit check (value_unit in ('rupees', 'percent', 'count', 'kg')),
  constraint ck_insurer_parameter_overrides_percent_range check (value_unit <> 'percent' or parameter_value between 0 and 100),
  constraint ck_insurer_parameter_overrides_count_range check (value_unit <> 'count' or (parameter_value >= 0 and parameter_value = trunc(parameter_value)))
);
create trigger trigger_insurer_parameter_overrides_draft_only before insert or update or delete on tariff.insurer_parameter_overrides
  for each row execute function tariff.assert_insurer_override_draft();
create trigger trigger_insurer_parameter_overrides_no_truncate before truncate on tariff.insurer_parameter_overrides
  for each statement execute function platform.forbid_truncate();

-- ================================================================ comments
comment on table tariff.cards is 'Rate card header: one row per tariff version (draft, validated, published) with its validity period, content checksum and maker/checker. Immutable once published except closing valid_during; only drafts can be deleted; published cards never overlap in time. Written by the seed runner and tariff admins (maker), approved by a different user (checker).';
comment on column tariff.cards.rate_card_id is 'Primary key, UUID v7; the value every content table and quote stores as rate_card_id. Immutable.';
comment on column tariff.cards.rate_card_code is 'Business code of the card, for example RC-2022-23 (rate card for the 2022-23 tariff year); unique and immutable.';
comment on column tariff.cards.status is 'Lifecycle state. Allowed values: draft (editable), validated (content checksum recorded, frozen), published (immutable, usable by quotes). Transitions: draft to validated to published; validated back to draft clears the checksum.';
comment on column tariff.cards.valid_during is 'Dates the card applies to, half-open daterange [first day, day after last day). NULL while a draft has no dates; required once published; the upper bound may be closed later. Published cards never overlap.';
comment on column tariff.cards.checksum is 'Lowercase hex SHA-256 (64 characters) over the canonical card content, computed by the app when the card is validated. NULL for drafts; required from validated on; the database checks shape, not value.';
comment on column tariff.cards.source_reference is 'Where the card content came from, for example the repository path of the imported seed file. NULL when unknown. Free text, frozen at publication.';
comment on column tariff.cards.created_by_user_id is 'User who created (made) the card; immutable. The approver must be a different user.';
comment on column tariff.cards.approved_by_user_id is 'User who approved (checked) the card; set at publication, never equal to created_by_user_id. NULL until approval.';
comment on column tariff.cards.created_at is 'UTC instant the card was created; set by the database, immutable.';

comment on table tariff.bands is 'Band edges of a rate card: maps an age, engine capacity, power output, gross vehicle weight or seat count to a band code per vehicle class. Content of a card: editable only while the card is a draft, deleted with it.';
comment on column tariff.bands.rate_card_id is 'Rate card the band belongs to; part of the primary key.';
comment on column tariff.bands.vehicle_class_code is 'Vehicle class the band applies to; part of the primary key.';
comment on column tariff.bands.band_kind is 'What the band measures. Allowed values: age (vehicle age in years), engine_capacity (cubic centimetres, cc), power_output (kilowatts, kW), gross_vehicle_weight (kilograms), seating_capacity (passenger seats). The kind also fixes the band rule: engine_capacity, power_output and gross_vehicle_weight take lower_bound < value <= upper_bound; age and seating_capacity take lower_bound <= value < upper_bound. Part of the primary key.';
comment on column tariff.bands.band_code is 'Short code of the band, for example 1, 2 or upto5; never empty and never the not-applicable sentinel hyphen. Referenced by the band_code columns of the rate tables. Part of the primary key.';
comment on column tariff.bands.lower_bound is 'Lower edge of the band in the unit of band_kind, 3 decimals, zero or more. Exclusive for engine_capacity, power_output and gross_vehicle_weight (the value exceeds it); inclusive for age and seating_capacity (whole numbers).';
comment on column tariff.bands.upper_bound is 'Upper edge of the band in the unit of band_kind, 3 decimals, above lower_bound. Inclusive for engine_capacity, power_output and gross_vehicle_weight (the value does not exceed it); exclusive for age and seating_capacity (whole numbers). NULL means open ended (only the last band of a kind).';

comment on table tariff.own_damage_rates is 'Own damage (OD) premium rates of a rate card, one row per cell of class, zone, powertrain, subclass, vehicle age slab and band; the hyphen means not applicable. Card content: editable only while the card is a draft. Written by the seed runner or tariff admins.';
comment on column tariff.own_damage_rates.rate_card_id is 'Rate card the rate belongs to; part of the primary key.';
comment on column tariff.own_damage_rates.vehicle_class_code is 'Vehicle class the rate applies to; part of the primary key.';
comment on column tariff.own_damage_rates.registration_zone is 'Registration zone code (A, B or C depending on class): zone A is the metropolitan registration zone, B the rest of the country; the exact definition of zone C is to be confirmed. Part of the primary key.';
comment on column tariff.own_damage_rates.powertrain is 'Fuel split of the tariff cell. Allowed values: electric, non_electric, bio_fuel (goods four-wheeler third party only), or hyphen when the tariff does not split by fuel (all own damage rates). Lookup tries the exact value first, then the hyphen. Part of the primary key.';
comment on column tariff.own_damage_rates.tariff_subclass is 'Sub-division of the class used by the tariff (for example private or public goods, seat class); hyphen means not applicable. Distinct from the vehicle_subtype of a booked policy. Part of the primary key.';
comment on column tariff.own_damage_rates.vehicle_age_slab is 'Age slab code (for example upto5, 5to10, above10) matching a band_code of kind age; hyphen means not applicable. Part of the primary key.';
comment on column tariff.own_damage_rates.band_code is 'Size band code (engine capacity, power output, weight or seating) matching tariff.bands.band_code; hyphen means no size band. Part of the primary key.';
comment on column tariff.own_damage_rates.rate_percent is 'Own damage premium rate as a percentage of the insured declared value (IDV), 3 decimals, 0 to 100.';
comment on column tariff.own_damage_rates.is_review_required is 'True when the imported value is flagged for human review (for example a rate that falls with age); the flag does not change calculation. False by default.';

comment on table tariff.third_party_amounts is 'Third party (TP) premium amounts of a rate card in rupees, one row per component, class, powertrain, subclass, band and policy tenure; hyphen means not applicable. Card content: editable only while the card is a draft.';
comment on column tariff.third_party_amounts.rate_card_id is 'Rate card the amount belongs to; part of the primary key.';
comment on column tariff.third_party_amounts.vehicle_class_code is 'Vehicle class the amount applies to; part of the primary key.';
comment on column tariff.third_party_amounts.premium_component is 'Which third party line the amount prices, lower snake case, for example basic or per_passenger. Part of the primary key.';
comment on column tariff.third_party_amounts.powertrain is 'Fuel split: electric, non_electric, bio_fuel, or hyphen where there is no fuel split (misc-d). Lookup tries the exact value, then the hyphen. Part of the primary key.';
comment on column tariff.third_party_amounts.tariff_subclass is 'Sub-division of the class used by the tariff (for example tractor or trailer for misc-d); hyphen means not applicable. Part of the primary key.';
comment on column tariff.third_party_amounts.band_code is 'Size band code matching tariff.bands.band_code; hyphen means no size band. Part of the primary key.';
comment on column tariff.third_party_amounts.tenure_years is 'Policy tenure in years the amount is for, 1 to 5 (default 1). Part of the primary key.';
comment on column tariff.third_party_amounts.component_amount is 'Third party premium amount for the component in INR, numeric(12,2), zero or more. For per_passenger components the amount is per passenger.';
comment on column tariff.third_party_amounts.is_review_required is 'True when the imported amount is flagged for human review; does not change calculation. False by default.';

comment on table tariff.parameters is 'Numeric constants of a rate card (loadings, kit amounts, extension amounts and so on) per vehicle class or for all classes, each with its unit. Card content: editable only while the card is a draft.';
comment on column tariff.parameters.rate_card_id is 'Rate card the parameter belongs to; part of the primary key.';
comment on column tariff.parameters.vehicle_class_code is 'Vehicle class code the parameter applies to, or the asterisk sentinel for all classes (so there is no foreign key). Part of the primary key.';
comment on column tariff.parameters.parameter_key is 'Name of the parameter, lower snake case with dots allowed, for example the p.* constants of the calc engine spec. Part of the primary key.';
comment on column tariff.parameters.parameter_value is 'Value of the parameter, numeric(12,3), in the unit named by value_unit.';
comment on column tariff.parameters.value_unit is 'Unit of parameter_value. Allowed values: rupees, percent (0 to 100), count (zero or a whole number), kg.';

comment on table tariff.tax_rules is 'GST rate per premium line of a rate card: resolves exact class and line first, then class with any line, then any class with that line, then any class and any line; a miss is an error. Card content: editable only while the card is a draft.';
comment on column tariff.tax_rules.rate_card_id is 'Rate card the rule belongs to; part of the primary key.';
comment on column tariff.tax_rules.vehicle_class_code is 'Vehicle class code the rule applies to, or the asterisk sentinel for any class. Part of the primary key.';
comment on column tariff.tax_rules.premium_line_code is 'Code of the calculation line the rule taxes, or the asterisk sentinel for any line. Part of the primary key.';
comment on column tariff.tax_rules.tax_group_code is 'Tax group the line belongs to (for example STD or GOODS_TP of the calc engine spec); never empty.';
comment on column tariff.tax_rules.rate_percent is 'GST rate of the group as a percentage, numeric(7,3), 0 to 100.';

comment on function tariff.cards_guard() is 'Trigger function enforcing the rate card lifecycle: only drafts can be deleted; id, code and creator are immutable; draft to validated to published only; validated cards are frozen; a published card may only have its valid_during closed.';
comment on function tariff.assert_rate_card_draft() is 'Trigger function for content tables: rejects INSERT, UPDATE and DELETE unless the parent rate card is a draft; an UPDATE checks both the old and the new card so a row cannot be moved between cards (a parent already gone during a cascade delete is allowed).';
comment on constraint ex_cards_published_no_overlap on tariff.cards is 'Business rule: published cards form one global timeline; two published cards may not have overlapping valid_during, scheduled (future) cards included.';
comment on constraint ck_cards_published on tariff.cards is 'Business rule: a published card has validity dates, a checksum and an approver who is not its creator (maker is not checker).';
comment on constraint ck_cards_validated on tariff.cards is 'Business rule: a card that has left draft must carry its content checksum.';
comment on constraint ck_cards_draft_checksum on tariff.cards is 'Business rule: a draft card has no checksum; the checksum is recorded at validation and cleared when the card returns to draft.';
comment on constraint ck_parameters_value_unit on tariff.parameters is 'Business rule: the unit is one of rupees, percent, count or kg.';
comment on constraint ck_parameters_percent_range on tariff.parameters is 'Business rule: a parameter in percent lies between 0 and 100.';
comment on constraint ck_parameters_count_range on tariff.parameters is 'Business rule: a parameter in count is a whole number, zero or more.';

comment on table tariff.guideline_cards is 'Common regulatory guideline config header (draft, validated, published): declares statutory locks/bounds for insurer overrides and effective-dated disclosure sections (e.g. legacy 2-section vs IRDAI 4-layer structure). Immutable once published except closing valid_during.';
comment on column tariff.guideline_cards.guideline_id is 'Primary key, UUID v7; referenced by quotes and insurer override cards. Immutable.';
comment on column tariff.guideline_cards.guideline_code is 'Business code of the guideline card (e.g. IRDAI-BASE-2022 or IRDAI-2026-4LAYER); unique and immutable.';
comment on column tariff.guideline_cards.status is 'Lifecycle state: draft, validated, or published.';
comment on column tariff.guideline_cards.valid_during is 'Half-open daterange [first day, day after last day) the guideline applies to; published guidelines never overlap.';
comment on column tariff.guideline_cards.checksum is 'Lowercase hex SHA-256 (64 chars) over canonical guideline content; required from validated on.';
comment on column tariff.guideline_cards.source_reference is 'Reference to the regulatory circular or source document; frozen at publication.';
comment on column tariff.guideline_cards.created_by_user_id is 'User who created (made) the guideline card; immutable.';
comment on column tariff.guideline_cards.approved_by_user_id is 'User who approved (checked) the guideline card; never equal to created_by_user_id.';
comment on column tariff.guideline_cards.created_at is 'UTC instant the guideline card was created; immutable.';

comment on table tariff.guideline_override_rules is 'Per-component mutability policy inside a guideline card: declares which items are locked (statutory), bounded ([min_value, max_value]), or overridable by insurers.';
comment on column tariff.guideline_override_rules.guideline_id is 'Guideline card this rule belongs to; part of primary key.';
comment on column tariff.guideline_override_rules.vehicle_class_code is 'Vehicle class code or asterisk sentinel for all classes; part of primary key.';
comment on column tariff.guideline_override_rules.target_kind is 'Kind of component governed: own_damage_rate, od_discount_percent, third_party_amount, parameter, tax_rule, or capability; part of primary key.';
comment on column tariff.guideline_override_rules.target_key is 'Specific key, line, or asterisk wildcard within target_kind; part of primary key.';
comment on column tariff.guideline_override_rules.mutability is 'Override policy: locked (insurer override forbidden), bounded (must lie within min/max), or overridable.';
comment on column tariff.guideline_override_rules.min_value is 'Optional inclusive minimum allowed when mutability is bounded.';
comment on column tariff.guideline_override_rules.max_value is 'Optional inclusive maximum allowed when mutability is bounded.';
comment on column tariff.guideline_override_rules.rule_note is 'Optional regulatory note explaining the rule.';

comment on table tariff.guideline_disclosure_rules is 'Effective-dated mapping from premium line codes to disclosure sections (e.g. legacy OD/TP or IRDAI 4-layer sections I-IV) and mandatory/option-form indicators.';
comment on column tariff.guideline_disclosure_rules.guideline_id is 'Guideline card this disclosure rule belongs to; part of primary key.';
comment on column tariff.guideline_disclosure_rules.vehicle_class_code is 'Vehicle class code or asterisk sentinel for all classes; part of primary key.';
comment on column tariff.guideline_disclosure_rules.premium_line_code is 'Premium line code or asterisk sentinel for default mapping; part of primary key.';
comment on column tariff.guideline_disclosure_rules.disclosure_section_code is 'Machine code of the disclosure section (e.g. section_1_tp, section_4_od).';
comment on column tariff.guideline_disclosure_rules.disclosure_section_label is 'Display heading of the disclosure section shown in UI and PDFs.';
comment on column tariff.guideline_disclosure_rules.sort_order is 'Display sort order of the disclosure section, zero or higher.';
comment on column tariff.guideline_disclosure_rules.is_mandatory is 'True when the line/section is statutorily mandatory (cannot be opted out).';
comment on column tariff.guideline_disclosure_rules.is_option_form_required is 'True when customer option form disclosure is required for this line/section.';

comment on table tariff.insurer_override_cards is 'Per-insurer pricing override card (draft, validated, published), constrained by a published guideline_card and non-overlapping per insurer.';
comment on column tariff.insurer_override_cards.insurer_override_id is 'Primary key, UUID v7; referenced by override rows and quotes. Immutable.';
comment on column tariff.insurer_override_cards.insurer_id is 'Insurer this override card applies to.';
comment on column tariff.insurer_override_cards.override_code is 'Unique business code of the insurer override card.';
comment on column tariff.insurer_override_cards.guideline_id is 'Published guideline card whose lock and bound rules constrain this override card.';
comment on column tariff.insurer_override_cards.status is 'Lifecycle state: draft, validated, or published.';
comment on column tariff.insurer_override_cards.valid_during is 'Half-open daterange the override card applies to; published cards for the same insurer never overlap.';
comment on column tariff.insurer_override_cards.checksum is 'Lowercase hex SHA-256 over canonical override card content; required from validated on.';
comment on column tariff.insurer_override_cards.source_reference is 'Source reference for the insurer rate sheet or filing.';
comment on column tariff.insurer_override_cards.created_by_user_id is 'User who created (made) the override card.';
comment on column tariff.insurer_override_cards.approved_by_user_id is 'User who approved (checked) the override card; never equal to created_by_user_id.';
comment on column tariff.insurer_override_cards.created_at is 'UTC instant the override card was created; immutable.';

comment on table tariff.insurer_own_damage_overrides is 'Per-insurer OD rate replacement or OD discount percentage over the base rate card, subject to active guideline bounds.';
comment on column tariff.insurer_own_damage_overrides.insurer_override_id is 'Parent insurer override card; part of primary key.';
comment on column tariff.insurer_own_damage_overrides.vehicle_class_code is 'Vehicle class overridden; part of primary key.';
comment on column tariff.insurer_own_damage_overrides.registration_zone is 'Zone code or hyphen wildcard; part of primary key.';
comment on column tariff.insurer_own_damage_overrides.powertrain is 'Powertrain (electric, non_electric, bio_fuel) or hyphen wildcard; part of primary key.';
comment on column tariff.insurer_own_damage_overrides.tariff_subclass is 'Tariff subclass or hyphen wildcard; part of primary key.';
comment on column tariff.insurer_own_damage_overrides.vehicle_age_slab is 'Age slab code or hyphen wildcard; part of primary key.';
comment on column tariff.insurer_own_damage_overrides.band_code is 'Band code or hyphen wildcard; part of primary key.';
comment on column tariff.insurer_own_damage_overrides.override_mode is 'Whether override_value is a replacement rate_percent or an insurer discount_percent.';
comment on column tariff.insurer_own_damage_overrides.override_value is 'Replacement OD rate or OD discount percentage (0 to 100, 3 decimals).';

comment on table tariff.insurer_parameter_overrides is 'Per-insurer parameter overrides (e.g. add-on % of IDV/OD rates or rider amounts) subject to active guideline bounds.';
comment on column tariff.insurer_parameter_overrides.insurer_override_id is 'Parent insurer override card; part of primary key.';
comment on column tariff.insurer_parameter_overrides.vehicle_class_code is 'Vehicle class code or asterisk sentinel for all classes; part of primary key.';
comment on column tariff.insurer_parameter_overrides.parameter_key is 'Parameter key overridden (e.g. addons.zero_dep_pct_of_od); part of primary key.';
comment on column tariff.insurer_parameter_overrides.parameter_value is 'Overriding parameter value (numeric(12,3)).';
comment on column tariff.insurer_parameter_overrides.value_unit is 'Unit of parameter_value: rupees, percent, count, or kg.';

comment on function tariff.guideline_cards_guard() is 'Trigger function enforcing the guideline_cards lifecycle and immutability once published.';
comment on function tariff.assert_guideline_draft() is 'Trigger function rejecting edits to guideline rule tables unless the parent guideline card is a draft.';
comment on function tariff.insurer_override_cards_guard() is 'Trigger function enforcing insurer_override_cards lifecycle and verifying guideline lock/bound compliance before leaving draft.';
comment on function tariff.assert_insurer_override_draft() is 'Trigger function rejecting edits to insurer override content tables unless the parent override card is a draft.';

select platform.comment_unlabelled_objects();
