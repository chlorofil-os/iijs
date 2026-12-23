-- 0011_readonly_rls_hardening.sql
-- Closes the RLS trust gap of 0010: every policy there was created for PUBLIC and keyed on
-- app.actor_kind / app.user_id / app.partner_id, session settings ANY role can set. calc_readonly
-- (reporting, possibly a natural-language SQL edge) could therefore run
--   select set_config('app.actor_kind', 'staff', false)
-- and read every row its column grants allowed. After this migration:
--
--  1. Every setting-keyed policy applies only TO calc_app and calc_migrator. calc_migrator is the
--     DDL owner (FORCE RLS applies; data migrations run as actor_kind 'system'); it never serves
--     requests. calc_definer keeps its own fixed TO calc_definer policies (0010).
--  2. calc_readonly gets NO policy that reads a session setting. It gets explicit
--     FOR SELECT TO calc_readonly policies with FIXED predicates on tables that hold no PII or
--     secrets, plus column-level SELECT that omits the few free-text/PII columns of those tables:
--       policies.motor.vehicle_registration_number, quotes.quotes.calculation_inputs, commission.entries.entry_reason,
--       commission.batches.invoice_snapshot (legal-name snapshot), and every *_hash/*_encrypted column.
--     Chosen over security_invoker=false views: policies + column grants keep one mechanism, a new
--     column stays ungranted (fails closed), and no extra owner role is needed.
--     Readable: catalog.vehicle_classes, catalog.insurers, tariff.cards (published only) and the
--     other tariff tables, iam.method_policies, quotes.quotes, partners.partners, policies.policies,
--     policies.motor, commission.rules, commission.entries, commission.batches, commission.items,
--     commission.tax_rates.
--     No privilege and no policy (access denied, hence never any rows): iam.users, iam.user_roles,
--     iam.consents, the other iam tables, policies.policyholders, quotes.subjects, partners.kyc,
--     partners.tax_profiles, and the whole platform schema (documents, audit_log, settings,
--     number_sequences). calc_readonly has no USAGE on platform at all.
--  3. Trust boundary: calc_app is the ONLY role whose requests carry app.* settings. The server
--     must authenticate first, then set them with set_config(name, value, true) (transaction-local;
--     SET LOCAL equivalent) at the start of every transaction. Never set_config(..., false) or SET
--     SESSION on a pooled connection. Transaction-local settings revert at COMMIT/ROLLBACK, so the
--     next transaction on the same pooled connection sees them unset and RLS fails closed (tested
--     in tmp/db-proof.mjs). Anyone holding the calc_app password can claim any actor kind: protect
--     that credential like the DB superuser of the application.

do $$
declare r record;
begin
  for r in
    select p.polname, n.nspname, c.relname
      from pg_policy p
      join pg_class c on c.oid = p.polrelid
      join pg_namespace n on n.oid = c.relnamespace
     where p.polroles = array[0::oid]
       and n.nspname = any (array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform'])
  loop
    execute format('alter policy %I on %I.%I to calc_app, calc_migrator', r.polname, r.nspname, r.relname);
  end loop;
end $$;

-- readonly: rebuild grants from zero
do $$
declare sch text;
begin
  foreach sch in array array['iam', 'catalog', 'tariff', 'quotes', 'partners', 'policies', 'commission', 'platform'] loop
    execute format('revoke all on all tables in schema %I from calc_readonly', sch);
  end loop;
end $$;

do $$
declare
  q text;
  t text;
  cols text;
  readable text[] := array['catalog.vehicle_classes', 'catalog.insurers', 'tariff.cards', 'tariff.bands', 'tariff.own_damage_rates',
    'tariff.third_party_amounts', 'tariff.parameters', 'tariff.tax_rules', 'tariff.guideline_cards', 'tariff.guideline_override_rules',
    'tariff.guideline_disclosure_rules', 'tariff.insurer_override_cards', 'tariff.insurer_own_damage_overrides', 'tariff.insurer_parameter_overrides',
    'iam.method_policies', 'quotes.quotes', 'partners.partners', 'policies.policies', 'policies.motor', 'commission.rules', 'commission.entries',
    'commission.batches', 'commission.items', 'commission.tax_rates'];
begin
  foreach q in array readable loop
    t := split_part(q, '.', 2);
    select string_agg(format('%I', a.attname), ', ' order by a.attnum) into cols
      from pg_attribute a
     where a.attrelid = q::regclass and a.attnum > 0 and not a.attisdropped
       and a.attname !~ '(_hash|_encrypted)$'
       and (q, a.attname) not in (('policies.motor', 'vehicle_registration_number'), ('quotes.quotes', 'calculation_inputs'),
                                  ('commission.entries', 'entry_reason'), ('commission.batches', 'invoice_snapshot'));
    execute format('grant select (%s) on %s to calc_readonly', cols, q);
    if q = 'tariff.cards' then
      execute 'create policy policy_cards_readonly on tariff.cards for select to calc_readonly using (status = ''published'')';
    elsif q = 'tariff.guideline_cards' then
      execute 'create policy policy_guideline_cards_readonly on tariff.guideline_cards for select to calc_readonly using (status = ''published'')';
    elsif q = 'tariff.insurer_override_cards' then
      execute 'create policy policy_insurer_override_cards_readonly on tariff.insurer_override_cards for select to calc_readonly using (status = ''published'')';
    elsif q in ('tariff.bands', 'tariff.own_damage_rates', 'tariff.third_party_amounts', 'tariff.parameters', 'tariff.tax_rules') then
      execute format('create policy policy_%1$s_readonly on %2$s for select to calc_readonly
                      using (rate_card_id in (select c.rate_card_id from tariff.cards c))', t, q);
    elsif q in ('tariff.guideline_override_rules', 'tariff.guideline_disclosure_rules') then
      execute format('create policy policy_%1$s_readonly on %2$s for select to calc_readonly
                      using (guideline_id in (select g.guideline_id from tariff.guideline_cards g))', t, q);
    elsif q in ('tariff.insurer_own_damage_overrides', 'tariff.insurer_parameter_overrides') then
      execute format('create policy policy_%1$s_readonly on %2$s for select to calc_readonly
                      using (insurer_override_id in (select o.insurer_override_id from tariff.insurer_override_cards o))', t, q);
    else
      execute format('create policy policy_%1$s_readonly on %2$s for select to calc_readonly using (true)', t, q);
    end if;
  end loop;
end $$;

select platform.comment_unlabelled_objects();
