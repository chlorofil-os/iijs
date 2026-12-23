-- @privileged
-- Creating the extension and assigning the new schema require the provisioning role.
create extension if not exists pg_trgm with schema public;
create schema reporting authorization calc_migrator;
set local role calc_migrator;
comment on schema reporting is 'Read-only projections. Caller privileges and row policies remain in effect.';
grant usage on schema reporting to calc_app, calc_readonly;

create index ix_policyholders_full_name_trigram on policies.policyholders
  using gin (lower(full_name) public.gin_trgm_ops);
comment on index policies.ix_policyholders_full_name_trigram is 'Case-insensitive name search within caller-visible policyholders.';
create index ix_policies_insurer_policy_number_trigram on policies.policies
  using gin (insurer_policy_number public.gin_trgm_ops);
comment on index policies.ix_policies_insurer_policy_number_trigram is 'Search stored uppercase insurer policy numbers.';

create view reporting.policy_expiry with (security_invoker = true) as
  select policy_id, partner_id, insurer_id, policy_end_on, status, net_premium_amount
  from policies.policies;
comment on view reporting.policy_expiry is 'One row per visible booking for expiry reports. Excludes customer identifiers.';
comment on column reporting.policy_expiry.policy_id is 'Source policy identifier.';
comment on column reporting.policy_expiry.partner_id is 'Selling partner.';
comment on column reporting.policy_expiry.insurer_id is 'Underwriting insurer.';
comment on column reporting.policy_expiry.policy_end_on is 'Last day of coverage.';
comment on column reporting.policy_expiry.status is 'Current policy status.';
comment on column reporting.policy_expiry.net_premium_amount is 'Booked premium before tax in INR.';
grant select on reporting.policy_expiry to calc_app, calc_readonly;

create view reporting.licence_expiry with (security_invoker = true) as
  select partner_id, licence_expires_on from partners.kyc where licence_expires_on is not null;
comment on view reporting.licence_expiry is 'Licence renewal dates for authorized KYC readers only.';
comment on column reporting.licence_expiry.partner_id is 'Partner whose licence expires.';
comment on column reporting.licence_expiry.licence_expires_on is 'Recorded licence expiry date.';
grant select on reporting.licence_expiry to calc_app;
