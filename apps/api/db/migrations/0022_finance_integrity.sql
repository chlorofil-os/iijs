-- M-12 through M-14. Never derive authorization from possession of a document.
alter table partners.partners add column is_solicitation_authorised boolean not null default false;
comment on column partners.partners.is_solicitation_authorised is 'True only after verification of current authority to solicit. Recheck validity at accrual.';
grant update (is_solicitation_authorised) on partners.partners to calc_app;

-- The old format did not require a component. A silent default would misprice existing rows.
do $$
begin
  if exists (select 1 from commission.tax_rates where tax_kind = 'commission_gst') then
    raise exception 'Existing commission GST rows require an approved component mapping before migration 0022';
  end if;
end $$;
alter table commission.tax_rates
  drop constraint ex_tax_rates_no_overlap,
  drop constraint ck_tax_rates_tax_category,
  add column gst_component text not null default '-',
  add constraint ck_tax_rates_dimensions check (
    (tax_kind = 'tds' and gst_component = '-' and tax_category in ('individual','company','huf','other'))
    or (tax_kind = 'commission_gst' and gst_component in ('cgst','sgst','igst')
        and tax_section = '-' and tax_category = '-' and pan_status = '-'
        and annual_threshold_amount is null and not is_catch_up_on_threshold)
  ),
  add constraint ex_tax_rates_no_overlap exclude using gist
    (tax_kind with =, tax_section with =, tax_category with =, pan_status with =,
     gst_component with =, valid_during with &&);
comment on column commission.tax_rates.gst_component is 'CGST, SGST or IGST in lowercase for commission GST. Hyphen for TDS.';
comment on column commission.tax_rates.tax_category is 'Payee category for TDS. Hyphen for commission GST.';
grant select (gst_component) on commission.tax_rates to calc_readonly;

alter table platform.documents
  drop constraint ck_documents_one_owner,
  add column batch_id uuid,
  add constraint fk_documents_batch_id foreign key (batch_id) references commission.batches (batch_id) on delete restrict,
  add constraint uq_documents_batch_id_document_type_version_number unique (batch_id, document_type, version_number),
  add constraint ck_documents_one_owner check (num_nonnulls(partner_id, policy_id, quote_id, batch_id) = 1),
  add constraint ck_documents_batch_type check (batch_id is null or document_type in ('invoice', 'statement'));
comment on column platform.documents.batch_id is 'Owning payout batch for newly generated invoices and statements.';
create policy policy_documents_batch_read on platform.documents for select to calc_app
  using ((select platform.actor_kind()) = 'partner' and batch_id in
    (select b.batch_id from commission.batches b where b.partner_id = (select platform.actor_partner_id())));
comment on policy policy_documents_batch_read on platform.documents is 'Partners may read PDFs of their own visible payout batches.';
select platform.comment_unlabelled_objects();
