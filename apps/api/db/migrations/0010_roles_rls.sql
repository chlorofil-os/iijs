-- 0010_roles_rls.sql
-- Least-privilege grants, FORCE row level security with fail-closed session settings, the
-- cross-owner duplicate-check functions' grants.
--
-- Session contract (set per request transaction with set_config(name, value, true)):
--   app.actor_kind  staff | system | partner | agent | authentication      (anything else = no access)
--   app.user_id     uuid of the authenticated user
--   app.partner_id  uuid of the caller's partner profile (partner kind)
-- Unset or invalid => platform.actor_kind() is NULL => every policy is false => zero rows.
-- Customers use actor kind 'agent' (owner scoped); the design lists no 'customer' kind.
--
-- Defaults taken:
--  * RLS is ENABLED and FORCED on all 38 tables (not only "scoped" ones) so an unscoped
--    session sees nothing anywhere; catalog/tariff/settings are readable by any set kind.
--  * Non-staff kinds see only PUBLISHED rate cards (and their content); drafts are staff-only.
--  * 'authentication' kind (pre-login): select+update on users (status invited/active only), insert
--    users with status invited/active and user_roles with role 'customer' only (register
--    flow), select+update on passkeys / totp / recovery codes / external identities,
--    select+insert+update on sessions and refresh tokens, all on challenges / oauth states /
--    throttles, insert audit_log. The design lists "read users"; verification, activation
--    and rotation need the writes. Column grants and triggers bound them.
--  * challenges, oauth_states, throttles: authentication and system only (not staff).
--  * calc_migrator is subject to FORCE RLS too. Data migrations run with actor_kind
--    'system' (the runner sets it). calc_migrator never serves requests (NOLOGIN unless
--    CALC_MIGRATOR_PASSWORD is set for deployment).
--  * The cross-owner duplicate checks are SECURITY DEFINER functions owned by the NOLOGIN
--    role calc_definer (specs/05 11.2, 11.4): column-level SELECT on exactly the columns
--    read, one FOR SELECT TO calc_definer USING (true) policy per table read. Two functions:
--    policy_number_taken_elsewhere (specs/05) and pan_hash_taken_elsewhere (override a: pan_hash
--    is not globally unique). EXECUTE for calc_app only.
--  * settings is staff/system only and number_sequences system only (specs/05 11.3);
--    documents with quote_id are visible to the agent kind via the own quote, not to partner.
--  * GUC-based RLS trusts the connection: any role can SET app.actor_kind. calc_readonly
--    is therefore only as trusted as whoever holds its password (design, "Unsure" 4).
--  * One Postgres schema per context (0001). Every grant, policy and function below is
--    schema-qualified; calc_app and calc_readonly get USAGE only (no CREATE on any schema or on
--    public), and no role relies on search_path. calc_app gets no DDL. pg-boss installs its own schema under a
--    separate, privileged step and is outside this migration.

-- ---------------------------------------------------------------- session helpers
create function platform.actor_kind() returns text
language sql stable parallel safe as $$
  select case when setting_value in ('staff', 'system', 'partner', 'agent', 'authentication') then setting_value end
  from (select nullif(current_setting('app.actor_kind', true), '') as setting_value) setting
$$;

create function platform.actor_user_id() returns uuid
language sql stable parallel safe as $$
  select case when setting_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then setting_value::uuid end
  from (select current_setting('app.user_id', true) as setting_value) setting
$$;

create function platform.actor_partner_id() returns uuid
language sql stable parallel safe as $$
  select case when setting_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then setting_value::uuid end
  from (select current_setting('app.partner_id', true) as setting_value) setting
$$;

-- ---------------------------------------------------------------- schema + table privileges
do $$
declare sch text;
begin
  foreach sch in array array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform'] loop
    execute format('revoke all on all tables in schema %I from public, calc_app, calc_readonly', sch);
    execute format('revoke all on all sequences in schema %I from public, calc_app, calc_readonly', sch);
    execute format('revoke all on all functions in schema %I from public', sch);
    execute format('revoke create on schema %I from public, calc_app, calc_readonly', sch);
    execute format('grant usage on schema %I to calc_app', sch);
  end loop;
  -- calc_readonly reads only the contexts that hold readable tables (0011); platform (helpers,
  -- audit, documents, settings) and every table outside that list stay out of reach.
  foreach sch in array array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission'] loop
    execute format('grant usage on schema %I to calc_readonly', sch);
  end loop;
end $$;
-- helper functions are harmless and needed by calc_app (column defaults, generated columns, policies)
grant execute on function platform.actor_kind(), platform.actor_user_id(), platform.actor_partner_id(),
  platform.uuid_v7(), platform.financial_year(date) to calc_app;
-- the jsonb shape predicates run inside CHECK constraints, which are evaluated with the privileges of the writing role
grant execute on function platform.jsonb_is_decimal_string(jsonb, integer), platform.jsonb_has_keys(jsonb, text[]),
  platform.jsonb_paths_are_decimal_strings(jsonb, text[], integer), platform.jsonb_amount_keys_are_decimal_strings(jsonb),
  platform.jsonb_array_of_objects_ok(jsonb, text[], text[], integer), platform.jsonb_values_are_objects_with_keys(jsonb, text[]),
  platform.jsonb_keys_are_strings(jsonb, text[]) to calc_app;
grant usage on sequence partners.partner_code_sequence to calc_app;


-- calc_app: DML per table. Immutable tables get SELECT + INSERT only; mutable tables get
-- column-level UPDATE lists. (Triggers in 0001-0009 enforce the same rules for the owner.)
grant select, insert, update (full_name, mobile_number, email_address, mobile_verified_at, email_verified_at, webauthn_handle, organisation_name, state_code, pin_code, encryption_public_key, status, updated_at)
  on iam.users to calc_app;
grant select, insert, delete on iam.user_roles to calc_app;
grant select, insert, update (signature_count, is_backed_up, last_used_at, device_name, revoked_at) on iam.passkeys to calc_app;
grant select, insert, delete, update (linked_email_address, is_email_verified, last_login_at) on iam.external_identities to calc_app;
grant select, insert, delete on iam.oauth_states to calc_app;
grant select, insert, delete, update (attempt_count, consumed_at) on iam.challenges to calc_app;
grant select, insert, delete, update (confirmed_at, last_used_counter) on iam.totp to calc_app;
grant select, insert, delete, update (used_at) on iam.recovery_codes to calc_app;
grant select, insert, delete, update (last_seen_at, idle_expires_at, token_hash, step_up_at, revoked_at, revoked_reason) on iam.sessions to calc_app;
grant select, insert, delete, update (used_at, revoked_at, revoked_reason) on iam.refresh_tokens to calc_app;
grant select, insert, update (primary_authentication_methods, recommended_authentication_methods, is_multi_factor_required, second_factor_methods, session_max_age, session_idle_max_age, step_up_window, updated_at) on iam.method_policies to calc_app;
grant select, insert, delete, update (window_started_at, hit_count) on iam.throttles to calc_app;
grant select, insert, update (withdrawn_at) on iam.consents to calc_app;

grant select, insert, update (vehicle_class_label, sort_order) on catalog.vehicle_classes to calc_app;
grant select, insert, update (insurer_name, lines_of_business, logo_object_key, aliases, merged_into_insurer_id, is_active, updated_at) on catalog.insurers to calc_app;

grant select, insert, delete, update (status, valid_during, checksum, source_reference, approved_by_user_id) on tariff.cards to calc_app;
grant select, insert, update, delete on tariff.bands, tariff.own_damage_rates, tariff.third_party_amounts,
  tariff.parameters, tariff.tax_rules to calc_app;
grant select, insert, delete, update (status, valid_during, checksum, source_reference, approved_by_user_id) on tariff.guideline_cards, tariff.insurer_override_cards to calc_app;
grant select, insert, update, delete on tariff.guideline_override_rules, tariff.guideline_disclosure_rules,
  tariff.insurer_own_damage_overrides, tariff.insurer_parameter_overrides to calc_app;

grant select, insert, update (hidden_at) on quotes.quotes to calc_app;
grant select, insert, delete, update (insured_name, vehicle_registration_number) on quotes.subjects to calc_app;

grant select, insert, update (parent_partner_id, partner_type, is_self_booking_enabled, status, updated_at) on partners.partners to calc_app;
grant select, insert, update (pan_encrypted, pan_hash, aadhaar_last_four_digits, bank_account_encrypted, ifsc_code, bank_name,
  account_holder_name, address_line_1, address_line_2, city, state_code, pin_code, licence_number, licence_expires_on, updated_at)
  on partners.kyc to calc_app;
grant select, insert, update (valid_during) on partners.tax_profiles to calc_app;
grant select, insert, update (status, verified_by_user_id, verified_at, rejection_reason, virus_scan_status) on platform.documents to calc_app;

grant select, insert, update (full_name, mobile_number, email_address, postal_address, anonymised_at, updated_at) on policies.policyholders to calc_app;
grant select, insert, update (insurer_policy_number, policyholder_id, line_of_business, product, net_premium_amount, payment_type, policy_start_on, policy_end_on,
  issued_on, status, cancelled_on, source_quote_id, sum_insured_amount, updated_at) on policies.policies to calc_app;
grant select, insert, update (cover_type, vehicle_class_code, vehicle_subtype, fuel_type, vehicle_registration_number, vehicle_make, vehicle_model, seat_count, engine_capacity_cc,
  own_damage_premium_amount, third_party_premium_amount, updated_at) on policies.motor to calc_app;

grant select, insert, update (valid_during, approved_by_user_id, approved_at) on commission.rules to calc_app;
grant select, insert on commission.entries to calc_app;
grant select, insert, delete, update (status, total_payable_amount, approved_by_user_id, paid_amount, payment_mode, utr, paid_on, invoice_number, invoice_financial_year,
  invoice_snapshot, updated_at) on commission.batches to calc_app;
grant select, insert, delete on commission.items to calc_app;
grant select, insert, update (valid_during) on commission.tax_rates to calc_app;

grant select, insert on platform.audit_log to calc_app;
grant select, insert, update (description) on platform.setting_definitions to calc_app;
grant select, insert, update (setting_value, updated_by_user_id, updated_at) on platform.settings to calc_app;
grant select, insert, update (last_issued_number, updated_at) on platform.number_sequences to calc_app;

-- calc_readonly: column-level SELECT. Built from the live catalog so a future column that is
-- not explicitly listed fails closed. Never granted: *_hash, *_encrypted, credential_id,
-- public_key, webauthn_handle. No privilege at all on the six authentication secret tables.
do $$
declare r record;
begin
  for r in
    select n.nspname, c.relname, string_agg(format('%I', a.attname), ', ' order by a.attnum) as cols
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace and n.nspname = any (array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission'])
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
     where c.relkind in ('r', 'p')
       and (n.nspname, c.relname) not in (('iam', 'challenges'), ('iam', 'oauth_states'), ('iam', 'throttles'),
                             ('iam', 'totp'), ('iam', 'recovery_codes'), ('iam', 'refresh_tokens'))
       and a.attname !~ '(_hash|_encrypted)$'
       and a.attname not in ('credential_id', 'public_key', 'webauthn_handle')
     group by n.nspname, c.relname
  loop
    execute format('grant select (%s) on %I.%I to calc_readonly', r.cols, r.nspname, r.relname);
  end loop;
end $$;

-- ---------------------------------------------------------------- RLS: enable + force everywhere
do $$
declare t text;
begin
  for t in select format('%I.%I', n.nspname, c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = any (array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform']) and c.relkind in ('r', 'p')
              and (n.nspname, c.relname) <> ('platform', 'schema_migrations')
  loop
    execute format('alter table %s enable row level security', t);
    execute format('alter table %s force row level security', t);
  end loop;
end $$;

-- staff and system: everything (RBAC between staff roles is app-layer by design).
-- Excluded: the three tables only the authentication module and jobs may touch.
do $$
declare
  t text;
  q text;
begin
  for t in select format('%I.%I', n.nspname, c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = any (array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform']) and c.relkind in ('r', 'p')
              and (n.nspname, c.relname) not in (('platform', 'schema_migrations'), ('iam', 'challenges'), ('iam', 'oauth_states'),
                                                 ('iam', 'throttles'), ('platform', 'number_sequences'), ('platform', 'audit_log'))
  loop
    execute format($f$create policy policy_%1$s_staff on %2$s for all
      using ((select platform.actor_kind()) in ('staff', 'system'))
      with check ((select platform.actor_kind()) in ('staff', 'system'))$f$, split_part(t, '.', 2), t);
  end loop;
  -- audit_log: staff and system may read it; their inserts go through policy_audit_log_insert like every other actor
  create policy policy_audit_log_staff_select on platform.audit_log for select
    using ((select platform.actor_kind()) in ('staff', 'system'));
  create policy policy_number_sequences_system on platform.number_sequences for all
    using ((select platform.actor_kind()) = 'system') with check ((select platform.actor_kind()) = 'system');
  foreach q in array array['iam.challenges', 'iam.oauth_states', 'iam.throttles'] loop
    execute format($f$create policy policy_%1$s_authentication on %2$s for all
      using ((select platform.actor_kind()) in ('authentication', 'system'))
      with check ((select platform.actor_kind()) in ('authentication', 'system'))$f$, split_part(q, '.', 2), q);
  end loop;
end $$;

-- ---------------------------------------------------------------- identity
-- users
create policy policy_users_self_select on iam.users for select
  using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()));
create policy policy_users_self_update on iam.users for update
  using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()) and status = 'active')
  with check (user_id = (select platform.actor_user_id()) and status = 'active');
create policy policy_users_authentication_select on iam.users for select using ((select platform.actor_kind()) = 'authentication');
create policy policy_users_authentication_insert on iam.users for insert
  with check ((select platform.actor_kind()) = 'authentication' and status in ('invited', 'active'));
create policy policy_users_authentication_update on iam.users for update
  using ((select platform.actor_kind()) = 'authentication' and status in ('invited', 'active'))
  with check (status in ('invited', 'active'));

create policy policy_user_roles_self_select on iam.user_roles for select
  using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()));
create policy policy_user_roles_authentication_select on iam.user_roles for select using ((select platform.actor_kind()) = 'authentication');
create policy policy_user_roles_authentication_insert on iam.user_roles for insert
  with check ((select platform.actor_kind()) = 'authentication' and role_name = 'customer');

create policy policy_consents_self on iam.consents for all
  using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()))
  with check ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()));

-- own-row tables (owner kinds) + authentication-kind access
do $$
declare q text;
begin
  foreach q in array array['iam.passkeys', 'iam.external_identities', 'iam.totp', 'iam.recovery_codes'] loop
    execute format($f$create policy policy_%1$s_self on %2$s for all
      using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()))
      with check ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()))$f$, split_part(q, '.', 2), q);
    execute format($f$create policy policy_%1$s_authentication_select on %2$s for select using ((select platform.actor_kind()) = 'authentication')$f$, split_part(q, '.', 2), q);
    execute format($f$create policy policy_%1$s_authentication_update on %2$s for update
      using ((select platform.actor_kind()) = 'authentication') with check ((select platform.actor_kind()) = 'authentication')$f$, split_part(q, '.', 2), q);
  end loop;
end $$;

-- sessions and refresh tokens: owners may read and revoke their own, never insert
create policy policy_sessions_self_select on iam.sessions for select
  using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()));
create policy policy_sessions_self_update on iam.sessions for update
  using ((select platform.actor_kind()) in ('partner', 'agent') and user_id = (select platform.actor_user_id()))
  with check (user_id = (select platform.actor_user_id()));
create policy policy_sessions_authentication on iam.sessions for all
  using ((select platform.actor_kind()) = 'authentication') with check ((select platform.actor_kind()) = 'authentication');

create policy policy_refresh_tokens_self_select on iam.refresh_tokens for select
  using ((select platform.actor_kind()) in ('partner', 'agent')
         and session_id in (select s.session_id from iam.sessions s where s.user_id = (select platform.actor_user_id())));
create policy policy_refresh_tokens_self_update on iam.refresh_tokens for update
  using ((select platform.actor_kind()) in ('partner', 'agent')
         and session_id in (select s.session_id from iam.sessions s where s.user_id = (select platform.actor_user_id())))
  with check (session_id in (select s.session_id from iam.sessions s where s.user_id = (select platform.actor_user_id())));
create policy policy_refresh_tokens_authentication on iam.refresh_tokens for all
  using ((select platform.actor_kind()) = 'authentication') with check ((select platform.actor_kind()) = 'authentication');

create policy policy_method_policies_read on iam.method_policies for select using ((select platform.actor_kind()) is not null);

-- ---------------------------------------------------------------- catalog, tariff, settings (read for any set kind)
do $$
declare q text;
begin
  foreach q in array array['catalog.vehicle_classes', 'catalog.insurers'] loop
    execute format($f$create policy policy_%1$s_read on %2$s for select using ((select platform.actor_kind()) is not null)$f$, split_part(q, '.', 2), q);
  end loop;
  foreach q in array array['tariff.bands', 'tariff.own_damage_rates', 'tariff.third_party_amounts', 'tariff.parameters', 'tariff.tax_rules'] loop
    execute format($f$create policy policy_%1$s_read on %2$s for select
      using ((select platform.actor_kind()) is not null
             and rate_card_id in (select c.rate_card_id from tariff.cards c))$f$, split_part(q, '.', 2), q);
  end loop;
  foreach q in array array['tariff.guideline_override_rules', 'tariff.guideline_disclosure_rules'] loop
    execute format($f$create policy policy_%1$s_read on %2$s for select
      using ((select platform.actor_kind()) is not null
             and guideline_id in (select g.guideline_id from tariff.guideline_cards g))$f$, split_part(q, '.', 2), q);
  end loop;
  foreach q in array array['tariff.insurer_own_damage_overrides', 'tariff.insurer_parameter_overrides'] loop
    execute format($f$create policy policy_%1$s_read on %2$s for select
      using ((select platform.actor_kind()) is not null
             and insurer_override_id in (select o.insurer_override_id from tariff.insurer_override_cards o))$f$, split_part(q, '.', 2), q);
  end loop;
end $$;
create policy policy_cards_read_published on tariff.cards for select
  using ((select platform.actor_kind()) is not null and status = 'published');
create policy policy_guideline_cards_read_published on tariff.guideline_cards for select
  using ((select platform.actor_kind()) is not null and status = 'published');
create policy policy_insurer_override_cards_read_published on tariff.insurer_override_cards for select
  using ((select platform.actor_kind()) is not null and status = 'published');

-- ---------------------------------------------------------------- quotes
create policy policy_quotes_owner_select on quotes.quotes for select
  using ((select platform.actor_kind()) in ('partner', 'agent') and owner_user_id = (select platform.actor_user_id()));
create policy policy_quotes_owner_insert on quotes.quotes for insert
  with check ((select platform.actor_kind()) in ('partner', 'agent') and owner_user_id = (select platform.actor_user_id()));
create policy policy_quotes_owner_update on quotes.quotes for update
  using ((select platform.actor_kind()) in ('partner', 'agent') and owner_user_id = (select platform.actor_user_id()))
  with check (owner_user_id = (select platform.actor_user_id()));
create policy policy_subjects_owner on quotes.subjects for all
  using ((select platform.actor_kind()) in ('partner', 'agent')
         and quote_id in (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())))
  with check ((select platform.actor_kind()) in ('partner', 'agent')
         and quote_id in (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())));

-- ---------------------------------------------------------------- partner-scoped (kind = partner)
create policy policy_partners_own on partners.partners for select
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_kyc_own on partners.kyc for select
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_tax_profiles_own on partners.tax_profiles for select
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));

create policy policy_policyholders_own on policies.policyholders for all
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()))
  with check ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_policies_own on policies.policies for all
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()))
  with check ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_motor_own on policies.motor for all
  using ((select platform.actor_kind()) = 'partner' and policy_id in (select p.policy_id from policies.policies p))
  with check ((select platform.actor_kind()) = 'partner' and policy_id in (select p.policy_id from policies.policies p));

create policy policy_entries_own on commission.entries for select
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_batches_own on commission.batches for select
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_items_own on commission.items for select
  using ((select platform.actor_kind()) = 'partner' and batch_id in (select b.batch_id from commission.batches b));

-- documents: partner kind sees partner/policy documents; agent kind sees quote documents of own quotes
create policy policy_documents_select on platform.documents for select
  using (((select platform.actor_kind()) = 'partner'
          and (partner_id = (select platform.actor_partner_id()) or policy_id in (select p.policy_id from policies.policies p)))
      or ((select platform.actor_kind()) = 'agent'
          and quote_id in (select q.quote_id from quotes.quotes q)));
-- A partner uploads a document as a fresh pending, unscanned, unverified row. Verification and scan
-- results are written by staff and the scan job (the staff and system policy), never by a partner: the
-- partner has no UPDATE policy at all, because every updatable column of the table is a verification or scan column.
create policy policy_documents_insert on platform.documents for insert
  with check ((select platform.actor_kind()) = 'partner'
              and (partner_id = (select platform.actor_partner_id())
                   or policy_id in (select p.policy_id from policies.policies p))
              and status = 'pending' and virus_scan_status = 'pending'
              and verified_by_user_id is null and verified_at is null and rejection_reason is null);

-- ---------------------------------------------------------------- audit
-- The row may not claim another user as actor (NULL stays allowed: system jobs and failed sign-ins of unknown
-- users), and a system session must record itself as role 'system'.
create policy policy_audit_log_insert on platform.audit_log for insert
  with check ((select platform.actor_kind()) is not null
              and (actor_user_id is null or actor_user_id = (select platform.actor_user_id()))
              and ((select platform.actor_kind()) <> 'system' or actor_role_name = 'system'));

-- ---------------------------------------------------------------- calc_definer + duplicate checks
grant usage on schema policies, partners to calc_definer;
grant select (insurer_id, insurer_policy_number, partner_id) on policies.policies to calc_definer;
grant select (pan_hash, partner_id) on partners.kyc to calc_definer;
create policy policy_policies_definer on policies.policies for select to calc_definer using (true);
create policy policy_kyc_definer on partners.kyc for select to calc_definer using (true);

-- Functions are created by calc_migrator in the schema of the table they read, then ownership
-- moves to calc_definer (needs CREATE on that schema for the duration of the ALTER only).
-- search_path is pinned to pg_catalog (+ pg_temp last): the bodies are fully schema-qualified.
create function policies.policy_number_taken_elsewhere(in_insurer_id uuid, in_insurer_policy_number text, in_partner_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from policies.policies
                  where insurer_id = in_insurer_id
                    and insurer_policy_number = upper(btrim(in_insurer_policy_number))
                    and partner_id <> in_partner_id)
$$;
create function partners.pan_hash_taken_elsewhere(in_pan_hash text, in_partner_id uuid)
returns boolean language sql stable security definer
set search_path = pg_catalog, pg_temp as $$
  select exists (select 1 from partners.kyc
                  where pan_hash = in_pan_hash and partner_id <> in_partner_id)
$$;
comment on function policies.policy_number_taken_elsewhere(uuid, text, uuid) is 'SECURITY DEFINER, owned by calc_definer, EXECUTE for calc_app only. Returns true when another partner already holds this insurer policy number (input is trimmed and upper-cased). Boolean only, so no other partner''s row is revealed.';
comment on function partners.pan_hash_taken_elsewhere(text, uuid) is 'SECURITY DEFINER, owned by calc_definer, EXECUTE for calc_app only. Returns true when another partner already has this PAN hash in partners.kyc. Boolean only, so no other partner''s data is revealed.';
-- ACLs first (as owner calc_migrator; calc_migrator is NOINHERIT so it could not do this after the
-- ownership change), then ownership; the ACL entries move with the owner.
revoke all on function policies.policy_number_taken_elsewhere(uuid, text, uuid) from public;
revoke all on function partners.pan_hash_taken_elsewhere(text, uuid) from public;
grant execute on function policies.policy_number_taken_elsewhere(uuid, text, uuid) to calc_app;
grant execute on function partners.pan_hash_taken_elsewhere(text, uuid) to calc_app;
grant create on schema policies, partners to calc_definer;
alter function policies.policy_number_taken_elsewhere(uuid, text, uuid) owner to calc_definer;
alter function partners.pan_hash_taken_elsewhere(text, uuid) owner to calc_definer;
revoke create on schema policies, partners from calc_definer;

comment on function platform.actor_kind() is 'Returns the actor kind of the current transaction (staff, system, partner, agent or authentication) from the app.actor_kind session setting, or NULL when unset or invalid; row level security fails closed on NULL.';
comment on function platform.actor_user_id() is 'Returns the authenticated user id from the app.user_id session setting as uuid, or NULL when unset or not a valid uuid.';
comment on function platform.actor_partner_id() is 'Returns the caller''s partner id from the app.partner_id session setting as uuid, or NULL when unset or not a valid uuid.';

select platform.comment_unlabelled_objects();
