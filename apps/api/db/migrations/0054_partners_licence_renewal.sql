-- 0054_partners_licence_renewal.sql
-- A renewed licence waiting for its check, PRT-02 (specs/18 "## PRT-02" behaviours 7 and 9; doc 11 OQ-83).
--
-- Defaults taken (doc 11 OQ-83, to confirm):
--  * Recording a new licence number or expiry date withdraws the verification of the licence document that proved
--    the old one, as for every other proven field. When that licence gave the authority to solicit and the new
--    details still name a licence, the authority holds on: until the expiry date of the old licence, kept here, or
--    until a licence document is verified for the new details, whichever comes first.
--  * An old licence without a recorded expiry date holds nothing: its authority ends with the change.

alter table partners.kyc add column held_licence_expires_on date;
comment on column partners.kyc.held_licence_expires_on is 'Calendar date (ISO) the verified licence that a recorded renewal replaced expires; its authority to solicit holds until this date while the renewal waits for its check. NULL when no renewal waits.';

grant update (held_licence_expires_on) on partners.kyc to calc_app;
