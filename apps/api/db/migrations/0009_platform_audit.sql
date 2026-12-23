-- 0009_platform_audit.sql
-- Platform: 5 tables (audit_log, setting_definitions, settings, number_sequences, documents) plus schema_migrations
-- (created by the runner). Shared helper functions live in this schema (0001).
--
-- Defaults taken:
--  * audit_log.entity_id is text (entities have uuid ids, but settings are keyed by text).
--    action_name is shape-checked (lower snake / dotted), not enumerated: the list of events
--    grows with the app. actor_role_name is a role name or 'system'. field_changes/metadata default '{}'.
--  * audit_log is INSERT-only: trigger on UPDATE/DELETE/TRUNCATE, and no grant to calc_app.
--  * documents: exactly one of partner_id / policy_id / quote_id is set (CHECK). Uniqueness
--    (owner, document_type, version_number) is one plain UNIQUE per owner column (NULLs never collide),
--    which also serves as the FK covering index.
--  * number_sequences: a new row starts at 0, the only legal UPDATE is last_issued_number + 1 (gapless numbering);
--    rows are never deleted. sequence_scope is a series name, optionally followed by a colon and the uuid of the
--    owner of the series: invoices are numbered per supplier as invoice:<partner_id> (specs/11 section 3 M-8,
--    specs/04 section 5). The owner is not a foreign key (platform sits below partners); the shape is CHECKed.
--    (confirm: the owner part is limited to a lower-case uuid, the only form the specs use.)
--  * settings: each key must be registered in setting_definitions (expected JSON type), checked by trigger.

create table platform.audit_log (
  audit_log_id    bigint      generated always as identity (sequence name platform.audit_log_sequence),
  occurred_at     timestamptz not null default now(),
  actor_user_id   uuid,
  actor_role_name text,
  ip_address      inet,
  request_id      text,
  action_name     text        not null,
  entity_type     text        not null,
  entity_id       text,
  field_changes   jsonb       not null default '{}',
  metadata        jsonb       not null default '{}',
  constraint pk_audit_log primary key (audit_log_id),
  constraint fk_audit_log_actor_user_id foreign key (actor_user_id) references iam.users (user_id) on delete restrict,
  constraint ck_audit_log_action_name check (action_name ~ '^[a-z][a-z0-9_.]*$'),
  constraint ck_audit_log_entity_type check (entity_type ~ '^[a-z][a-z0-9_]*$'),
  constraint ck_audit_log_actor_role_name check (actor_role_name is null or actor_role_name in
    ('customer', 'agent', 'partner', 'operations', 'finance', 'tariff_admin', 'super_admin', 'system')),
  constraint ck_audit_log_json_objects check (jsonb_typeof(field_changes) = 'object' and jsonb_typeof(metadata) = 'object'),
  constraint ck_audit_log_field_changes check (platform.jsonb_values_are_objects_with_keys(field_changes, array['old', 'new', 'changed'])),
  constraint ck_audit_log_metadata check (platform.jsonb_keys_are_strings(metadata, array['method', 'reason', 'target_hash']))
);
create index ix_audit_log_entity_type_entity_id_audit_log_id on platform.audit_log (entity_type, entity_id, audit_log_id);
create index ix_audit_log_occurred_at on platform.audit_log (occurred_at);
create index ix_audit_log_actor_user_id on platform.audit_log (actor_user_id);
create trigger trigger_audit_log_immutable before update or delete on platform.audit_log
  for each row execute function platform.forbid_mutation();
create trigger trigger_audit_log_no_truncate before truncate on platform.audit_log
  for each statement execute function platform.forbid_truncate();

-- Registry of the settings that may exist: one row per key with the JSON type its value must have.
create table platform.setting_definitions (
  setting_key        text not null,
  expected_json_type text not null,
  description        text not null,
  constraint pk_setting_definitions primary key (setting_key),
  constraint ck_setting_definitions_setting_key check (setting_key ~ '^[a-z][a-z0-9_.]*$'),
  constraint ck_setting_definitions_expected_json_type check (expected_json_type in ('string', 'number', 'boolean', 'array', 'object')),
  constraint ck_setting_definitions_description check (btrim(description) <> '')
);
create trigger trigger_setting_definitions_restrict before update on platform.setting_definitions
  for each row execute function platform.restrict_update('description');
create trigger trigger_setting_definitions_no_delete before delete on platform.setting_definitions
  for each row execute function platform.forbid_delete();
create trigger trigger_setting_definitions_no_truncate before truncate on platform.setting_definitions
  for each statement execute function platform.forbid_truncate();

-- Only keys that the specs name: supplier legal details (04 section on GST, 05 settings row, 09 needs-input list),
-- staff OAuth domain list (05) and the invoice prefix (04). Feature flags are named without keys and a default
-- CPA amount belongs in tariff.parameters, so neither is registered.
insert into platform.setting_definitions (setting_key, expected_json_type, description) values
  ('supplier.gstin', 'string', 'GSTIN of the company, the supplier of record on commission invoices.'),
  ('supplier.pan', 'string', 'PAN of the company.'),
  ('supplier.state_code', 'string', 'State code of the company, the reference for place of supply (default Odisha, 21; to be confirmed).'),
  ('supplier.sac_code', 'string', 'Service accounting code (SAC) printed on commission invoices (default 997161).'),
  ('supplier.is_reverse_charge', 'boolean', 'Whether commission invoices default to reverse charge (false = Forward Charge default).'),
  ('auth.staff_oauth_domains', 'array', 'Email domains/tenants allowed for staff OAuth/OIDC workspace sign-in, as a JSON array of strings.'),
  ('auth.oauth_providers', 'object', 'Configured OAuth/OIDC provider adapters (Google, Microsoft, etc.) and non-secret issuer/client settings.'),
  ('invoice.prefix', 'string', 'Prefix of the gapless invoice number, ahead of the financial year and serial.'),
  ('notifications.otp_provider', 'object', 'Configured SMS/WhatsApp OTP provider adapter and non-secret sender/DLT/template metadata.'),
  ('notifications.email_provider', 'object', 'Configured transactional email provider adapter and non-secret sender metadata.'),
  ('branding.app_config', 'object', 'Runtime branding, PWA manifest metadata, support/GRO contact, IRDAI licence disclosures, and T&C/DPDP privacy URLs.'),
  ('branding.landing_config', 'object', 'SaaS-owner configuration for optional public landing/marketing page (disabled by default).'),
  ('quotes.validity_days', 'number', 'Default illustration validity period in days printed on Quote PDFs (default 15).'),
  ('quotes.qr_verification_enabled', 'boolean', 'Whether non-PII signed QR verification on Quote PDFs is enabled (default false).'),
  ('mis.cut_and_pay_config', 'object', 'Admin configuration for cut-and-pay policy settlement and TDS/clawback offset behaviour.'),
  ('mis.reporting_date_basis', 'string', 'Default reporting/commission period date basis (coalesce_issued_start or policy_start_on).'),
  ('mis.virtual_hierarchy_enabled', 'boolean', 'Whether internal virtual reporting hierarchy roll-ups and visualizations are enabled.'),
  ('mis.partner_kyc_gates', 'object', 'Required KYC/POSP verification documents per partner_type and inactive-login read-only rule.'),
  ('mis.renewal_reminders_config', 'object', 'Admin configuration for renewal due tracking and automated reminder schedule (e.g. 45/30/15/7 days).'),
  ('mis.partner_self_booking_enabled', 'boolean', 'Global default toggle allowing active partners to self-book MIS policies and convert quotes.'),
  ('i18n.locale_config', 'object', 'Default and active i18n/l10n locales (e.g. en default; hi, or pluggable).'),
  ('security.encryption_config', 'object', 'Install-time encryption-at-rest and public-key envelope configuration (private keys never stored).');

create table platform.settings (
  setting_key        text        not null,
  setting_value      jsonb       not null,
  updated_by_user_id uuid,
  updated_at         timestamptz not null default now(),
  constraint pk_settings primary key (setting_key),
  constraint fk_settings_setting_key foreign key (setting_key) references platform.setting_definitions (setting_key) on delete restrict,
  constraint fk_settings_updated_by_user_id foreign key (updated_by_user_id) references iam.users (user_id) on delete restrict,
  constraint ck_settings_setting_key check (setting_key ~ '^[a-z][a-z0-9_.]*$'),
  constraint ck_settings_setting_value check (jsonb_typeof(setting_value) <> 'null')
);
create index ix_settings_updated_by_user_id on platform.settings (updated_by_user_id);
create function platform.settings_check_type() returns trigger language plpgsql as $$
declare expected_type text;
begin
  select expected_json_type into expected_type from platform.setting_definitions where setting_key = new.setting_key;
  -- an unregistered key is left to the foreign key, which names the real problem
  if expected_type is not null and jsonb_typeof(new.setting_value) <> expected_type then
    raise exception 'setting % must be a JSON %, got %', new.setting_key, expected_type, jsonb_typeof(new.setting_value)
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger trigger_settings_check_type before insert or update on platform.settings
  for each row execute function platform.settings_check_type();
create trigger trigger_settings_updated_at before update on platform.settings
  for each row execute function platform.set_updated_at();
create trigger trigger_settings_no_delete before delete on platform.settings
  for each row execute function platform.forbid_delete();

create table platform.number_sequences (
  sequence_scope     text        not null,
  financial_year     text        not null,
  last_issued_number bigint      not null default 0,
  updated_at         timestamptz not null default now(),
  constraint pk_number_sequences primary key (sequence_scope, financial_year),
  constraint ck_number_sequences_sequence_scope check (btrim(sequence_scope) <> ''),
  constraint ck_number_sequences_sequence_scope_format check (sequence_scope ~ '^[a-z][a-z0-9_]*(:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$'),
  constraint ck_number_sequences_financial_year check (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  constraint ck_number_sequences_financial_year_span check (case when financial_year ~ '^[0-9]{4}-[0-9]{2}$'
    then (substr(financial_year, 1, 4)::integer + 1) % 100 = substr(financial_year, 6, 2)::integer else false end),
  constraint ck_number_sequences_last_issued_number check (last_issued_number >= 0)
);
create function platform.number_sequences_guard() returns trigger language plpgsql as $$
begin
  if new.sequence_scope <> old.sequence_scope or new.financial_year <> old.financial_year or new.last_issued_number <> old.last_issued_number + 1 then
    raise exception 'number_sequences: last_issued_number may only advance by exactly 1 (gapless)' using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
create function platform.number_sequences_check_insert() returns trigger language plpgsql as $$
begin
  if new.last_issued_number <> 0 then
    raise exception 'number_sequences: a new counter starts at 0 (gapless); got %', new.last_issued_number using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
create trigger trigger_number_sequences_check_insert before insert on platform.number_sequences
  for each row execute function platform.number_sequences_check_insert();
create trigger trigger_number_sequences_guard before update on platform.number_sequences
  for each row execute function platform.number_sequences_guard();
create trigger trigger_number_sequences_updated_at before update on platform.number_sequences
  for each row execute function platform.set_updated_at();
create trigger trigger_number_sequences_no_delete before delete on platform.number_sequences
  for each row execute function platform.forbid_delete();

-- documents belong to exactly one partner, policy or quote; one table, one owner CHECK
create table platform.documents (
  document_id         uuid        not null default platform.uuid_v7(),
  partner_id          uuid,
  policy_id           uuid,
  quote_id            uuid,
  document_type       text        not null,
  version_number      integer     not null default 1,
  storage_object_key  text        not null,
  media_type          text        not null,
  size_bytes          bigint      not null,
  content_sha256      text        not null,
  virus_scan_status   text        not null default 'pending',
  status              text        not null default 'pending',
  verified_by_user_id uuid,
  verified_at         timestamptz,
  rejection_reason    text,
  expires_on          date,
  uploaded_by_user_id uuid        not null,
  created_at          timestamptz not null default now(),
  constraint pk_documents primary key (document_id),
  constraint fk_documents_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint fk_documents_policy_id foreign key (policy_id) references policies.policies (policy_id) on delete restrict,
  constraint fk_documents_quote_id foreign key (quote_id) references quotes.quotes (quote_id) on delete restrict,
  constraint fk_documents_verified_by_user_id foreign key (verified_by_user_id) references iam.users (user_id) on delete restrict,
  constraint fk_documents_uploaded_by_user_id foreign key (uploaded_by_user_id) references iam.users (user_id) on delete restrict,
  constraint uq_documents_partner_id_document_type_version_number unique (partner_id, document_type, version_number),
  constraint uq_documents_policy_id_document_type_version_number unique (policy_id, document_type, version_number),
  constraint uq_documents_quote_id_document_type_version_number unique (quote_id, document_type, version_number),
  constraint ck_documents_one_owner check (num_nonnulls(partner_id, policy_id, quote_id) = 1),
  constraint ck_documents_document_type check (document_type ~ '^[a-z0-9_]+$'),
  constraint ck_documents_version_number check (version_number >= 1),
  constraint ck_documents_size_bytes check (size_bytes > 0),
  constraint ck_documents_content_sha256 check (content_sha256 ~ '^[0-9a-f]{64}$'),
  constraint ck_documents_virus_scan_status check (virus_scan_status in ('pending', 'clean', 'infected', 'error')),
  constraint ck_documents_status check (status in ('pending', 'verified', 'rejected')),
  constraint ck_documents_verified check (status = 'pending' or (verified_by_user_id is not null and verified_at is not null)),
  constraint ck_documents_rejection_reason check ((status = 'rejected') = (rejection_reason is not null))
);
create index ix_documents_verified_by_user_id on platform.documents (verified_by_user_id);
create index ix_documents_uploaded_by_user_id on platform.documents (uploaded_by_user_id);
create trigger trigger_documents_restrict before update on platform.documents
  for each row execute function platform.restrict_update('status', 'verified_by_user_id', 'verified_at', 'rejection_reason', 'virus_scan_status');
create trigger trigger_documents_no_delete before delete on platform.documents
  for each row execute function platform.forbid_delete();

-- ================================================================ comments
comment on sequence platform.audit_log_sequence is 'Identity sequence of platform.audit_log.audit_log_id; gives the append order of audit rows.';

comment on table platform.audit_log is 'Audit trail of status history, edits and authentication events: who did what to which entity and when. Append-only (INSERT only; update, delete and truncate are rejected); retained for 8 years (to be confirmed with counsel). Written by the app for any actor kind; read by staff.';
comment on column platform.audit_log.audit_log_id is 'Primary key: identity bigint giving append order; never referenced by other tables.';
comment on column platform.audit_log.occurred_at is 'UTC instant the event happened; set by the database.';
comment on column platform.audit_log.actor_user_id is 'User who performed the action. NULL for system actions and for failed sign-ins of unknown users.';
comment on column platform.audit_log.actor_role_name is 'Role the actor acted as: customer, agent, partner, operations, finance, tariff_admin, super_admin or system. NULL when unknown.';
comment on column platform.audit_log.ip_address is 'Client IP address of the request (inet). NULL for background jobs.';
comment on column platform.audit_log.request_id is 'Identifier of the HTTP request that caused the event, for correlation with application logs. NULL for background jobs.';
comment on column platform.audit_log.action_name is 'Event name in lower snake case, dotted segments allowed, for example login_success or refresh_reuse_detected. The list of events grows with the app and is not enumerated.';
comment on column platform.audit_log.entity_type is 'Type of entity the event concerns, lower snake case, for example user or session.';
comment on column platform.audit_log.entity_id is 'Identifier of the entity as text (uuid text, or a settings key). NULL when the event has no single entity.';
comment on column platform.audit_log.field_changes is 'JSON object of changed fields, each value an object using only the keys old, new and changed; for personal-data fields only the field names are recorded, never the values. Default empty object.';
comment on column platform.audit_log.metadata is 'JSON object of extra event context (for example method, reason, target hash); method, reason and target_hash are strings when present, other keys are free; never the target itself or any code. Default empty object.';

comment on table platform.setting_definitions is 'Registry of the application settings that may exist: key, the JSON type its value must have and what it is for. A setting row needs a registered key (foreign key) and a value of the registered type (trigger). Seeded by this migration with the keys the specs name; staff may only edit the description; never deleted. Not readable by the read-only role.';
comment on column platform.setting_definitions.setting_key is 'Primary key: setting name in lower snake case, dots allowed, starting with a letter; referenced by platform.settings.';
comment on column platform.setting_definitions.expected_json_type is 'JSON type the setting value must have. Allowed values: string, number, boolean, array, object. Immutable.';
comment on column platform.setting_definitions.description is 'What the setting is for, free text, never empty. The only editable column.';

comment on table platform.settings is 'Key-value application settings (staff OAuth domain list, supplier legal details such as GSTIN, state and SAC, invoice prefix). Every key is registered in platform.setting_definitions. Admin-editable by staff and system; keys are never deleted. Not readable by the read-only role.';
comment on column platform.settings.setting_key is 'Primary key: setting name in lower snake case, dots allowed, starting with a letter; must exist in platform.setting_definitions.';
comment on column platform.settings.setting_value is 'JSON value of the setting; never JSON null, and of the JSON type registered for the key in platform.setting_definitions.';
comment on column platform.settings.updated_by_user_id is 'User who last changed the setting. NULL when the system or the seed runner changed it.';
comment on column platform.settings.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on table platform.number_sequences is 'Gapless counters per scope and financial year, used for invoice numbers (one series per supplier partner). Rows are created on first use. The only legal change is incrementing last_issued_number by exactly 1, inside the approval transaction; rows are never deleted. Written by the system actor only.';
comment on column platform.number_sequences.sequence_scope is 'What is being numbered: a series name in lower snake case starting with a letter, optionally followed by a colon and the lower-case uuid of the owner of the series. Invoices are numbered per supplier, for example invoice:<partner_id>. Part of the primary key.';
comment on column platform.number_sequences.financial_year is 'Indian financial year the counter belongs to, formatted YYYY-YY where YY is the last two digits of YYYY plus one, for example 2026-27; part of the primary key.';
comment on column platform.number_sequences.last_issued_number is 'Last number handed out; a new row starts at 0 (nothing issued yet). Advances by exactly 1 per issue.';
comment on column platform.number_sequences.updated_at is 'UTC instant of the last increment; maintained by trigger.';

comment on table platform.documents is 'Metadata of uploaded files (KYC documents, policy documents, quote PDFs). Each row belongs to exactly one partner, policy or quote and is a version of a document type; the bytes live in private object storage. Immutable except the verification and scan columns; never deleted. Written by partners (own), staff and the scan job.';
comment on column platform.documents.document_id is 'Primary key, UUID v7.';
comment on column platform.documents.partner_id is 'Owning partner (KYC documents). Exactly one of partner_id, policy_id, quote_id is set.';
comment on column platform.documents.policy_id is 'Owning policy (policy documents). Exactly one of partner_id, policy_id, quote_id is set.';
comment on column platform.documents.quote_id is 'Owning quote (quote PDF). Exactly one of partner_id, policy_id, quote_id is set.';
comment on column platform.documents.document_type is 'Kind of document, lower snake case. Partner: aadhaar, pan, licence, bank_passbook. Policy: current_policy, prior_policy, rc (meaning to be confirmed), vehicle_photo. Quote: pdf.';
comment on column platform.documents.version_number is 'Version of this document type for the owner, 1 upwards; the highest version is current. Unique per owner and type.';
comment on column platform.documents.storage_object_key is 'Random key of the file in private object storage (served by signed URL).';
comment on column platform.documents.media_type is 'MIME media type of the file, for example application/pdf.';
comment on column platform.documents.size_bytes is 'File size in bytes, above 0.';
comment on column platform.documents.content_sha256 is 'Lowercase hex SHA-256 (64 characters) of the file content.';
comment on column platform.documents.virus_scan_status is 'Result of the malware scan. Allowed values: pending, clean, infected, error. Updatable by the scan job.';
comment on column platform.documents.status is 'Verification state. Allowed values: pending, verified, rejected. Updatable by staff; verified and rejected need the verification columns.';
comment on column platform.documents.verified_by_user_id is 'User who verified or rejected the document. NULL while pending.';
comment on column platform.documents.verified_at is 'UTC instant of verification or rejection. NULL while pending.';
comment on column platform.documents.rejection_reason is 'Why the document was rejected, free text. Required exactly when status is rejected.';
comment on column platform.documents.expires_on is 'Date the document expires (ISO date), for example a licence. NULL when it does not expire or the date is unknown.';
comment on column platform.documents.uploaded_by_user_id is 'User who uploaded the file.';
comment on column platform.documents.created_at is 'UTC instant the row was created; set by the database.';

comment on function platform.settings_check_type() is 'Trigger function: the JSON type of setting_value must equal the expected_json_type registered for the key in platform.setting_definitions.';
comment on function platform.number_sequences_check_insert() is 'Trigger function: a new number sequence row must start with last_issued_number 0, so numbering is gapless from the first issue.';
comment on function platform.number_sequences_guard() is 'Trigger function: last_issued_number may only advance by exactly 1 and the scope and year may not change (gapless numbering).';
comment on constraint ck_documents_one_owner on platform.documents is 'Business rule: a document belongs to exactly one of partner, policy or quote.';
comment on constraint ck_documents_verified on platform.documents is 'Business rule: a verified or rejected document records who verified it and when.';
comment on constraint ck_documents_rejection_reason on platform.documents is 'Business rule: a rejection reason is present exactly when the document is rejected.';

select platform.comment_unlabelled_objects();
