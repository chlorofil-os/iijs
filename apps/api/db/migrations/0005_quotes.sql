-- 0005_quotes.sql
-- Quotes: 2 tables. A quote is a server-verified, fully immutable row; the only PII sits
-- in subjects (nullable so retention can null it without touching the quote).
--
-- Defaults taken:
--  * quotes may be inserted only against a published rate card whose checksum matches and whose
--    valid_during contains pricing_on.
--  * quotes.hidden_at is the one mutable column (design). Rows are never deleted.
--  * subjects.insured_name / vehicle_registration_number are nullable (PII erasure by UPDATE ... SET NULL
--    or by deleting the row); calculation_inputs/premium_lines jsonb must carry no PII (app rule, not checkable).
--  * rounding_policy is limited to the policies the engine implements.

create table quotes.quotes (
  quote_id                uuid          not null default platform.uuid_v7(),
  owner_user_id           uuid          not null,
  client_request_id       uuid          not null,
  source_workspace_id     uuid          not null,
  source_workspace_card_id uuid         not null,
  vehicle_class_code      text          not null,
  cover_type              text          not null,
  rate_card_id            uuid          not null,
  rate_card_checksum      text          not null,
  guideline_id            uuid          not null,
  guideline_checksum      text          not null,
  insurer_id              uuid,
  insurer_override_id     uuid,
  insurer_override_checksum text,
  engine_version          text          not null,
  rounding_policy         text          not null,
  pricing_on              date          not null,
  calculation_inputs      jsonb         not null,
  premium_lines           jsonb         not null,
  total_own_damage_amount numeric(12,2) not null,
  total_third_party_amount numeric(12,2) not null,
  net_premium_amount      numeric(12,2) not null,
  gst_total_amount        numeric(12,2) not null,
  final_premium_amount    numeric(12,2) not null,
  hidden_at               timestamptz,
  created_at              timestamptz   not null default now(),
  constraint pk_quotes primary key (quote_id),
  constraint fk_quotes_owner_user_id foreign key (owner_user_id) references iam.users (user_id) on delete restrict,
  constraint fk_quotes_vehicle_class_code foreign key (vehicle_class_code) references catalog.vehicle_classes (vehicle_class_code) on delete restrict,
  constraint fk_quotes_rate_card_id foreign key (rate_card_id) references tariff.cards (rate_card_id) on delete restrict,
  constraint fk_quotes_guideline_id foreign key (guideline_id) references tariff.guideline_cards (guideline_id) on delete restrict,
  constraint fk_quotes_insurer_id foreign key (insurer_id) references catalog.insurers (insurer_id) on delete restrict,
  constraint fk_quotes_insurer_override_id foreign key (insurer_override_id) references tariff.insurer_override_cards (insurer_override_id) on delete restrict,
  constraint uq_quotes_owner_user_id_client_request_id unique (owner_user_id, client_request_id),
  constraint ck_quotes_cover_type check (cover_type in ('comprehensive', 'liability_only', 'own_damage_only')),
  constraint ck_quotes_rounding_policy check (rounding_policy in ('LINE_HALF_UP', 'END_HALF_UP', 'WHOLE_RUPEE_HALF_UP')),
  constraint ck_quotes_rate_card_checksum check (rate_card_checksum ~ '^[0-9a-f]{64}$'),
  constraint ck_quotes_guideline_checksum check (guideline_checksum ~ '^[0-9a-f]{64}$'),
  constraint ck_quotes_insurer_override_checksum check (insurer_override_checksum is null or insurer_override_checksum ~ '^[0-9a-f]{64}$'),
  constraint ck_quotes_insurer_override_pair check ((insurer_override_id is null) = (insurer_override_checksum is null) and (insurer_override_id is null or insurer_id is not null)),
  constraint ck_quotes_engine_version check (btrim(engine_version) <> ''),
  constraint ck_quotes_calculation_inputs check (jsonb_typeof(calculation_inputs) = 'object'),
  constraint ck_quotes_calculation_inputs_keys check (
    platform.jsonb_has_keys(calculation_inputs, array['vehicle_class', 'policy_variant'])
    and calculation_inputs ->> 'vehicle_class' = vehicle_class_code
    and calculation_inputs ->> 'policy_variant' = cover_type
    and (not calculation_inputs ? 'as_of' or calculation_inputs ->> 'as_of' = to_char(pricing_on, 'YYYY-MM-DD'))),
  constraint ck_quotes_calculation_inputs_money check (
    platform.jsonb_paths_are_decimal_strings(calculation_inputs,
      array['insured_value', 'kit_value', 'cpa_amount', 'accessories_value', 'zero_dep.amount', 'zero_dep.engine_protector', 'zero_dep.consumable', 'zero_dep.towing'])),
  constraint ck_quotes_calculation_inputs_no_pii check (not calculation_inputs ?| array['insured_name', 'vehicle_no', 'vehicle_registration_number',
    'registration_number', 'mobile', 'mobile_number', 'phone', 'email', 'email_address', 'address', 'pan', 'aadhaar']),
  constraint ck_quotes_premium_lines check (platform.jsonb_array_of_objects_ok(premium_lines, array['code', 'amount', 'tax_group'], array['amount', 'base'], 2)),
  constraint ck_quotes_amounts check (total_own_damage_amount >= 0 and total_third_party_amount >= 0 and net_premium_amount >= 0 and gst_total_amount >= 0 and final_premium_amount >= 0),
  constraint ck_quotes_final_premium check (final_premium_amount = net_premium_amount + gst_total_amount)
);
create index ix_quotes_owner_user_id_created_at on quotes.quotes (owner_user_id, created_at desc);
create index ix_quotes_source_workspace_id_source_workspace_card_id on quotes.quotes (source_workspace_id, source_workspace_card_id);
create index ix_quotes_vehicle_class_code on quotes.quotes (vehicle_class_code);
create index ix_quotes_rate_card_id on quotes.quotes (rate_card_id);
create index ix_quotes_guideline_id on quotes.quotes (guideline_id);
create index ix_quotes_insurer_id on quotes.quotes (insurer_id);
create index ix_quotes_insurer_override_id on quotes.quotes (insurer_override_id);

create function quotes.quotes_verify_rate_card() returns trigger language plpgsql as $$
declare
  card record;
  guide record;
  override_card record;
begin
  select status, checksum, valid_during into card from tariff.cards where rate_card_id = new.rate_card_id;
  if card.status is distinct from 'published' or card.checksum is distinct from new.rate_card_checksum then
    raise exception 'quote must reference a published rate card with a matching checksum' using errcode = 'check_violation';
  end if;
  if not (card.valid_during @> new.pricing_on) then
    raise exception 'quote pricing_on % is outside the validity % of the rate card', new.pricing_on, card.valid_during using errcode = 'check_violation';
  end if;
  select status, checksum, valid_during into guide from tariff.guideline_cards where guideline_id = new.guideline_id;
  if guide.status is distinct from 'published' or guide.checksum is distinct from new.guideline_checksum then
    raise exception 'quote must reference a published guideline card with a matching checksum' using errcode = 'check_violation';
  end if;
  if not (guide.valid_during @> new.pricing_on) then
    raise exception 'quote pricing_on % is outside the validity % of the guideline card', new.pricing_on, guide.valid_during using errcode = 'check_violation';
  end if;
  if new.insurer_override_id is not null then
    select insurer_id, guideline_id, status, checksum, valid_during into override_card
      from tariff.insurer_override_cards where insurer_override_id = new.insurer_override_id;
    if override_card.status is distinct from 'published' or override_card.checksum is distinct from new.insurer_override_checksum then
      raise exception 'quote must reference a published insurer override card with a matching checksum' using errcode = 'check_violation';
    end if;
    if override_card.insurer_id is distinct from new.insurer_id or override_card.guideline_id is distinct from new.guideline_id then
      raise exception 'quote insurer_override_id does not match quote insurer_id or guideline_id' using errcode = 'check_violation';
    end if;
    if not (override_card.valid_during @> new.pricing_on) then
      raise exception 'quote pricing_on % is outside the validity % of the insurer override card', new.pricing_on, override_card.valid_during using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
create trigger trigger_quotes_verify_rate_card before insert on quotes.quotes
  for each row execute function quotes.quotes_verify_rate_card();
create trigger trigger_quotes_restrict before update on quotes.quotes
  for each row execute function platform.restrict_update('hidden_at');
create trigger trigger_quotes_no_delete before delete on quotes.quotes
  for each row execute function platform.forbid_delete();
create trigger trigger_quotes_no_truncate before truncate on quotes.quotes
  for each statement execute function platform.forbid_truncate();

create table quotes.subjects (
  quote_id                    uuid        not null,
  insured_name                text,
  vehicle_registration_number text,
  created_at                  timestamptz not null default now(),
  constraint pk_subjects primary key (quote_id),
  constraint fk_subjects_quote_id foreign key (quote_id) references quotes.quotes (quote_id) on delete cascade
);
create trigger trigger_subjects_restrict before update on quotes.subjects
  for each row execute function platform.restrict_update('insured_name', 'vehicle_registration_number');

-- ================================================================ comments
comment on table quotes.quotes is 'Server-verified premium quote: the inputs, the line-by-line breakdown and the totals the engine produced, pinned to one published rate card by id and checksum. Fully immutable except hidden_at; never deleted. Inserted only by the quote endpoint (owner user), only against a published rate card with a matching checksum.';
comment on column quotes.quotes.quote_id is 'Primary key, UUID v7 minted by the server.';
comment on column quotes.quotes.owner_user_id is 'User who requested the quote; row level security scopes access to this user.';
comment on column quotes.quotes.client_request_id is 'Idempotency key: UUID v4 minted by the client for the request; unique per owner so a retried request does not create a second quote.';
comment on column quotes.quotes.source_workspace_id is 'UUID of the client workspace the quote was calculated from (client-minted, not a foreign key).';
comment on column quotes.quotes.source_workspace_card_id is 'UUID of the workspace card the quote was calculated from (client-minted, not a foreign key). Recalculating an edited card creates a new quote with the same value.';
comment on column quotes.quotes.vehicle_class_code is 'Vehicle class quoted, from catalog.vehicle_classes.';
comment on column quotes.quotes.cover_type is 'Policy package quoted. Allowed values: comprehensive, liability_only (third party only; booking term SATP), own_damage_only (stand-alone own damage, two-wheeler and private car; booking term SAOD).';
comment on column quotes.quotes.rate_card_id is 'Published rate card the quote was priced with.';
comment on column quotes.quotes.rate_card_checksum is 'Copy of the rate card checksum (SHA-256 hex, 64 characters) at quote time; must equal the card checksum at insert.';
comment on column quotes.quotes.guideline_id is 'Published regulatory guideline card governing statutory locks/bounds and disclosure grouping at quote time.';
comment on column quotes.quotes.guideline_checksum is 'Copy of the guideline card checksum (SHA-256 hex, 64 characters) at quote time.';
comment on column quotes.quotes.insurer_id is 'Selected insurer when quoted for a specific insurer; NULL for base-tariff quotes.';
comment on column quotes.quotes.insurer_override_id is 'Published insurer override card applied when present; NULL when base tariff is used.';
comment on column quotes.quotes.insurer_override_checksum is 'Copy of the insurer override card checksum (SHA-256 hex, 64 characters); NULL iff insurer_override_id is NULL.';
comment on column quotes.quotes.engine_version is 'Version string of the calculation engine that produced the quote, for example 2.0.0; never empty.';
comment on column quotes.quotes.rounding_policy is 'Rounding policy applied. Allowed values: LINE_HALF_UP (round each line half up, default), END_HALF_UP (round once at the end), WHOLE_RUPEE_HALF_UP (2 dp lines plus round_off line to nearest rupee).';
comment on column quotes.quotes.pricing_on is 'Calendar date the quote is priced as of (the as-of input of the calculation engine, ISO date, IST business date). Optional in the calculation request.';
comment on column quotes.quotes.calculation_inputs is 'JSON object of the validated engine inputs (the QuoteRequest of the calculation engine spec, flat keys). Must carry vehicle_class and policy_variant equal to vehicle_class_code and cover_type, and as_of equal to pricing_on when present; money inputs (insured_value, kit_value, cpa_amount, accessories_value, zero_dep amounts) are decimal strings; keys that look like personal data are rejected, other personal data is an application rule. Other keys are free. Not granted to the read-only role.';
comment on column quotes.quotes.premium_lines is 'JSON array of the engine breakdown lines, never empty; every line is an object with code, amount and tax_group, and amount (and base when present) is a JSON string with 2 decimals, never a JSON number. Must carry no personal data.';
comment on column quotes.quotes.total_own_damage_amount is 'Total own damage premium in INR, numeric(12,2), zero or more.';
comment on column quotes.quotes.total_third_party_amount is 'Total third party premium in INR, numeric(12,2), zero or more.';
comment on column quotes.quotes.net_premium_amount is 'Premium before GST in INR, numeric(12,2).';
comment on column quotes.quotes.gst_total_amount is 'Total GST charged in INR, numeric(12,2).';
comment on column quotes.quotes.final_premium_amount is 'Payable premium in INR, numeric(12,2); always net_premium_amount plus gst_total_amount.';
comment on column quotes.quotes.hidden_at is 'UTC instant the owner hid the quote from history (soft delete). NULL means visible. The only updatable column.';
comment on column quotes.quotes.created_at is 'UTC instant the quote was created; set by the database.';

comment on table quotes.subjects is 'Personal data of a quote (insured name and vehicle registration number), kept apart so retention can erase it without touching the quote. One row per quote, nullable values; deleted after the retention period (2 years). Written by the quote endpoint.';
comment on column quotes.subjects.quote_id is 'Quote the subject belongs to; primary key; deleted with the quote.';
comment on column quotes.subjects.insured_name is 'Name of the insured person, free text; PII. NULL when not entered or erased.';
comment on column quotes.subjects.vehicle_registration_number is 'Vehicle registration number as entered, free text; PII. NULL when not entered or erased.';
comment on column quotes.subjects.created_at is 'UTC instant the row was created; set by the database.';

comment on function quotes.quotes_verify_rate_card() is 'Trigger function: a quote must reference a published rate card, guideline card, and (when present) insurer override card with matching checksums and valid_during containing pricing_on.';
comment on constraint ck_quotes_final_premium on quotes.quotes is 'Business rule: final premium equals net premium plus total GST.';
comment on constraint uq_quotes_owner_user_id_client_request_id on quotes.quotes is 'Idempotency rule: one quote per owner and client request id.';

select platform.comment_unlabelled_objects();
