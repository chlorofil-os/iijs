-- 0006_partners_kyc.sql
-- Partners and KYC: 3 tables (partners.partners, partners.kyc, partners.tax_profiles).
--
-- No GLOBAL uniqueness on a partner-scoped business key (override a):
--  * kyc.pan_hash (HMAC-SHA-256 of the PAN, keyed with a server pepper) is NOT
--    unique; duplicate-PAN detection across partners is partners.pan_hash_taken_elsewhere(), a
--    SECURITY DEFINER boolean function owned by calc_definer (created in 0010).
--    A unique index would reveal another partner's PAN through the unique-violation error
--    (RLS does not hide unique checks).
--  * partners.partner_code is system generated from a sequence (not an owner-chosen key) and
--    partners.user_id is the owner identity itself: both stay unique.
-- Secret columns follow the naming rule (*_hash / *_encrypted): pan_encrypted, pan_hash,
-- bank_account_encrypted.
-- The full Aadhaar number is never stored (specs/05 section 6, specs/11 section 3 M-3): only
-- kyc.aadhaar_last_four_digits, nullable.
-- tax_profiles carries the lower or nil deduction certificate in four lower_deduction_* columns
-- that are all set or all NULL (specs/11 section 3 M-2). Rate range, limit above zero and the
-- validity inside one tax year are checked by the app (specs/18 PRT-03), not here.
-- Defaults taken:
--  * tax_profiles.pan_status in (valid, invalid, missing) (design lists no values).
--  * lower_deduction_* types (confirm): certificate number text, rate numeric(7,3), validity
--    daterange, limit numeric(12,2), following the column naming rules of specs/05 section 0.

create sequence partners.partner_code_sequence as bigint minvalue 1 start 1;

create table partners.partners (
  partner_id              uuid        not null default platform.uuid_v7(),
  user_id                 uuid        not null,
  partner_code            text        not null default lpad(nextval('partners.partner_code_sequence')::text, 6, '0'),
  parent_partner_id       uuid,
  partner_type            text        not null,
  is_self_booking_enabled boolean     not null default true,
  status                  text        not null default 'draft',
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint pk_partners primary key (partner_id),
  constraint fk_partners_user_id foreign key (user_id) references iam.users (user_id) on delete restrict,
  constraint fk_partners_parent_partner_id foreign key (parent_partner_id) references partners.partners (partner_id) on delete restrict,
  constraint uq_partners_user_id unique (user_id),
  constraint uq_partners_partner_code unique (partner_code),
  constraint ck_partners_partner_code check (partner_code ~ '^[0-9]{6,}$'),
  constraint ck_partners_parent_not_self check (parent_partner_id is null or parent_partner_id <> partner_id),
  constraint ck_partners_partner_type check (partner_type in ('sales_person', 'dealer', 'advisor')),
  constraint ck_partners_status check (status in ('draft', 'pending_kyc', 'rejected', 'active', 'inactive', 'suspended', 'terminated'))
);
create index ix_partners_parent_partner_id on partners.partners (parent_partner_id);
alter sequence partners.partner_code_sequence owned by partners.partners.partner_code;
create function partners.partners_check_parent_acyclic() returns trigger language plpgsql as $$
declare
  cycle_found boolean;
begin
  if new.parent_partner_id is null then
    return new;
  end if;
  with recursive chain(pid) as (
    select new.parent_partner_id
    union all
    select p.parent_partner_id from partners.partners p join chain c on p.partner_id = c.pid
     where p.parent_partner_id is not null and p.partner_id <> new.partner_id
  )
  select exists (select 1 from chain where pid = new.partner_id) into cycle_found;
  if cycle_found then
    raise exception 'partners: virtual reporting hierarchy cycle detected for partner %', new.partner_id using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger trigger_partners_parent_acyclic before insert or update of parent_partner_id on partners.partners
  for each row execute function partners.partners_check_parent_acyclic();
create trigger trigger_partners_freeze before update on partners.partners
  for each row execute function platform.freeze_columns('partner_id', 'user_id', 'partner_code', 'created_at');
create trigger trigger_partners_updated_at before update on partners.partners
  for each row execute function platform.set_updated_at();
create trigger trigger_partners_no_delete before delete on partners.partners
  for each row execute function platform.forbid_delete();

create table partners.kyc (
  partner_id               uuid        not null,
  pan_encrypted            bytea       not null,
  pan_hash                 text        not null,
  aadhaar_last_four_digits text,
  bank_account_encrypted   bytea       not null,
  ifsc_code                text        not null,
  bank_name                text        not null,
  account_holder_name      text        not null,
  address_line_1           text        not null,
  address_line_2           text,
  city                     text        not null,
  state_code               text        not null,
  pin_code                 text        not null,
  licence_number           text,
  licence_expires_on       date,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  constraint pk_kyc primary key (partner_id),
  constraint fk_kyc_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint ck_kyc_pan_encrypted check (octet_length(pan_encrypted) > 0),
  constraint ck_kyc_bank_account_encrypted check (octet_length(bank_account_encrypted) > 0),
  constraint ck_kyc_pan_hash check (pan_hash ~ '^[0-9a-f]{64}$'),
  constraint ck_kyc_aadhaar_last_four_digits check (aadhaar_last_four_digits is null or aadhaar_last_four_digits ~ '^[0-9]{4}$'),
  constraint ck_kyc_ifsc_code check (ifsc_code ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  constraint ck_kyc_pin_code check (pin_code ~ '^[0-9]{6}$'),
  constraint ck_kyc_state_code check (char_length(state_code) between 2 and 3),
  constraint ck_kyc_names check (btrim(bank_name) <> '' and btrim(account_holder_name) <> '' and btrim(address_line_1) <> '' and btrim(city) <> ''
    and (address_line_2 is null or btrim(address_line_2) <> '') and (licence_number is null or btrim(licence_number) <> ''))
);
create index ix_kyc_pan_hash on partners.kyc (pan_hash);
create trigger trigger_kyc_freeze before update on partners.kyc
  for each row execute function platform.freeze_columns('partner_id', 'created_at');
create trigger trigger_kyc_updated_at before update on partners.kyc
  for each row execute function platform.set_updated_at();
create trigger trigger_kyc_no_delete before delete on partners.kyc
  for each row execute function platform.forbid_delete();

create table partners.tax_profiles (
  tax_profile_id    uuid        not null default platform.uuid_v7(),
  partner_id        uuid        not null,
  valid_during      daterange   not null,
  tax_category      text        not null,
  pan_status        text        not null,
  tds_section       text        not null,
  lower_deduction_certificate_number text,
  lower_deduction_rate_percent       numeric(7,3),
  lower_deduction_valid_during       daterange,
  lower_deduction_limit_amount       numeric(12,2),
  is_gst_registered boolean     not null,
  gstin             text,
  state_code        text        not null,
  created_at        timestamptz not null default now(),
  constraint pk_tax_profiles primary key (tax_profile_id),
  constraint fk_tax_profiles_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint ex_tax_profiles_no_overlap exclude using gist (partner_id with =, valid_during with &&),
  constraint ck_tax_profiles_valid_during check (not isempty(valid_during) and not lower_inf(valid_during)),
  constraint ck_tax_profiles_tax_category check (tax_category in ('individual', 'company', 'huf', 'other')),
  constraint ck_tax_profiles_pan_status check (pan_status in ('valid', 'invalid', 'missing')),
  constraint ck_tax_profiles_tds_section check (btrim(tds_section) <> ''),
  constraint ck_tax_profiles_lower_deduction check (num_nonnulls(lower_deduction_certificate_number, lower_deduction_rate_percent,
    lower_deduction_valid_during, lower_deduction_limit_amount) in (0, 4)),
  constraint ck_tax_profiles_gstin check ((is_gst_registered and gstin is not null and gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$')
    or (not is_gst_registered and gstin is null)),
  constraint ck_tax_profiles_state_code check (char_length(state_code) between 2 and 3)
);
create trigger trigger_tax_profiles_close_only before update on partners.tax_profiles
  for each row execute function platform.allow_close_only();
create trigger trigger_tax_profiles_no_delete before delete on partners.tax_profiles
  for each row execute function platform.forbid_delete();

-- ================================================================ comments
comment on sequence partners.partner_code_sequence is 'Supplies the next partner_code (zero-padded to 6 digits). Owned by partners.partners.partner_code; gaps are possible after rolled-back inserts.';

comment on table partners.partners is 'Business identity of a partner (sales person, dealer or advisor): a 1:1 profile of an iam.users row. Never deleted; partner_code and user are never reused. Status transitions are audited. Written by staff through the app.';
comment on column partners.partners.partner_id is 'Primary key, UUID v7; the partner_id stored by policies, commission and documents. Immutable.';
comment on column partners.partners.user_id is 'The user this partner profile belongs to; unique (one partner per user) and immutable.';
comment on column partners.partners.partner_code is 'System-generated business code: 6 or more digits, zero-padded from the sequence, for example 000001; unique and immutable. Never chosen by users.';
comment on column partners.partners.parent_partner_id is 'Optional parent partner id forming an acyclic virtual reporting hierarchy for internal MIS roll-ups and visualization only (no override commissions). NULL for top-level partners.';
comment on column partners.partners.partner_type is 'Kind of partner. Allowed values: sales_person (the default kind), dealer, advisor. Used by commission rules.';
comment on column partners.partners.is_self_booking_enabled is 'Whether this partner is allowed to self-book MIS policies and convert quotes to policies (subject to global platform.settings toggle). Default true.';
comment on column partners.partners.status is 'Partner lifecycle state. Allowed values: draft, pending_kyc, rejected, active, inactive, suspended, terminated. Changes are written to the audit log.';
comment on column partners.partners.created_at is 'UTC instant the partner row was created; set by the database, immutable.';
comment on column partners.partners.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on table partners.kyc is 'Know-your-customer (KYC) data of a partner, one row per partner: PAN and bank account (encrypted), the last four Aadhaar digits, address and licence. Admin-editable by staff only; never deleted. Not readable by the read-only role and not writable by partners.';
comment on column partners.kyc.partner_id is 'Partner the KYC data belongs to; primary key, one row per partner.';
comment on column partners.kyc.pan_encrypted is 'Permanent Account Number (PAN) encrypted with AES-GCM (key-version prefix). Secret; not empty.';
comment on column partners.kyc.pan_hash is 'Keyed HMAC-SHA-256 hex (64 characters) of the PAN, for duplicate-PAN detection without decrypting. Deliberately not unique; cross-partner duplicates are found with partners.pan_hash_taken_elsewhere(). Secret.';
comment on column partners.kyc.aadhaar_last_four_digits is 'Last four digits of the Aadhaar number, for display and matching; the full Aadhaar number is never stored. NULL when no Aadhaar is recorded.';
comment on column partners.kyc.bank_account_encrypted is 'Bank account number encrypted with AES-GCM (key-version prefix); one account per partner. Secret; not empty.';
comment on column partners.kyc.ifsc_code is 'Indian Financial System Code (IFSC) of the bank branch: 4 capital letters, the digit 0, then 6 letters or digits.';
comment on column partners.kyc.bank_name is 'Name of the bank, free text; never empty.';
comment on column partners.kyc.account_holder_name is 'Name of the bank account holder as on the account, free text; never empty.';
comment on column partners.kyc.address_line_1 is 'First line of the postal address; never empty.';
comment on column partners.kyc.address_line_2 is 'Second line of the postal address. NULL when not needed; never blank.';
comment on column partners.kyc.city is 'City of the postal address; never empty.';
comment on column partners.kyc.state_code is 'State or union-territory code from the official GST state code list (2 or 3 characters). Whether the 2-digit numeric code or the short code is stored is to be confirmed.';
comment on column partners.kyc.pin_code is 'Postal index number (PIN) of the address, exactly 6 digits.';
comment on column partners.kyc.licence_number is 'Licence number of the partner, free text. NULL when the partner has none; never blank.';
comment on column partners.kyc.licence_expires_on is 'Calendar date (ISO) the licence expires. NULL when unknown or no licence.';
comment on column partners.kyc.created_at is 'UTC instant the row was created; set by the database, immutable.';
comment on column partners.kyc.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on table partners.tax_profiles is 'Effective-dated tax profile of a partner (TDS category and section, PAN status, GST registration). Versioned: the only update is closing valid_during; periods of one partner never overlap; never deleted. Written by finance.';
comment on column partners.tax_profiles.tax_profile_id is 'Primary key, UUID v7.';
comment on column partners.tax_profiles.partner_id is 'Partner the profile belongs to.';
comment on column partners.tax_profiles.valid_during is 'Dates the profile applies to, half-open daterange with a finite lower bound; no overlap per partner. The only updatable column (closing an open upper bound).';
comment on column partners.tax_profiles.tax_category is 'Tax category of the partner for tax deduction at source (TDS). Allowed values: individual, company, huf (Hindu undivided family), other. Matches commission.tax_rates.tax_category.';
comment on column partners.tax_profiles.pan_status is 'State of the partner PAN for TDS rate selection. Allowed values: valid, invalid, missing (a missing PAN attracts the higher TDS rate).';
comment on column partners.tax_profiles.tds_section is 'TDS section code under which tax is deducted from the partner commission; never empty. Validated against commission.tax_rates by the app.';
comment on column partners.tax_profiles.lower_deduction_certificate_number is 'Number of the lower or nil deduction certificate issued to the partner by the tax department, free text. NULL when the partner has no certificate; set together with the other three lower_deduction columns.';
comment on column partners.tax_profiles.lower_deduction_rate_percent is 'TDS rate of the certificate as a percentage, numeric(7,3); 0 for a nil deduction certificate. Replaces the commission.tax_rates rate while the certificate is valid and its limit is not used up. NULL when there is no certificate.';
comment on column partners.tax_profiles.lower_deduction_valid_during is 'Dates the certificate is valid for, as a daterange; it lies within one tax year (checked by the app). Compared with the posting date of a commission entry. NULL when there is no certificate.';
comment on column partners.tax_profiles.lower_deduction_limit_amount is 'Amount in INR, numeric(12,2), up to which the certificate rate applies. The amount already used is not stored here; it is summed from commission.entries. NULL when there is no certificate.';
comment on column partners.tax_profiles.is_gst_registered is 'True when the partner is registered for GST; then gstin is required, otherwise gstin must be NULL.';
comment on column partners.tax_profiles.gstin is 'Goods and Services Tax Identification Number (GSTIN, 15 characters). NULL exactly when is_gst_registered is false.';
comment on column partners.tax_profiles.state_code is 'State or union-territory code from the official GST state code list (2 or 3 characters), used for place of supply. Whether the 2-digit numeric code or the short code is stored is to be confirmed.';
comment on column partners.tax_profiles.created_at is 'UTC instant the profile row was created; set by the database.';

comment on constraint ex_tax_profiles_no_overlap on partners.tax_profiles is 'Business rule: tax profiles of one partner never overlap in time (btree_gist exclusion on partner_id and valid_during).';
comment on constraint ck_tax_profiles_gstin on partners.tax_profiles is 'Business rule: a GST-registered partner has a well-formed 15-character GSTIN; an unregistered partner has none.';
comment on constraint ck_tax_profiles_lower_deduction on partners.tax_profiles is 'Business rule: the four lower deduction certificate columns (number, rate, validity, limit) are all set or all NULL.';
comment on function partners.partners_check_parent_acyclic() is 'Trigger function rejecting cycles in the virtual partners.partners.parent_partner_id reporting hierarchy.';

select platform.comment_unlabelled_objects();
