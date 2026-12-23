-- 0013_platform_settings_keys.sql
-- Registers two settings keys that specs/16 AP-11 behaviour 1 names and 0009 left out, so the typed
-- registry of AP-11 (apps/api/src/platform/settings/keys.ts) can write them:
--  * supplier.legal_name: the company's legal name, part of "company legal details" (specs/16 AP-11,
--    specs/04 section 5: the invoice carries a legal-name snapshot).
--  * features.flags: the feature flags of specs/02 "Feature flags" (IDV helper, quote to policy conversion,
--    renewal reminders, AI features) as one JSON object of booleans. The QR verification toggle keeps its
--    own key (quotes.qr_verification_enabled, 0009).
-- Data rows only: no schema object is created, so no COMMENT is added.
-- (confirm: key names and the single flags object)

insert into platform.setting_definitions (setting_key, expected_json_type, description) values
  ('supplier.legal_name', 'string', 'Legal name of the company, the recipient of record on commission invoices and statements.'),
  ('features.flags', 'object', 'Feature flags as a JSON object of booleans: idv_helper, quote_conversion, renewal_reminders, ai_features (all off by default).');
