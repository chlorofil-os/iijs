-- 0002_identity_authentication.sql
-- Identity and access: 13 tables (2 UNLOGGED: oauth_states, throttles).
-- Passwordless only: no password column, kind or reset flow exists anywhere (override c).
--
-- Defaults taken where the design is silent or ambiguous:
--  * users: contact CHECK and E.164/e-mail shape CHECKs are waived for status 'anonymised'
--    (anonymise in place keeps the row; contact values are replaced).
--  * sessions: idle expiry = idle_expires_at (sliding), absolute expiry =
--    absolute_expires_at (fixed, never updatable) (override b); CHECK idle <= absolute.
--    No fixed cap beyond method_policies.session_max_age (specs/05 seeds up to 90 days).
--  * method_policies: session_max_age (absolute) and session_idle_max_age are NULL for policy_scope
--    'action' rows and required for 'role' rows; session_idle_max_age <= session_max_age.
--    Seeds per specs/05 section 2 (staff 12 h / 30 min, customer+agent 90 d / 30 d,
--    partner 7 d / 8 h). action rows carry an empty primary_authentication_methods.
--  * Refresh tokens may not outlive their session's absolute_expires_at (trigger).
--  * Invite magic links carry no binding_hash (specs/05); an invite challenge requires the
--    user to have an admin-recorded mobile (trigger), because acceptance is an OTP to it.
--  * Hash columns are text (hex/base64url); *_encrypted columns are bytea (AES-GCM,
--    key-version prefix); the refresh token_hash is text, others follow.
--  * RLS/grants live in 0010.

-- ---------------------------------------------------------------- users
create table iam.users (
  user_id            uuid        not null default platform.uuid_v7(),
  full_name          text        not null,
  mobile_number      text,
  email_address      text,
  mobile_verified_at timestamptz,
  email_verified_at  timestamptz,
  webauthn_handle    bytea,
  organisation_name     text,
  state_code            text,
  pin_code              text,
  encryption_public_key text,
  status                text        not null default 'invited',
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint pk_users primary key (user_id),
  constraint ck_users_status check (status in ('invited', 'active', 'disabled', 'anonymised')),
  constraint ck_users_full_name check (btrim(full_name) <> ''),
  constraint ck_users_contact check (status = 'anonymised' or mobile_number is not null or email_address is not null),
  constraint ck_users_mobile_number_e164 check (mobile_number is null or status = 'anonymised' or mobile_number ~ '^\+[1-9][0-9]{7,14}$'),
  constraint ck_users_email_address_shape check (email_address is null or status = 'anonymised' or email_address ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  constraint ck_users_webauthn_handle_length check (webauthn_handle is null or octet_length(webauthn_handle) = 32),
  constraint ck_users_pin_code check (pin_code is null or pin_code ~ '^[0-9]{6}$'),
  constraint ck_users_state_code check (state_code is null or char_length(state_code) between 2 and 3),
  constraint ck_users_encryption_public_key check (encryption_public_key is null or btrim(encryption_public_key) <> ''),
  constraint ck_users_mobile_verified check (mobile_verified_at is null or mobile_number is not null),
  constraint ck_users_email_verified check (email_verified_at is null or email_address is not null)
);
create unique index uq_users_mobile_number on iam.users (mobile_number) where mobile_number is not null;
create unique index uq_users_email_address_lower on iam.users (lower(email_address)) where email_address is not null;
create unique index uq_users_webauthn_handle on iam.users (webauthn_handle) where webauthn_handle is not null;
create trigger trigger_users_freeze before update on iam.users
  for each row execute function platform.freeze_columns('user_id', 'created_at');
create trigger trigger_users_updated_at before update on iam.users
  for each row execute function platform.set_updated_at();

create table iam.user_roles (
  user_id    uuid        not null,
  role_name  text        not null,
  created_at timestamptz not null default now(),
  constraint pk_user_roles primary key (user_id, role_name),
  constraint fk_user_roles_user_id foreign key (user_id) references iam.users (user_id) on delete cascade,
  constraint ck_user_roles_role_name check (role_name in ('customer', 'agent', 'partner', 'operations', 'finance', 'tariff_admin', 'super_admin'))
);

-- ---------------------------------------------------------------- sessions (before challenges: FK target)
create table iam.sessions (
  session_id              uuid        not null default gen_random_uuid(),
  user_id                 uuid        not null,
  session_kind            text        not null,
  token_hash              text        not null,
  csrf_token_hash         text,
  device_id               uuid        not null,
  device_label            text,
  user_agent              text,
  ip_address              inet,
  created_at              timestamptz not null default now(),
  last_seen_at            timestamptz not null default now(),
  idle_expires_at         timestamptz not null,           -- idle (sliding) expiry
  absolute_expires_at     timestamptz not null,           -- absolute expiry, never extended
  authentication_methods  text[]      not null,
  authentication_level    smallint    not null,
  step_up_at              timestamptz,
  revoked_at              timestamptz,
  revoked_reason          text,
  constraint pk_sessions primary key (session_id),
  constraint fk_sessions_user_id foreign key (user_id) references iam.users (user_id) on delete cascade,
  constraint uq_sessions_token_hash unique (token_hash),
  constraint ck_sessions_session_kind check (session_kind in ('cookie', 'bearer')),
  constraint ck_sessions_authentication_methods_values check (authentication_methods <@ array['otp', 'magic_link', 'passkey', 'oauth', 'totp', 'recovery']::text[]),
  constraint ck_sessions_authentication_methods_nonempty check (cardinality(authentication_methods) >= 1),
  constraint ck_sessions_authentication_level check (authentication_level in (1, 2)),
  constraint ck_sessions_level_two_methods check (authentication_level <> 2 or 'passkey' = any (authentication_methods) or cardinality(authentication_methods) >= 2),
  constraint ck_sessions_revoked_pair check ((revoked_at is null) = (revoked_reason is null)),
  constraint ck_sessions_revoked_reason check (revoked_reason is null or revoked_reason in
    ('logout', 'user_disabled', 'admin', 'reuse_detected', 'credential_change', 'expired')),
  constraint ck_sessions_cookie_csrf_token_hash check (session_kind <> 'cookie' or csrf_token_hash is not null),
  constraint ck_sessions_idle_not_after_absolute check (idle_expires_at <= absolute_expires_at),
  constraint ck_sessions_absolute_after_created check (absolute_expires_at > created_at),
  constraint ck_sessions_step_up check (step_up_at is null or step_up_at >= created_at)
);
create index ix_sessions_user_id on iam.sessions (user_id);
create index ix_sessions_idle_expires_at on iam.sessions (idle_expires_at);
create trigger trigger_sessions_restrict before update on iam.sessions
  for each row execute function platform.restrict_update('last_seen_at', 'idle_expires_at', 'token_hash', 'step_up_at', 'revoked_at', 'revoked_reason');

-- ---------------------------------------------------------------- passkeys
create table iam.passkeys (
  passkey_id              uuid        not null default platform.uuid_v7(),
  user_id                 uuid        not null,
  credential_id           bytea       not null,
  public_key              bytea       not null,
  signature_count         bigint      not null default 0,
  authenticator_transports text[]     not null default '{}',
  authenticator_model_id  uuid,
  is_backup_eligible      boolean     not null,
  is_backed_up            boolean     not null,
  device_name             text        not null,
  created_at              timestamptz not null default now(),
  last_used_at            timestamptz,
  revoked_at              timestamptz,
  constraint pk_passkeys primary key (passkey_id),
  constraint fk_passkeys_user_id foreign key (user_id) references iam.users (user_id) on delete cascade,
  constraint uq_passkeys_credential_id unique (credential_id),
  constraint ck_passkeys_signature_count check (signature_count >= 0),
  constraint ck_passkeys_authenticator_transports check (authenticator_transports <@ array['usb', 'nfc', 'ble', 'internal', 'hybrid', 'smart-card']::text[]),
  constraint ck_passkeys_backed_up_requires_eligible check (is_backup_eligible or not is_backed_up),
  constraint ck_passkeys_device_name check (btrim(device_name) <> '')
);
create index ix_passkeys_user_id on iam.passkeys (user_id);
create trigger trigger_passkeys_restrict before update on iam.passkeys
  for each row execute function platform.restrict_update('signature_count', 'is_backed_up', 'last_used_at', 'device_name', 'revoked_at');

-- ---------------------------------------------------------------- external identities
create table iam.external_identities (
  external_identity_id uuid        not null default platform.uuid_v7(),
  user_id              uuid        not null,
  provider             text        not null,
  issuer               text        not null,
  provider_subject     text        not null,
  linked_email_address text        not null,
  is_email_verified    boolean     not null,
  link_method          text        not null,
  linked_at            timestamptz not null default now(),
  last_login_at        timestamptz,
  constraint pk_external_identities primary key (external_identity_id),
  constraint fk_external_identities_user_id foreign key (user_id) references iam.users (user_id) on delete cascade,
  constraint uq_external_identities_provider_issuer_subject unique (provider, issuer, provider_subject),
  constraint uq_external_identities_user_provider unique (user_id, provider),
  constraint ck_external_identities_provider check (provider ~ '^[a-z0-9_-]{2,32}$'),
  constraint ck_external_identities_linked_email_address_lower check (linked_email_address = lower(linked_email_address)),
  constraint ck_external_identities_link_method check (link_method in ('session', 'email_match')),
  constraint ck_external_identities_email_match_verified check (link_method <> 'email_match' or is_email_verified)
);

-- ---------------------------------------------------------------- oauth state (UNLOGGED)
create unlogged table iam.oauth_states (
  state_hash              text        not null,
  provider                text        not null,
  intent                  text        not null,
  user_id                 uuid,
  nonce_hash              text        not null,
  code_verifier_encrypted bytea       not null,
  binding_hash            text        not null,
  created_at              timestamptz not null default now(),
  expires_at              timestamptz not null,
  constraint pk_oauth_states primary key (state_hash),
  constraint fk_oauth_states_user_id foreign key (user_id) references iam.users (user_id) on delete cascade,
  constraint ck_oauth_states_provider check (provider ~ '^[a-z0-9_-]{2,32}$'),
  constraint ck_oauth_states_intent check (intent in ('login', 'link')),
  constraint ck_oauth_states_link_user check (intent <> 'link' or user_id is not null),
  constraint ck_oauth_states_lifetime check (expires_at > created_at and expires_at <= created_at + interval '10 minutes')
);
create index ix_oauth_states_user_id on iam.oauth_states (user_id);
create index ix_oauth_states_expires_at on iam.oauth_states (expires_at);

-- ---------------------------------------------------------------- login challenges
create table iam.challenges (
  challenge_id      uuid        not null default gen_random_uuid(),
  delivery_method   text        not null,
  purpose           text        not null,
  user_id           uuid,
  session_id        uuid,
  target_hash       text        not null,
  secret_hash       text        not null,
  binding_hash      text,
  device_id         uuid        not null,
  ip_address        inet,
  attempt_count     integer     not null default 0,
  max_attempt_count integer     not null default 5,
  created_at        timestamptz not null default now(),
  expires_at        timestamptz not null,
  consumed_at       timestamptz,
  constraint pk_challenges primary key (challenge_id),
  constraint fk_challenges_user_id foreign key (user_id) references iam.users (user_id) on delete cascade,
  constraint fk_challenges_session_id foreign key (session_id) references iam.sessions (session_id) on delete cascade,
  constraint ck_challenges_delivery_method check (delivery_method in ('otp_sms', 'otp_whatsapp', 'otp_email', 'magic_link')),
  constraint ck_challenges_purpose check (purpose in ('login', 'register', 'link_email', 'step_up', 'invite')),
  constraint ck_challenges_magic_link_binding check (delivery_method <> 'magic_link' or purpose = 'invite' or binding_hash is not null),
  constraint ck_challenges_session_required check (purpose not in ('step_up', 'link_email') or session_id is not null),
  constraint ck_challenges_invite_user check (purpose <> 'invite' or user_id is not null),
  constraint ck_challenges_attempt_count check (attempt_count >= 0 and max_attempt_count between 1 and 10 and attempt_count <= max_attempt_count),
  constraint ck_challenges_lifetime check (
    expires_at > created_at and expires_at <= created_at + (
      case when purpose = 'invite' then interval '168 hours'
           when delivery_method = 'magic_link' then interval '10 minutes'
           else interval '5 minutes' end)),
  constraint ck_challenges_consumed_before_expiry check (consumed_at is null or consumed_at <= expires_at)
);
create index ix_challenges_user_id on iam.challenges (user_id);
create index ix_challenges_session_id on iam.challenges (session_id);
create index ix_challenges_target_hash_created_at on iam.challenges (target_hash, created_at);
create index ix_challenges_ip_address_created_at on iam.challenges (ip_address, created_at);
create index ix_challenges_expires_at on iam.challenges (expires_at);
create trigger trigger_challenges_restrict before update on iam.challenges
  for each row execute function platform.restrict_update('attempt_count', 'consumed_at');

-- ---------------------------------------------------------------- totp, recovery codes
create table iam.totp (
  user_id           uuid        not null,
  secret_encrypted  bytea       not null,
  confirmed_at      timestamptz,
  last_used_counter bigint      not null default 0,
  created_at        timestamptz not null default now(),
  constraint pk_totp primary key (user_id),
  constraint fk_totp_user_id foreign key (user_id) references iam.users (user_id) on delete cascade,
  constraint ck_totp_last_used_counter check (last_used_counter >= 0)
);
create function iam.totp_guard() returns trigger language plpgsql as $$
begin
  if new.user_id <> old.user_id or new.secret_encrypted <> old.secret_encrypted or new.created_at <> old.created_at then
    raise exception 'totp: only confirmed_at and last_used_counter may change' using errcode = 'restrict_violation';
  end if;
  if new.last_used_counter < old.last_used_counter then
    raise exception 'totp: counter must strictly increase (replay)' using errcode = 'restrict_violation';
  end if;
  return new;
end $$;
create trigger trigger_totp_guard before update on iam.totp
  for each row execute function iam.totp_guard();

create table iam.recovery_codes (
  recovery_code_id uuid        not null default gen_random_uuid(),
  user_id          uuid        not null,
  code_hash        text        not null,
  used_at          timestamptz,
  created_at       timestamptz not null default now(),
  constraint pk_recovery_codes primary key (recovery_code_id),
  constraint fk_recovery_codes_user_id foreign key (user_id) references iam.users (user_id) on delete cascade,
  constraint uq_recovery_codes_user_code_hash unique (user_id, code_hash)
);
create trigger trigger_recovery_codes_restrict before update on iam.recovery_codes
  for each row execute function platform.restrict_update('used_at');

-- ---------------------------------------------------------------- refresh tokens (rotation families)
create table iam.refresh_tokens (
  refresh_token_id        uuid        not null default gen_random_uuid(),
  token_family_id         uuid        not null,
  session_id              uuid        not null,
  parent_refresh_token_id uuid,
  token_hash              text        not null,
  created_at              timestamptz not null default now(),
  expires_at              timestamptz not null,
  used_at                 timestamptz,
  revoked_at              timestamptz,
  revoked_reason          text,
  constraint pk_refresh_tokens primary key (refresh_token_id),
  constraint fk_refresh_tokens_session_id foreign key (session_id) references iam.sessions (session_id) on delete cascade,
  constraint fk_refresh_tokens_parent_refresh_token_id foreign key (parent_refresh_token_id) references iam.refresh_tokens (refresh_token_id) on delete cascade,
  constraint uq_refresh_tokens_parent_refresh_token_id unique (parent_refresh_token_id),
  constraint uq_refresh_tokens_token_hash unique (token_hash),
  constraint ck_refresh_tokens_revoked_reason check (revoked_reason is null or revoked_reason in ('reuse_detected', 'logout', 'user_disabled', 'admin')),
  constraint ck_refresh_tokens_revoked_pair check ((revoked_at is null) = (revoked_reason is null)),
  constraint ck_refresh_tokens_lifetime check (expires_at > created_at and expires_at <= created_at + interval '720 hours'),
  constraint ck_refresh_tokens_token_family check ((parent_refresh_token_id is null) = (token_family_id = refresh_token_id))
);
create unique index uq_refresh_tokens_one_live_per_family on iam.refresh_tokens (token_family_id)
  where used_at is null and revoked_at is null;
create index ix_refresh_tokens_session_id on iam.refresh_tokens (session_id);
create index ix_refresh_tokens_token_family_id on iam.refresh_tokens (token_family_id);
create trigger trigger_refresh_tokens_restrict before update on iam.refresh_tokens
  for each row execute function platform.restrict_update('used_at', 'revoked_at', 'revoked_reason');

-- ---------------------------------------------------------------- authentication policies
create table iam.method_policies (
  policy_scope                       text        not null,
  subject_name                       text        not null,
  primary_authentication_methods     text[]      not null,
  recommended_authentication_methods text[]      not null default '{}',
  is_multi_factor_required           boolean     not null,
  second_factor_methods              text[]      not null,
  session_max_age                    interval,
  session_idle_max_age               interval,
  step_up_window                     interval,
  updated_at                         timestamptz not null default now(),
  constraint pk_method_policies primary key (policy_scope, subject_name),
  constraint ck_method_policies_policy_scope check (policy_scope in ('role', 'action')),
  constraint ck_method_policies_subject_name check (
    (policy_scope = 'role' and subject_name in ('customer', 'agent', 'partner', 'operations', 'finance', 'tariff_admin', 'super_admin'))
    or (policy_scope = 'action' and subject_name in ('payout_approve', 'rule_approve', 'rate_card_publish', 'user_admin'))),
  constraint ck_method_policies_primary_authentication_methods check (primary_authentication_methods <@ array['otp_sms', 'otp_whatsapp', 'magic_link', 'passkey', 'oauth']::text[]),
  constraint ck_method_policies_recommended_authentication_methods check (recommended_authentication_methods <@ array['otp_sms', 'otp_whatsapp', 'magic_link', 'passkey', 'oauth']::text[]),
  constraint ck_method_policies_second_factor_methods check (second_factor_methods <@ array['passkey', 'totp']::text[]),
  constraint ck_method_policies_multi_factor check (not is_multi_factor_required or cardinality(second_factor_methods) > 0),
  constraint ck_method_policies_role_shape check (policy_scope <> 'role' or (cardinality(primary_authentication_methods) >= 1 and cardinality(recommended_authentication_methods) >= 1 and session_max_age is not null and session_idle_max_age is not null)),
  constraint ck_method_policies_idle_not_above_max check (session_idle_max_age is null or session_max_age is null or session_idle_max_age <= session_max_age),
  constraint ck_method_policies_action_shape check (policy_scope <> 'action' or (cardinality(recommended_authentication_methods) = 0 and step_up_window is not null and is_multi_factor_required)),
  constraint ck_method_policies_positive check ((session_max_age is null or session_max_age > interval '0') and (session_idle_max_age is null or session_idle_max_age > interval '0')
    and (step_up_window is null or step_up_window > interval '0'))
);
create trigger trigger_method_policies_updated_at before update on iam.method_policies
  for each row execute function platform.set_updated_at();

insert into iam.method_policies (policy_scope, subject_name, primary_authentication_methods, recommended_authentication_methods, is_multi_factor_required, second_factor_methods, session_max_age, session_idle_max_age, step_up_window) values
  ('role', 'customer',     '{otp_sms,otp_whatsapp,magic_link,passkey,oauth}', '{otp_sms,otp_whatsapp}',                          false, '{}',             interval '2160 hours', interval '720 hours',  null),
  ('role', 'agent',        '{otp_sms,otp_whatsapp,magic_link,passkey,oauth}', '{otp_sms,otp_whatsapp}',                          false, '{}',             interval '2160 hours', interval '720 hours',  null),
  ('role', 'partner',      '{otp_sms,otp_whatsapp,magic_link,passkey,oauth}', '{passkey,otp_sms,otp_whatsapp,magic_link,oauth}', false, '{}',             interval '168 hours',  interval '8 hours',    null),
  ('role', 'operations',   '{otp_sms,otp_whatsapp,magic_link,passkey,oauth}', '{passkey,oauth,magic_link}',                      true,  '{passkey,totp}', interval '12 hours',   interval '30 minutes', null),
  ('role', 'tariff_admin', '{otp_sms,otp_whatsapp,magic_link,passkey,oauth}', '{passkey,oauth,magic_link}',                      true,  '{passkey,totp}', interval '12 hours',   interval '30 minutes', null),
  ('role', 'finance',      '{otp_sms,otp_whatsapp,magic_link,passkey,oauth}', '{passkey,oauth,magic_link}',                      true,  '{passkey,totp}', interval '12 hours',   interval '30 minutes', null),
  ('role', 'super_admin',  '{otp_sms,otp_whatsapp,magic_link,passkey,oauth}', '{passkey,oauth,magic_link}',                      true,  '{passkey,totp}', interval '12 hours',   interval '30 minutes', null),
  ('action', 'payout_approve',    '{}', '{}', true, '{passkey,totp}', null, null, interval '5 minutes'),
  ('action', 'rule_approve',      '{}', '{}', true, '{passkey,totp}', null, null, interval '5 minutes'),
  ('action', 'rate_card_publish', '{}', '{}', true, '{passkey,totp}', null, null, interval '5 minutes'),
  ('action', 'user_admin',        '{}', '{}', true, '{passkey,totp}', null, null, interval '5 minutes');

-- ---------------------------------------------------------------- throttles (UNLOGGED)
create unlogged table iam.throttles (
  key_hash          text        not null,
  window_started_at timestamptz not null,
  hit_count         integer     not null default 1,
  constraint pk_throttles primary key (key_hash),
  constraint ck_throttles_hit_count check (hit_count > 0)
);
create index ix_throttles_window_started_at on iam.throttles (window_started_at);

-- ---------------------------------------------------------------- consents
create table iam.consents (
  consent_id     uuid        not null default platform.uuid_v7(),
  user_id        uuid        not null,
  purpose        text        not null,
  notice_version text        not null,
  granted_at     timestamptz not null default now(),
  withdrawn_at   timestamptz,
  constraint pk_consents primary key (consent_id),
  constraint fk_consents_user_id foreign key (user_id) references iam.users (user_id) on delete restrict,
  constraint ck_consents_purpose check (purpose ~ '^[a-z0-9_.-]+$'),
  constraint ck_consents_withdrawn_after_granted check (withdrawn_at is null or withdrawn_at >= granted_at)
);
create index ix_consents_user_id_purpose on iam.consents (user_id, purpose);
create trigger trigger_consents_restrict before update on iam.consents
  for each row execute function platform.restrict_update('withdrawn_at');
create trigger trigger_consents_no_delete before delete on iam.consents
  for each row execute function platform.forbid_delete();

-- ---------------------------------------------------------------- disable / anonymise
-- Access ends even if this trigger fails (every request also joins users.status = 'active').
create function iam.users_on_status_change() returns trigger language plpgsql as $$
begin
  if new.status in ('disabled', 'anonymised') and old.status is distinct from new.status then
    update iam.refresh_tokens token
       set revoked_at = now(), revoked_reason = 'user_disabled'
      from iam.sessions owner_session
     where token.session_id = owner_session.session_id and owner_session.user_id = new.user_id and token.revoked_at is null;
    update iam.sessions
       set revoked_at = now(), revoked_reason = 'user_disabled'
     where user_id = new.user_id and revoked_at is null;
    update iam.passkeys set revoked_at = now() where user_id = new.user_id and revoked_at is null;
    if new.status = 'anonymised' then
      delete from iam.totp where user_id = new.user_id;
      delete from iam.recovery_codes where user_id = new.user_id;
      delete from iam.external_identities where user_id = new.user_id;
      delete from iam.challenges where user_id = new.user_id and consumed_at is null;
    end if;
  end if;
  return new;
end $$;
create trigger trigger_users_status_change after update of status on iam.users
  for each row execute function iam.users_on_status_change();

-- refresh tokens never outlive the session's absolute expiry
create function iam.refresh_tokens_check_session() returns trigger language plpgsql as $$
declare session_absolute_expires_at timestamptz;
begin
  select absolute_expires_at into session_absolute_expires_at from iam.sessions where session_id = new.session_id;
  if session_absolute_expires_at is null or new.expires_at > session_absolute_expires_at then
    raise exception 'refresh token expires_at must not exceed the session absolute_expires_at' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger trigger_refresh_tokens_session_absolute_expiry before insert on iam.refresh_tokens
  for each row execute function iam.refresh_tokens_check_session();

-- an invite is accepted with an OTP to the admin-recorded mobile: the user must have one
create function iam.challenges_check_invite() returns trigger language plpgsql as $$
begin
  if new.purpose = 'invite' and not exists (select 1 from iam.users invited where invited.user_id = new.user_id and invited.mobile_number is not null) then
    raise exception 'an invite requires the invited user to have a recorded mobile' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger trigger_challenges_invite before insert on iam.challenges
  for each row execute function iam.challenges_check_invite();

-- ================================================================ comments
comment on table iam.users is 'One row per person who can sign in: customers, agents, partner users and staff. Admin-editable by staff and, for a few profile columns, by the user; never deleted, anonymised in place (status anonymised keeps the row and replaces contact values). Written by the authentication module, partners onboarding and staff.';
comment on column iam.users.user_id is 'Primary key, UUID v7 minted by the app (database default is a fallback). Also the principal id used by the application framework as text. Immutable.';
comment on column iam.users.full_name is 'Full name of the person, free text, never empty. Entered by the user or by staff at invite time.';
comment on column iam.users.mobile_number is 'Mobile number in E.164 format (plus sign, country code, 8 to 15 digits). NULL when only an e-mail address is known; unique when set. Replaced by a placeholder when the user is anonymised.';
comment on column iam.users.email_address is 'E-mail address as entered; uniqueness is case-insensitive (unique index on lower(email_address)). NULL when only a mobile number is known.';
comment on column iam.users.mobile_verified_at is 'UTC instant the mobile number was proved by a one-time password. NULL means not verified; requires mobile_number to be set. Set by the authentication module.';
comment on column iam.users.email_verified_at is 'UTC instant the e-mail address was proved by a magic link. NULL means not verified; requires email_address to be set. Set by the authentication module.';
comment on column iam.users.webauthn_handle is '32 random bytes identifying the user to authenticators (WebAuthn user handle), generated when the first passkey is registered. NULL until then. Never the user id and never personal data; not granted to the read-only role.';
comment on column iam.users.organisation_name is 'Name of the organisation the user works for or represents, free text. NULL when not provided.';
comment on column iam.users.state_code is 'State or union-territory code from the official GST state code list (2 or 3 characters). Whether the 2-digit numeric code or the short code is stored is to be confirmed. NULL when not provided.';
comment on column iam.users.pin_code is 'Postal index number (PIN) of the user address, exactly 6 digits. NULL when not provided.';
comment on column iam.users.encryption_public_key is 'Optional user-supplied asymmetric public key (PEM/JWK) configured at signup/profile for sealing user-owned PII/document envelopes; the private key is never stored on the app or server.';
comment on column iam.users.status is 'Account state. Allowed values: invited (created by an admin, not yet accepted), active, disabled (access revoked, row kept), anonymised (personal data replaced, row kept). Changing to disabled or anonymised revokes sessions, refresh tokens and passkeys.';
comment on column iam.users.created_at is 'UTC instant the row was created; set by the database, immutable.';
comment on column iam.users.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on table iam.user_roles is 'Roles granted to a user (one row per user and role). Rows are inserted and deleted, never updated. Written by staff through the app (super_admin) and, for the customer role only, by the registration flow.';
comment on column iam.user_roles.user_id is 'The user holding the role; part of the primary key. Rows are removed when the user row is deleted.';
comment on column iam.user_roles.role_name is 'Role granted. Allowed values: customer, agent, partner, operations, finance, tariff_admin, super_admin. The permission matrix per role lives in application code.';
comment on column iam.user_roles.created_at is 'UTC instant the role was granted; set by the database.';

comment on table iam.sessions is 'Signed-in sessions, one per device login (the device registry). Only the activity and revocation columns change after creation. Written by the authentication module; owners may read and revoke their own.';
comment on column iam.sessions.session_id is 'Primary key, random UUID v4 (not time-ordered so it does not leak creation time).';
comment on column iam.sessions.user_id is 'The signed-in user. Sessions are deleted with the user row.';
comment on column iam.sessions.session_kind is 'How the session is presented. Allowed values: cookie (browser session cookie, needs a CSRF token), bearer (access token for non-browser clients, rotated with refresh tokens).';
comment on column iam.sessions.token_hash is 'Hash of the session token (cookie value, or the current 15-minute access token for bearer sessions, replaced on each refresh). Secret; unique; never granted to the read-only role.';
comment on column iam.sessions.csrf_token_hash is 'Hash of the cross-site request forgery (CSRF) token. Required for cookie sessions, NULL for bearer sessions. Secret.';
comment on column iam.sessions.device_id is 'Random UUID held by the client device (cookie) to recognise the same device across logins. Plain column, not a table.';
comment on column iam.sessions.device_label is 'Human-readable device description shown in the device list, free text. NULL when not captured.';
comment on column iam.sessions.user_agent is 'HTTP User-Agent header received at sign-in. NULL when not sent.';
comment on column iam.sessions.ip_address is 'Client IP address at sign-in (inet). NULL when unknown.';
comment on column iam.sessions.created_at is 'UTC instant the session started; set by the database.';
comment on column iam.sessions.last_seen_at is 'UTC instant of the last accepted request (written at most once a minute). Updatable.';
comment on column iam.sessions.idle_expires_at is 'UTC instant at which the session lapses if idle (sliding): least(now() + idle maximum, absolute_expires_at) after each accepted request.';
comment on column iam.sessions.absolute_expires_at is 'UTC instant of the hard session end (created_at plus the role maximum age). Fixed at creation; never extended by refresh or step-up.';
comment on column iam.sessions.authentication_methods is 'Methods used to sign in (authentication method references). Array of one or more of: otp, magic_link, passkey, oauth, totp, recovery.';
comment on column iam.sessions.authentication_level is 'Assurance level of the sign-in: 1 (single factor) or 2 (a passkey, or at least two methods).';
comment on column iam.sessions.step_up_at is 'UTC instant of the last step-up (fresh second factor) for privileged actions. NULL means no step-up yet; routes require it within the policy step_up_window.';
comment on column iam.sessions.revoked_at is 'UTC instant the session was revoked. NULL means still revocable-active; set together with revoked_reason.';
comment on column iam.sessions.revoked_reason is 'Why the session was revoked. Allowed values: logout, user_disabled, admin, reuse_detected, credential_change, expired. NULL exactly when revoked_at is NULL.';

comment on table iam.passkeys is 'WebAuthn passkeys (public-key credentials) registered by a user. Revoked, never deleted; only usage and revocation columns change. Written by the authentication module.';
comment on column iam.passkeys.passkey_id is 'Primary key, UUID v7.';
comment on column iam.passkeys.user_id is 'Owner of the passkey. Rows are deleted with the user row.';
comment on column iam.passkeys.credential_id is 'WebAuthn credential id issued by the authenticator (bytes); unique. Not granted to the read-only role.';
comment on column iam.passkeys.public_key is 'COSE-encoded public key of the credential. Public data, still not granted to the read-only role.';
comment on column iam.passkeys.signature_count is 'Signature counter reported by the authenticator at last use. May legitimately stay 0 for synced passkeys; the app flags a non-increase only when the stored value is above 0.';
comment on column iam.passkeys.authenticator_transports is 'Transports the authenticator supports. Array of: usb, nfc, ble, internal, hybrid, smart-card. Empty when not reported.';
comment on column iam.passkeys.authenticator_model_id is 'Identifier of the authenticator make and model reported at registration (the WebAuthn AAGUID). NULL when the authenticator does not report one.';
comment on column iam.passkeys.is_backup_eligible is 'True when the credential may be backed up or synced (WebAuthn backup eligibility flag). Fixed at registration.';
comment on column iam.passkeys.is_backed_up is 'True when the credential is currently backed up (WebAuthn backup state flag). Can only be true when is_backup_eligible is true.';
comment on column iam.passkeys.device_name is 'Name the user gave the passkey or device, shown in the factor list; never empty. Editable.';
comment on column iam.passkeys.created_at is 'UTC instant the passkey was registered; set by the database.';
comment on column iam.passkeys.last_used_at is 'UTC instant of the last sign-in with this passkey. NULL means never used.';
comment on column iam.passkeys.revoked_at is 'UTC instant the passkey was revoked. NULL means active.';

comment on table iam.external_identities is 'Links between a user and an identity at an external OAuth/OIDC provider, keyed by provider, issuer and subject. Provider tokens are not stored. Written by the authentication module at link time; deleted when the user is anonymised.';
comment on column iam.external_identities.external_identity_id is 'Primary key, UUID v7.';
comment on column iam.external_identities.user_id is 'The local user the external identity is linked to.';
comment on column iam.external_identities.provider is 'Configured label of the identity provider (lower case, 2 to 32 characters of a-z, 0-9, underscore, hyphen).';
comment on column iam.external_identities.issuer is 'OIDC issuer URL (the iss claim) that identifies the provider tenant.';
comment on column iam.external_identities.provider_subject is 'Identifier of the person at the provider (the OIDC sub claim); unique together with provider and issuer.';
comment on column iam.external_identities.linked_email_address is 'Lower-case e-mail address the provider reported when the link was made; kept for audit, may differ from users.email_address later.';
comment on column iam.external_identities.is_email_verified is 'True when the provider asserted that the e-mail address was verified at link time. Must be true for the email_match link method.';
comment on column iam.external_identities.link_method is 'How the link was established. Allowed values: session (user was signed in and linked it), email_match (verified provider e-mail equals a verified user e-mail).';
comment on column iam.external_identities.linked_at is 'UTC instant the link was created; set by the database.';
comment on column iam.external_identities.last_login_at is 'UTC instant of the last sign-in through this provider. NULL means never used to sign in.';

comment on table iam.oauth_states is 'Short-lived OAuth/OIDC authorisation requests (state, nonce, PKCE verifier) awaiting the provider callback. UNLOGGED (lost on crash by design); consumed with DELETE RETURNING and purged on expiry. Written and read by the authentication module only.';
comment on column iam.oauth_states.state_hash is 'Hash of the OAuth state parameter; primary key. Secret.';
comment on column iam.oauth_states.provider is 'Configured provider label the request was started for (lower case, 2 to 32 characters).';
comment on column iam.oauth_states.intent is 'Purpose of the request. Allowed values: login, link (link requires user_id).';
comment on column iam.oauth_states.user_id is 'The signed-in user who is linking a provider. NULL for login requests.';
comment on column iam.oauth_states.nonce_hash is 'Hash of the OIDC nonce sent to the provider. Secret.';
comment on column iam.oauth_states.code_verifier_encrypted is 'PKCE code verifier, encrypted with AES-GCM (key-version prefix). Secret.';
comment on column iam.oauth_states.binding_hash is 'Hash of the browser binding value (cookie nonce) that ties the callback to the browser that started the request. Secret.';
comment on column iam.oauth_states.created_at is 'UTC instant the request was started; set by the database.';
comment on column iam.oauth_states.expires_at is 'UTC instant after which the request is invalid; at most 10 minutes after created_at.';

comment on table iam.challenges is 'One-time login challenges for all four delivery methods (SMS one-time password, WhatsApp one-time password, optional email one-time password fallback, magic link): login, register, link e-mail, step-up and invite. Only attempt and consumption columns change. Purged 24 hours after expiry; also counted for rate limits. Written by the authentication module.';
comment on column iam.challenges.challenge_id is 'Primary key, random UUID v4.';
comment on column iam.challenges.delivery_method is 'How the challenge is delivered. Allowed values: otp_sms, otp_whatsapp, otp_email (6-digit one-time password), magic_link (emailed link).';
comment on column iam.challenges.purpose is 'What the challenge authorises. Allowed values: login, register, link_email, step_up, invite. step_up and link_email require session_id; invite requires user_id.';
comment on column iam.challenges.user_id is 'Target user when known (always set for invite). NULL for register and login attempts of unknown contacts.';
comment on column iam.challenges.session_id is 'Signed-in session the challenge belongs to (step_up and link_email). NULL otherwise.';
comment on column iam.challenges.target_hash is 'Keyed hash of the normalised E.164 mobile number or lower-case e-mail address the challenge was sent to; the row holds no personal data. Secret.';
comment on column iam.challenges.secret_hash is 'Keyed hash of the one-time password or magic-link token. Secret; compared in constant time.';
comment on column iam.challenges.binding_hash is 'Hash of the browser cookie nonce that must accompany a magic link. NULL for invite links, which have no requesting browser. Secret.';
comment on column iam.challenges.device_id is 'Random UUID of the requesting client device.';
comment on column iam.challenges.ip_address is 'Client IP address of the request (inet), used for per-IP rate limits. NULL when unknown.';
comment on column iam.challenges.attempt_count is 'Number of verification attempts made so far; never above max_attempt_count.';
comment on column iam.challenges.max_attempt_count is 'Maximum verification attempts allowed for this challenge, 1 to 10 (default 5).';
comment on column iam.challenges.created_at is 'UTC instant the challenge was issued; set by the database.';
comment on column iam.challenges.expires_at is 'UTC instant the challenge stops being valid: at most 5 minutes after creation for one-time passwords, 10 minutes for magic links, 168 hours for invites.';
comment on column iam.challenges.consumed_at is 'UTC instant the challenge was successfully used. NULL means unused; cannot be later than expires_at.';

comment on table iam.totp is 'Time-based one-time password (TOTP) second factor, at most one per user. Only confirmation and the replay counter change. Deleted when the user is anonymised. Written by the authentication module.';
comment on column iam.totp.user_id is 'Owner and primary key: one TOTP enrolment per user.';
comment on column iam.totp.secret_encrypted is 'TOTP shared secret encrypted with AES-GCM (key-version prefix). Secret; not granted to the read-only role.';
comment on column iam.totp.confirmed_at is 'UTC instant the user proved the first code. NULL means enrolment not finished; unconfirmed rows are ignored and purged.';
comment on column iam.totp.last_used_counter is 'Time-step counter of the last accepted code. Must strictly increase, which blocks replay of a code.';
comment on column iam.totp.created_at is 'UTC instant of enrolment start; set by the database, immutable.';

comment on table iam.recovery_codes is 'Single-use recovery codes for a lost second factor, ten per batch. Only used_at changes; regenerating deletes unused rows. Written by the authentication module.';
comment on column iam.recovery_codes.recovery_code_id is 'Primary key, random UUID v4.';
comment on column iam.recovery_codes.user_id is 'Owner of the code.';
comment on column iam.recovery_codes.code_hash is 'Keyed hash of the recovery code. Secret; unique per user.';
comment on column iam.recovery_codes.used_at is 'UTC instant the code was used. NULL means still valid.';
comment on column iam.recovery_codes.created_at is 'UTC instant the code was generated; set by the database.';

comment on table iam.refresh_tokens is 'Rotating refresh tokens for bearer sessions, grouped in families with reuse detection. Only used and revocation columns change. Purged 90 days after expiry or revocation. Written by the authentication module.';
comment on column iam.refresh_tokens.refresh_token_id is 'Primary key, random UUID v4.';
comment on column iam.refresh_tokens.token_family_id is 'Identifier of the rotation family: equals refresh_token_id of the first token and is inherited by every child. Reuse of a spent token revokes the whole family.';
comment on column iam.refresh_tokens.session_id is 'Session the token belongs to; tokens are deleted with the session.';
comment on column iam.refresh_tokens.parent_refresh_token_id is 'Token this one replaced during rotation. NULL for the first token of a family. At most one child per parent.';
comment on column iam.refresh_tokens.token_hash is 'Hash of the opaque refresh token. Secret; unique.';
comment on column iam.refresh_tokens.created_at is 'UTC instant the token was issued; set by the database.';
comment on column iam.refresh_tokens.expires_at is 'UTC instant the token expires: at most 30 days after creation and never after the session absolute_expires_at.';
comment on column iam.refresh_tokens.used_at is 'UTC instant the token was exchanged for a child. NULL means not yet used; a second use is reuse.';
comment on column iam.refresh_tokens.revoked_at is 'UTC instant the token was revoked. NULL means not revoked.';
comment on column iam.refresh_tokens.revoked_reason is 'Why the token was revoked. Allowed values: reuse_detected, logout, user_disabled, admin. NULL exactly when revoked_at is NULL.';

comment on table iam.method_policies is 'Authentication policy per role and per privileged action: allowed sign-in methods, second-factor requirement, session lifetimes, step-up window. Seeded by this migration; edited only by super_admin through the app, audited.';
comment on column iam.method_policies.policy_scope is 'What the row governs. Allowed values: role (sign-in and session rules for a role), action (step-up rule for a privileged action). Part of the primary key.';
comment on column iam.method_policies.subject_name is 'The role name (customer, agent, partner, operations, finance, tariff_admin, super_admin) or action name (payout_approve, rule_approve, rate_card_publish, user_admin) the row applies to. Part of the primary key.';
comment on column iam.method_policies.primary_authentication_methods is 'Allowed first-factor methods, array of: otp_sms, otp_whatsapp, magic_link, passkey, oauth. All five are enabled for every role by default (recommendations only, not restrictions); empty for action rows.';
comment on column iam.method_policies.recommended_authentication_methods is 'Recommended first-factor methods shown first in the sign-in UI for this role (UI hint only, never a restriction); empty for action rows.';
comment on column iam.method_policies.is_multi_factor_required is 'True when a second factor is required; then second_factor_methods is not empty. Always true for action rows.';
comment on column iam.method_policies.second_factor_methods is 'Allowed second factors, array of: passkey, totp. Empty when no second factor applies.';
comment on column iam.method_policies.session_max_age is 'Absolute session lifetime (interval). Required for role rows, NULL for action rows.';
comment on column iam.method_policies.session_idle_max_age is 'Idle session lifetime (interval), not above session_max_age. Required for role rows, NULL for action rows.';
comment on column iam.method_policies.step_up_window is 'How recent a step-up must be to authorise the action (interval, default 5 minutes). Required for action rows, NULL for role rows.';
comment on column iam.method_policies.updated_at is 'UTC instant of the last change; maintained by trigger.';

comment on table iam.throttles is 'Fixed-window rate-limit counters (verify failures and similar), upserted in one statement. UNLOGGED and purged hourly; written by the authentication module only.';
comment on column iam.throttles.key_hash is 'Hash of the counter key (kind plus IP address or target hash); primary key. Secret.';
comment on column iam.throttles.window_started_at is 'UTC instant the current counting window began.';
comment on column iam.throttles.hit_count is 'Number of hits in the current window; always above 0.';

comment on table iam.consents is 'Consent records per user and purpose (DPDP). Append-only except withdrawal; never deleted. Written by the app when a user grants or withdraws consent.';
comment on column iam.consents.consent_id is 'Primary key, UUID v7.';
comment on column iam.consents.user_id is 'User who gave the consent.';
comment on column iam.consents.purpose is 'Consent purpose key (lower case letters, digits, underscore, dot, hyphen), for example a marketing or data-processing purpose.';
comment on column iam.consents.notice_version is 'Version label of the privacy notice text shown when consent was given.';
comment on column iam.consents.granted_at is 'UTC instant consent was granted; set by the database.';
comment on column iam.consents.withdrawn_at is 'UTC instant consent was withdrawn. NULL means consent is in force; cannot precede granted_at. The only updatable column.';

comment on function iam.totp_guard() is 'Trigger function: only confirmed_at and last_used_counter of a TOTP row may change, and last_used_counter must never decrease (replay protection).';
comment on function iam.users_on_status_change() is 'Trigger function: when a user becomes disabled or anonymised, revokes their refresh tokens, sessions and passkeys; for anonymised also deletes TOTP, recovery codes, external identities and open challenges.';
comment on function iam.refresh_tokens_check_session() is 'Trigger function: a refresh token may not expire after its session absolute_expires_at.';
comment on function iam.challenges_check_invite() is 'Trigger function: an invite challenge requires the invited user to have a recorded mobile number, because acceptance is a one-time password to it.';

comment on constraint ck_users_contact on iam.users is 'Business rule: a user needs a mobile number or an e-mail address, except once anonymised.';
comment on constraint ck_users_mobile_number_e164 on iam.users is 'Format rule: E.164 international number (plus, country code 1-9, 8 to 15 digits); waived for anonymised users.';
comment on constraint ck_sessions_level_two_methods on iam.sessions is 'Business rule: assurance level 2 needs a passkey or at least two authentication methods.';
comment on constraint ck_sessions_idle_not_after_absolute on iam.sessions is 'Business rule: the idle expiry can never be later than the absolute expiry.';
comment on constraint ck_challenges_magic_link_binding on iam.challenges is 'Business rule: a magic link needs a browser binding unless it is an admin-issued invite (no requesting browser exists).';
comment on constraint ck_challenges_lifetime on iam.challenges is 'Business rule: lifetime caps of 5 minutes (one-time password), 10 minutes (magic link) and 168 hours (invite).';
comment on constraint ck_refresh_tokens_token_family on iam.refresh_tokens is 'Business rule: the first token of a family has no parent and its family id equals its own id; every child has a parent.';
comment on constraint ck_method_policies_role_shape on iam.method_policies is 'Business rule: role rows need at least one primary method and both session lifetimes.';
comment on constraint ck_method_policies_action_shape on iam.method_policies is 'Business rule: action rows need a step-up window and require a second factor.';
comment on index iam.uq_refresh_tokens_one_live_per_family is 'Business rule: exactly one live (unused, unrevoked) refresh token per family; a concurrent second use of a parent fails here and is treated as reuse.';

select platform.comment_unlabelled_objects();
