-- COM-05: a payout the bank rejected is sent again (failed -> approved). Its total, approver and invoice stay frozen;
-- the UTR and the date are recorded anew. Everything else in the guard is as in 0008. Payouts join the installed modules.
set local role calc_migrator;
create or replace function commission.batches_guard() returns trigger language plpgsql as $$
declare
  items_payable_amount numeric(12,2);
  item_count integer;
  transition_allowed boolean;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'payout batch is % and cannot be deleted', old.status using errcode = 'restrict_violation';
    end if;
    return old;
  end if;
  if new.status <> old.status then
    transition_allowed := case old.status
      when 'draft'      then new.status in ('approved', 'cancelled')
      when 'approved'   then new.status in ('paid', 'failed', 'cancelled')
      when 'paid'       then new.status in ('reconciled', 'reversed')
      when 'reconciled' then new.status in ('reversed')
      when 'failed'     then new.status in ('approved', 'cancelled')
      else false end;
    if not transition_allowed then
      raise exception 'payout batch: transition % -> % is not allowed', old.status, new.status using errcode = 'restrict_violation';
    end if;
  end if;
  if old.status = 'draft' and new.status = 'approved' then
    select coalesce(sum(e.payable_amount), 0), count(*) into items_payable_amount, item_count
      from commission.items i join commission.entries e on e.entry_id = i.entry_id
     where i.batch_id = old.batch_id;
    if item_count = 0 or items_payable_amount <> new.total_payable_amount then
      raise exception 'payout batch approval: total_payable_amount (%) must equal the sum of % item(s) (%)', new.total_payable_amount, item_count, items_payable_amount
        using errcode = 'check_violation';
    end if;
  elsif old.status <> 'draft' then
    if new.total_payable_amount is distinct from old.total_payable_amount or new.approved_by_user_id is distinct from old.approved_by_user_id
       or new.invoice_number is distinct from old.invoice_number or new.invoice_financial_year is distinct from old.invoice_financial_year
       or new.invoice_snapshot is distinct from old.invoice_snapshot then
      raise exception 'payout batch: total_payable_amount, approved_by_user_id and invoice columns are frozen after approval'
        using errcode = 'restrict_violation';
    end if;
    if old.status in ('paid', 'reconciled', 'reversed', 'failed')
       and (new.paid_amount is distinct from old.paid_amount or new.utr is distinct from old.utr
            or new.paid_on is distinct from old.paid_on or new.payment_mode is distinct from old.payment_mode) then
      raise exception 'payout batch: paid_amount, utr, paid_on and payment_mode are frozen once the batch is %', old.status
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end $$;
select set_config('app.actor_kind', 'system', true);
update platform.module_access set
  installed = array_append(installed, 'payouts'), included = array_append(included, 'payouts'),
  ready = array_append(ready, 'payouts'), revision = revision + 1
  where not 'payouts' = any (installed);
