-- AP-03: the catalog tests of doc 05 §11.5 on the schema built so far.

-- §11.3: the authentication kind is limited to the auth tables; it does not read reference data.
-- A restrictive policy per reference table keeps the permissive read policies of migration 0010 as they are.
do $$
declare q text;
begin
  foreach q in array array['catalog.vehicle_classes', 'catalog.insurers',
                           'tariff.cards', 'tariff.bands', 'tariff.own_damage_rates', 'tariff.third_party_amounts',
                           'tariff.parameters', 'tariff.tax_rules',
                           'tariff.guideline_cards', 'tariff.guideline_override_rules', 'tariff.guideline_disclosure_rules',
                           'tariff.insurer_override_cards', 'tariff.insurer_own_damage_overrides',
                           'tariff.insurer_parameter_overrides'] loop
    execute format($f$create policy policy_%1$s_not_authentication on %2$s as restrictive for select to calc_app, calc_migrator
      using ((select platform.actor_kind()) is distinct from 'authentication')$f$, split_part(q, '.', 2), q);
    execute format($f$comment on policy policy_%1$s_not_authentication on %2$s is %3$L$f$, split_part(q, '.', 2), q,
      'Pre-authentication requests do not read reference data (doc 05 §11.3).');
  end loop;
end $$;

-- §11.2: calc_readonly reads only the tables listed there; share links hold a token hash.
revoke all on quotes.share_links from calc_readonly;

-- §11.1: every foreign key is covered by an index.
create index ix_recoverable_settlements_settled_by_user_id on commission.recoverable_settlements (settled_by_user_id);
comment on index commission.ix_recoverable_settlements_settled_by_user_id is 'Covers the FK to the settling user.';
create index ix_policies_partner_id_renewal_of_policy_id on policies.policies (partner_id, renewal_of_policy_id);
comment on index policies.ix_policies_partner_id_renewal_of_policy_id is 'Covers the composite FK to the renewed policy.';
create index ix_renewals_partner_id_policy_id on policies.renewals (partner_id, policy_id);
comment on index policies.ix_renewals_partner_id_policy_id is 'Covers the composite FK to the policy being renewed.';
drop index policies.ix_renewals_partner_id;

-- §11.4: the renewal key is owner-scoped. The composite FK already ties it to the partner, so this keeps the same rows unique.
drop index policies.uq_policies_renewal_of_policy_id;
create unique index uq_policies_partner_id_renewal_of_policy_id on policies.policies (partner_id, renewal_of_policy_id)
  where renewal_of_policy_id is not null and status = 'booked';
comment on index policies.uq_policies_partner_id_renewal_of_policy_id is 'A policy is renewed by one booked policy; a cancelled renewal frees it.';

-- §11.4: every SECURITY DEFINER function is owned by calc_definer. lock_business_placement (0023) takes a
-- FOR SHARE lock, which needs UPDATE on a column besides SELECT; the table is outside RLS (§11.2), so no policy.
grant usage on schema iam to calc_definer;
grant select (singleton, tenant_id, epoch, is_active), update (is_active) on iam.business_placement to calc_definer;
grant create on schema iam to calc_definer;
alter function iam.lock_business_placement() owner to calc_definer;
revoke create on schema iam from calc_definer;
