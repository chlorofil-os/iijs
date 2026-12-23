-- QUO-02: keep the exact disclosure breakdown instead of recomputing from current rules.
alter table quotes.quotes add column disclosure_sections jsonb,
  add constraint ck_quotes_disclosure_sections check (
    disclosure_sections is null or jsonb_typeof(disclosure_sections) = 'array'
  );
comment on column quotes.quotes.disclosure_sections is 'Ordered sections at pricing time. Null for records predating disclosure snapshots.';
comment on constraint ck_quotes_disclosure_sections on quotes.quotes is 'A saved disclosure breakdown is an ordered JSON array.';
