-- 0020_platform_notify_settings.sql
-- Registers the settings key of AP-13 notify that 0009 and 0013 left out, so the typed registry of
-- AP-11 (apps/api/src/platform/settings/keys.ts) can write it:
--  * notifications.email_otp_enabled: email OTP is the optional fallback of OQ-38 (specs/16 AP-13
--    behaviour 4), off unless enabled; for primary sign-in only.
-- Data rows only: no schema object is created, so no COMMENT is added.
-- (confirm: key name)

insert into platform.setting_definitions (setting_key, expected_json_type, description) values
  ('notifications.email_otp_enabled', 'boolean', 'Email OTP as the optional primary sign-in fallback (OQ-38); false (off) by default.');
