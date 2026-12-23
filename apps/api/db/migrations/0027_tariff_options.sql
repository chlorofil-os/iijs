-- Header fields are immutable from creation under both 0004 lifecycle guards.
-- Historical cards keep the original line rounding and do not permit transfer.
alter table tariff.cards
  add column is_ncb_transfer_enabled boolean not null default false,
  add column rounding_policy text,
  add constraint ck_cards_rounding_policy check (rounding_policy in
    ('LINE_HALF_UP', 'END_HALF_UP', 'WHOLE_RUPEE_HALF_UP'));
comment on column tariff.cards.is_ncb_transfer_enabled is
  'Allow explicit no-claim bonus transfers for eligible new vehicles on this rate card.';
comment on column tariff.cards.rounding_policy is
  'Default rounding for this rate card when no explicit or insurer policy applies. NULL uses line rounding.';
comment on constraint ck_cards_rounding_policy on tariff.cards is
  'Only rounding policies understood by the calculator may be published.';

alter table tariff.insurer_override_cards
  add column rounding_policy text,
  add constraint ck_insurer_override_cards_rounding_policy check (rounding_policy in
    ('LINE_HALF_UP', 'END_HALF_UP', 'WHOLE_RUPEE_HALF_UP'));
comment on column tariff.insurer_override_cards.rounding_policy is
  'Insurer rounding while this override applies. NULL inherits the rate card default.';
comment on constraint ck_insurer_override_cards_rounding_policy on tariff.insurer_override_cards is
  'Only rounding policies understood by the calculator may be published.'
