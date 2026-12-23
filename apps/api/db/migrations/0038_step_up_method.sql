-- IAM-09: a step-up counts only for the actions that accept the method it was made with.
alter table iam.sessions add column step_up_method text,
  add constraint ck_sessions_step_up_method check (step_up_method is null or (step_up_at is not null and step_up_method = any (array['passkey', 'totp', 'recovery', 'otp_sms', 'otp_whatsapp'])));
comment on column iam.sessions.step_up_method is 'How the last step-up was made. Allowed values: passkey, totp, recovery (a recovery code), otp_sms, otp_whatsapp. NULL when there was none; a step-up without a method opens nothing. Updatable.';
comment on constraint ck_sessions_step_up_method on iam.sessions is 'The method is one of the known ones and goes with a step-up instant.';
drop trigger trigger_sessions_restrict on iam.sessions;
create trigger trigger_sessions_restrict before update on iam.sessions
  for each row execute function platform.restrict_update('last_seen_at', 'idle_expires_at', 'token_hash', 'step_up_at', 'step_up_method', 'revoked_at', 'revoked_reason');
comment on trigger trigger_sessions_restrict on iam.sessions is 'Only the activity, token hash, step-up and revocation columns of a session may change.';
grant update (step_up_method) on iam.sessions to calc_app;
