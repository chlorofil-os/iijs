# Runbook: spike in security events

Alerts: `CalcLoginFailureSpike` (`login_failure`), `CalcRefreshReuseSpike` (`refresh_reuse_detected`), `CalcPasskeyCloneSuspected` (`passkey_clone_suspected`). The events are audit actions in `platform.audit_log` (AP-07).

## Check

As staff with audit access (the audit search of the Operations area, or a `super_admin` session):

1. `login_failure`: the spread over users, IP addresses and `metadata.method` / `metadata.reason`. Many users from few addresses is credential stuffing; one user from many addresses is a targeted guess. The auth rate limits (`iam.throttles`) should already be refusing.
2. `refresh_reuse_detected`: a spent refresh token was presented. The family and the session are revoked already (IAM sessions). Several for one user means a stolen token; many across users points at a client defect.
3. `passkey_clone_suspected`: the signature counter of a passkey went backwards. Treat that passkey as compromised.

## Act

- Stuffing from a few addresses: block them at the edge (doc 20 §7). Do not raise the app's limits.
- Stolen token or cloned passkey: revoke the user's sessions and the passkey, contact the user through a known channel, record it.
- If personal data may have been reached, start the breach runbook with its statutory clocks (doc 08 §4: CERT-In within 6 hours).

## Close

The rate is back to normal, each affected account is handled, and the incident is recorded.
