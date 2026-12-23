-- COM-04 cut and pay (specs/18 "## COM-04" rule 2, doc 04 §2.2, §3.5 and §6, OQ-21, OQ-40). A cut-and-pay entry accrues in
-- full but is never batched: the partner kept the money out of the premium. What the ledger says the partner earns and what
-- the partner kept differ by a recoverable: the TDS the company deposits but never deducted, and on a cancellation what the
-- partner kept. It is taken off the next payouts by a payout entry of its own, or flagged as owed by the partner, as the setting
-- mis.cut_and_pay_config.offset_mode said when it was posted. The partners allowed cut and pay, and how much each may owe,
-- are a setting too, empty by default. Cut and pay itself stays switched off (OQ-40).

-- The entry that offsets a recoverable is posted by the ledger, not by a person: an adjustment without a creator is allowed
-- for it alone, and it bears no TDS.
alter table commission.entries drop constraint ck_entries_shape;
alter table commission.entries add constraint ck_entries_shape check (
  (entry_kind in ('accrual', 'no_rule') and policy_id is not null and reversed_entry_id is null and commission_amount >= 0)
  or (entry_kind = 'reversal' and reversed_entry_id is not null and commission_amount <= 0)
  or (entry_kind = 'adjustment' and entry_reason is not null and (created_by_user_id is not null
      or (entry_reason like 'cut_and_pay_recovery:%' and settlement_method = 'payout' and commission_amount = 0
          and cgst_amount = 0 and sgst_amount = 0 and igst_amount = 0 and tds_base_amount = 0 and tds_amount = 0))));
comment on constraint ck_entries_shape on commission.entries is 'Business rule: accrual and no_rule need a policy, no reversed entry and non-negative commission; a reversal needs a reversed entry and non-positive commission; an adjustment needs a reason and a creator, except the payout entry that offsets a cut-and-pay recoverable (reason cut_and_pay_recovery:<entry>), which is no commission and bears no tax: commission, GST and TDS are zero, only the payable moves.';

-- A recovery is no new commission (doc 04 §6): its amount is only what the payout pays less (or more), so it is not a taxable
-- value of the payout's tax invoice, a commission line of a statement or a commission total of a report. It sits in the payable
-- alone, the one exception to the payable identity. (confirm: doc 05 states the identity for every row)
alter table commission.entries drop constraint ck_entries_payable_amount;
alter table commission.entries add constraint ck_entries_payable_amount check (
  payable_amount = commission_amount + cgst_amount + sgst_amount + igst_amount - tds_amount
  or (entry_kind = 'adjustment' and created_by_user_id is null and entry_reason like 'cut_and_pay_recovery:%' and payable_amount <> 0));
comment on constraint ck_entries_payable_amount on commission.entries is 'Business rule: payable equals commission plus CGST, SGST and IGST minus TDS, except the payout entry that offsets a cut-and-pay recoverable (reason cut_and_pay_recovery:<entry>, no creator), which has no commission or tax and a payable of its own: what the payout pays less, or more.';
comment on column commission.entries.entry_reason is 'Free-text reason; required for adjustments (clawback, bounced payment). NULL otherwise. The prefixes payout_reversed: and cut_and_pay_recovery: are reserved for entries the system posts. Not granted to the read-only role.';

create table commission.recoverables (
  recoverable_id      uuid          not null default platform.uuid_v7(),
  partner_id          uuid          not null,
  source_entry_id     uuid          not null,
  recoverable_kind    text          not null,
  recovery_mode       text          not null,
  recoverable_amount  numeric(12,2) not null,
  offset_entry_id     uuid,
  created_at          timestamptz   not null default now(),
  constraint pk_recoverables primary key (recoverable_id),
  constraint fk_recoverables_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint fk_recoverables_source_entry_id foreign key (source_entry_id) references commission.entries (entry_id) on delete restrict,
  constraint fk_recoverables_offset_entry_id foreign key (offset_entry_id) references commission.entries (entry_id) on delete restrict,
  constraint uq_recoverables_source_entry_id unique (source_entry_id),
  constraint uq_recoverables_offset_entry_id unique (offset_entry_id),
  constraint ck_recoverables_recoverable_kind check (recoverable_kind in ('unpaid_tds', 'clawback', 'repriced')),
  constraint ck_recoverables_recovery_mode check (recovery_mode in ('offset', 'receivable')),
  constraint ck_recoverables_recoverable_amount check (case recoverable_kind when 'unpaid_tds' then recoverable_amount > 0 else recoverable_amount <> 0 end),
  constraint ck_recoverables_offset check ((recovery_mode = 'offset') = (offset_entry_id is not null))
);
create index ix_recoverables_partner_id on commission.recoverables (partner_id);

create function commission.recoverables_check() returns trigger language plpgsql as $$
declare source record; offset_entry record;
begin
  select partner_id, settlement_method, entry_kind into source from commission.entries where entry_id = new.source_entry_id;
  if not found or source.partner_id <> new.partner_id or source.settlement_method <> 'cut_and_pay' or source.entry_kind not in ('accrual', 'reversal') then
    raise exception 'a recoverable comes from a cut-and-pay accrual or reversal of the same partner' using errcode = 'check_violation';
  end if;
  if new.offset_entry_id is not null then
    select partner_id, entry_kind, settlement_method, entry_reason, payable_amount into offset_entry from commission.entries where entry_id = new.offset_entry_id;
    if not found or offset_entry.partner_id <> new.partner_id or offset_entry.entry_kind <> 'adjustment' or offset_entry.settlement_method <> 'payout'
       or offset_entry.entry_reason is distinct from 'cut_and_pay_recovery:' || new.source_entry_id or offset_entry.payable_amount <> -new.recoverable_amount then
      raise exception 'the offset of a recoverable is the payout adjustment of the same partner that pays its negative amount' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
create trigger trigger_recoverables_check before insert on commission.recoverables
  for each row execute function commission.recoverables_check();
create trigger trigger_recoverables_immutable before update or delete on commission.recoverables
  for each row execute function platform.forbid_mutation();
create trigger trigger_recoverables_no_truncate before truncate on commission.recoverables
  for each statement execute function platform.forbid_truncate();

alter table commission.recoverables enable row level security;
alter table commission.recoverables force row level security;
grant select, insert on commission.recoverables to calc_app;
grant select on commission.recoverables to calc_readonly;
create policy policy_recoverables_staff on commission.recoverables for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system')) with check ((select platform.actor_kind()) in ('staff', 'system'));
create policy policy_recoverables_own on commission.recoverables for select to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_recoverables_readonly on commission.recoverables for select to calc_readonly using (true);

comment on table commission.recoverables is 'What a cut-and-pay entry leaves the partner owing (positive) or owed (negative): kept less payable. Append-only. Its state is derived: a receivable stays one until finance records its settlement (commission.recoverable_settlements); an offset follows the payout of its offset entry (unbatched, in a payout, recovered).';
comment on column commission.recoverables.recoverable_id is 'Primary key, UUIDv7.';
comment on column commission.recoverables.partner_id is 'Partner who owes it, or is owed it.';
comment on column commission.recoverables.source_entry_id is 'The cut-and-pay accrual or reversal it comes from; one recoverable per entry at most.';
comment on column commission.recoverables.recoverable_kind is 'Allowed values: unpaid_tds (the TDS of the accrual the partner kept the commission and GST of), clawback (a reversal: minus its payable, what the ledger no longer owes), repriced (a later accrual of the same policy: minus the new payable, owed to the partner when the payable is positive).';
comment on column commission.recoverables.recovery_mode is 'How it is recovered, from mis.cut_and_pay_config.offset_mode when posted. Allowed values: offset (taken off the next payouts by offset_entry_id), receivable (owed by the partner outside the payouts).';
comment on column commission.recoverables.recoverable_amount is 'Amount in INR, numeric(12,2): positive when the partner owes it, negative when it is owed to the partner. Never zero.';
comment on column commission.recoverables.offset_entry_id is 'The payout adjustment that takes it off the next payout (payable = minus the amount). Set for offset, NULL for receivable.';
comment on column commission.recoverables.created_at is 'UTC instant it was posted; set by the database.';
comment on constraint ck_recoverables_recoverable_amount on commission.recoverables is 'Business rule: unpaid TDS is owed by the partner (positive). A clawback or a repriced accrual may go either way and is never zero: an entry whose catch-up TDS exceeds its commission and GST has a negative payable, so its reversal is owed to the partner and a re-priced one is owed by the partner.';
comment on constraint ck_recoverables_offset on commission.recoverables is 'Business rule: an offset has its payout entry, a receivable has none.';
comment on function commission.recoverables_check() is 'Trigger function: a recoverable comes from a cut-and-pay accrual or reversal of the same partner, and its offset entry is the payout adjustment of that partner, reason cut_and_pay_recovery:<source entry>, paying minus its amount.';
comment on policy policy_recoverables_staff on commission.recoverables is 'Staff and the system read and post every recoverable.';
comment on policy policy_recoverables_own on commission.recoverables is 'A partner reads its own recoverables.';
comment on policy policy_recoverables_readonly on commission.recoverables is 'The read-only role reads every recoverable; it holds no free text.';

-- A receivable is settled outside the payouts (the partner pays finance, or finance pays the partner). Finance records it once;
-- from then on it no longer counts as owed, against the partner's cut-and-pay limit either. (confirm: the specs name the
-- receivable, not how it is settled)
create table commission.recoverable_settlements (
  recoverable_settlement_id  uuid        not null default platform.uuid_v7(),
  recoverable_id             uuid        not null,
  partner_id                 uuid        not null,
  settled_on                 date        not null,
  settlement_reference       text        not null,
  settled_by_user_id         uuid        not null,
  created_at                 timestamptz not null default now(),
  constraint pk_recoverable_settlements primary key (recoverable_settlement_id),
  constraint fk_recoverable_settlements_recoverable_id foreign key (recoverable_id) references commission.recoverables (recoverable_id) on delete restrict,
  constraint fk_recoverable_settlements_partner_id foreign key (partner_id) references partners.partners (partner_id) on delete restrict,
  constraint fk_recoverable_settlements_settled_by_user_id foreign key (settled_by_user_id) references iam.users (user_id) on delete restrict,
  constraint uq_recoverable_settlements_recoverable_id unique (recoverable_id),
  constraint ck_recoverable_settlements_settlement_reference check (length(btrim(settlement_reference)) between 1 and 100)
);
create index ix_recoverable_settlements_partner_id on commission.recoverable_settlements (partner_id);

create function commission.recoverable_settlements_check() returns trigger language plpgsql as $$
declare owed record;
begin
  select partner_id, recovery_mode into owed from commission.recoverables where recoverable_id = new.recoverable_id;
  if not found or owed.partner_id <> new.partner_id or owed.recovery_mode <> 'receivable' then
    raise exception 'only a receivable of the same partner is settled outside the payouts'
      using errcode = 'check_violation', constraint = 'ck_recoverable_settlements_receivable';
  end if;
  return new;
end $$;
create trigger trigger_recoverable_settlements_check before insert on commission.recoverable_settlements
  for each row execute function commission.recoverable_settlements_check();
create trigger trigger_recoverable_settlements_immutable before update or delete on commission.recoverable_settlements
  for each row execute function platform.forbid_mutation();
create trigger trigger_recoverable_settlements_no_truncate before truncate on commission.recoverable_settlements
  for each statement execute function platform.forbid_truncate();

alter table commission.recoverable_settlements enable row level security;
alter table commission.recoverable_settlements force row level security;
grant select, insert on commission.recoverable_settlements to calc_app;
grant select (recoverable_settlement_id, recoverable_id, partner_id, settled_on, settled_by_user_id, created_at) on commission.recoverable_settlements to calc_readonly;
create policy policy_recoverable_settlements_staff on commission.recoverable_settlements for all to calc_app, calc_migrator
  using ((select platform.actor_kind()) in ('staff', 'system')) with check ((select platform.actor_kind()) in ('staff', 'system'));
create policy policy_recoverable_settlements_own on commission.recoverable_settlements for select to calc_app, calc_migrator
  using ((select platform.actor_kind()) = 'partner' and partner_id = (select platform.actor_partner_id()));
create policy policy_recoverable_settlements_readonly on commission.recoverable_settlements for select to calc_readonly using (true);

comment on table commission.recoverable_settlements is 'A cut-and-pay receivable settled outside the payouts, recorded by finance; one per receivable at most. Append-only.';
comment on column commission.recoverable_settlements.recoverable_settlement_id is 'Primary key, UUIDv7.';
comment on column commission.recoverable_settlements.recoverable_id is 'The receivable settled (recovery_mode receivable).';
comment on column commission.recoverable_settlements.partner_id is 'Partner of the receivable; kept here for row-level security.';
comment on column commission.recoverable_settlements.settled_on is 'IST date the money moved.';
comment on column commission.recoverable_settlements.settlement_reference is 'Reference of the payment made in another system (bank reference, receipt number), 1 to 100 characters. Not granted to the read-only role.';
comment on column commission.recoverable_settlements.settled_by_user_id is 'Finance user who recorded it.';
comment on column commission.recoverable_settlements.created_at is 'UTC instant it was recorded; set by the database.';
comment on constraint ck_recoverable_settlements_settlement_reference on commission.recoverable_settlements is 'Business rule: the reference is 1 to 100 characters, not blank.';
comment on function commission.recoverable_settlements_check() is 'Trigger function: only a receivable is settled outside the payouts, and the settlement carries its partner.';
comment on policy policy_recoverable_settlements_staff on commission.recoverable_settlements is 'Staff and the system read and record every settlement.';
comment on policy policy_recoverable_settlements_own on commission.recoverable_settlements is 'A partner reads the settlements of its own receivables.';
comment on policy policy_recoverable_settlements_readonly on commission.recoverable_settlements is 'The read-only role reads every settlement, without its reference.';

insert into platform.setting_definitions (setting_key, expected_json_type, description) values
  ('mis.cut_and_pay_partners', 'object', 'Partners allowed cut and pay, by partner id, each with cap_amount: the most the partner may owe from cut and pay before a new cut-and-pay booking is refused. Empty by default: nobody.');

select platform.comment_unlabelled_objects();
