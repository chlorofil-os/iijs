-- QUO-03: a partner may quote like an agent, but the documents policy of 0010 shows quote PDFs to the
-- agent kind only, so the PDF of a partner's own quote was invisible to its owner.
create policy policy_documents_quote_partner_read on platform.documents for select to calc_app
  using ((select platform.actor_kind()) = 'partner' and quote_id in
    (select q.quote_id from quotes.quotes q where q.owner_user_id = (select platform.actor_user_id())));
comment on policy policy_documents_quote_partner_read on platform.documents is 'Partners may read the PDFs of the quotes they own.';
select platform.comment_unlabelled_objects();
