# 08 — Security, Privacy & Non-Functional Requirements

Security, privacy and non-functional requirements for the ChloroFilOS PWA and Node/PostgreSQL backend (doc 13). No secret values are reproduced here.

## 1. Threats and required controls

Authentication is passwordless only (doc 05 §2).

| # | Threat | Severity | Required control |
| --- | --- | --- | --- |
| S1 | Auth bypass: login by identifier alone | Critical | A verified factor (OTP, magic link, passkey or OAuth/OIDC, any role, `OQ-39`) is required for every login; no auto-login by identifier; OAuth never creates an account |
| S2 | Weak or leaked OTP (fixed/short code, returned in response, no expiry, IP-only throttle) | Critical | 6-digit CSPRNG OTP, hashed, 5 min TTL, ≤5 attempts, per-target & per-IP limits (counted in `iam.challenges`, `iam.throttles`; a resend does not reset the failure count), never returned; provider via interface; same response for unknown/known numbers |
| S3 | Long-lived plaintext token, sent as body/query param (leaks into logs); stolen refresh token | High | Opaque tokens hashed at rest (`*_hash`), 15-min access + rotating refresh with reuse detection (a spent token revokes the family and the session), `Authorization: Bearer` header or httpOnly `__Host-` cookie + CSRF only, idle and absolute session expiry, revocation, device list (`iam.sessions`) |
| S4 | Passwords stored, e-mailed or guessable | Critical | No password exists: no column, hash, reset or e-mail of secrets. Invites are single-use 7-day links followed by OTP and first-factor enrolment; admins cannot set or see any credential; invites audited |
| S5 | Account-recovery takeover: lost-factor flow abused to seize an account | Critical | No reset flow exists. Recovery = recovery code, another passkey, or an admin-issued invite that forces re-enrolment (audited); for staff and finance, OTP or magic link alone never restores access; factor changes need step-up and notify the user |
| S6 | Partner IDOR: trusting a client-posted partner id | High | Partner actions forced to own `partner_id` from the session (query-level scoping); authorisation tests per endpoint |
| S7 | Inactive accounts can log in; no login throttle; GET logout; debug mode in production | High | `users.status = 'active'` enforced at login and joined on every request; disabling revokes sessions, refresh tokens and passkeys; throttling; POST logout; debug off; env checks at boot |
| S8 | Unsafe file handling: client-only type checks, predictable names, arbitrary-path download | High | MIME sniff + allow-list + size caps + AV scan; random keys; authorised download endpoint by id; signed URLs |
| S9 | Generated reports/PDFs publicly reachable by guessable URL, never deleted | High | Private storage; expiring signed URLs; retention job |
| S10 | Mass assignment; internal exceptions echoed to the client | Medium | Explicit request schemas (allow-listed fields); problem+json without internals |
| S11 | PII/secrets at rest in clear (PAN, Aadhaar, bank a/c, mobile, address); secrets in source or committed env files | Critical | Disk or volume encryption of the database host, backups and the bucket (PostgreSQL has no built-in transparent encryption), plus field-level **envelope encryption** of PAN and bank account (`AES-256-GCM` data keys wrapped by a secret-manager/KMS key, or by a public key whose private key stays in an external KMS/HSM so no decrypting key is stored on the app or database server; doc 05 §0, `OQ-46`); the full Aadhaar number is never stored (`OQ-42`); secrets in vault; repo secret scanning; rotate any credential ever committed |
| S12 | HTTP 200 for failures; inconsistent response shape | Low | RFC 9457 problem+json + proper status codes |
| S13 | SMS sent over unauthenticated/unencoded channel | Medium | HTTPS provider SDK, signed requests |
| S14 | Missing re-authentication on sensitive money screens | Medium | Step-up (passkey, TOTP or OTP; second factor required) within a 5 min window from `iam.method_policies` for payout approve/pay, rule approval, rate-card publish and user administration; checked server-side against `iam.sessions.step_up_at` |
| S15 | Wildcard CORS; CSRF-exempt state-changing GET | Low | Explicit origins; CSRF on cookie routes |
| S16 | Client-supplied premiums stored as audit without verification | Medium | Server recalculates; client numbers ignored |
| S17 | Unsupported runtimes/dependencies, tables without FKs | High | Supported LTS runtimes (stack fixed by doc 13: TypeScript, Node, PostgreSQL), FK constraints, dependency scanning |
| S18 | Magic link consumed by a mail scanner, forwarded or phished to another device | High | Token in the URL fragment; a GET never consumes; `POST /auth/magic-link/confirm` with the same-browser `__Host-` nonce cookie bound to the request; no cross-device approval; 10 min single use; in-app browsers fail with an explicit message and an OTP fallback (SMS/WhatsApp or optional email OTP, `OQ-38`) |
| S19 | OAuth account takeover or pre-hijacking (unverified or recycled e-mail, mix-up, CSRF) | High | Identity keyed `(provider, issuer, subject)`; link only from a session or a verified-e-mail match to an existing user; OAuth never creates accounts; PKCE S256, `state`, `nonce`; provider tokens not stored; optional company domain/tenant allow-list for staff providers (`platform.settings`); link and unlink audited and notified |
| S20 | RLS covert channel: a unique or FK violation reveals rows the caller cannot see | Medium | Business keys scoped by owner (e.g. `UNIQUE(partner_id, insurer_id, insurer_policy_number)`); composite owner FKs; cross-owner duplicate checks only through a SECURITY DEFINER function returning a boolean (fixed `search_path`, EXECUTE for `calc_app` only); remaining global uniques are staff-written or random (doc 05 §11.4); CI tests per actor kind |

## 2. Threat model summary (STRIDE-lite)

| Asset | Threats | Mitigations |
| --- | --- | --- |
| Identities & sessions | Enumeration, brute-force OTP, magic-link interception, OAuth takeover, token theft, passkey clone | uniform responses, rate limits, hashed tokens, short TTL, idle + absolute expiry, refresh rotation with reuse detection, same-browser magic link, `iss`+`sub` identity keys, sign-count check, device list, anomaly alerts (`passkey_clone_suspected`, `refresh_reuse_detected`) |
| Partner KYC/bank data | Exfiltration, tampering | encryption, least privilege, access audit, masked UI, export logging |
| Commission/payout ledger | Fraud, double pay, repudiation | maker-checker (CHECK), append-only `commission.entries` (reversal/adjustment, never update), unique `commission.items.entry_id`, UTR unique per partner, step-up on approve/pay, `audit_log`, reconciliation |
| Rate cards | Unauthorised/incorrect change → wrong premiums | role `tariff_admin`, approval, immutability once active, diff, checksum, audit |
| Quotes/PDF | Leakage, forgery | private storage, signed URLs, rate-card id + hash on PDF, QR verify (candidate) |
| Admin console | Account takeover | any passwordless primary method, with `is_multi_factor_required` for staff roles (passkey with user verification, or TOTP), 12 h absolute / 30 min idle sessions *(confirm)*, IP allow-list option |

## 3. Authorisation model

RBAC: roles live in `user_roles` (customer, agent, partner, operations, finance, tariff_admin, super_admin); the permission matrix is versioned code (doc 04 §8), not a table. Rules: deny by default; per-resource authorisation policies; automated "authorisation matrix" test enumerating every route × role; super-admin actions audited; no shared accounts.

**Data scoping in the database (doc 05 §11).** PostgreSQL row-level security with `FORCE` on every scoped table. Each request transaction sets fail-closed transaction-local settings (`app.actor_kind`, `app.user_id`, `app.partner_id`), derived server-side from the session and never from input; unset means no access. Actor kinds: `staff`, `system`, `partner`, `agent`, and `authentication` (pre-authentication, limited to the auth tables). Roles: `calc_migrator` (DDL only, never used by the server), `calc_app` (DML, no DDL, no `BYPASSRLS`; UPDATE/DELETE revoked on immutable tables), `calc_readonly` (SELECT only; not subject to the session settings, it reads fixed-predicate policies on PII-free tables with no secret or PII columns, doc 05 §11.2), and the NOLOGIN `calc_definer` owning the SECURITY DEFINER functions. RBAC between operations, finance and tariff admin stays in the app plus DB CHECKs (maker ≠ checker, draft-only edits); RLS covers data scoping only. Secret columns are named `*_hash` or `*_encrypted` and a CI test asserts naming and grants.

## 4. Privacy (India DPDP Act 2023 readiness)

- Data classes: identifiers (mobile, email), KYC (PAN, Aadhaar, bank), customer PII (name, mobile, address, vehicle no), financial (commission, payouts).
- Lawful basis/consent capture at registration; purpose limitation; notice; consent log (`consents`, tied to `notice_version`). Status found in public sources on 2026-12-10, all *(confirm with counsel)*: the DPDP Rules 2025 were notified on 13–14 November 2025 with phased commencement; the substantive duties of a data fiduciary apply 18 months after notification (about May 2027). The design targets those duties now.
- Data principal rights: access/export, correction, deletion/anonymisation in place (`DELETE /me`; the row is kept, identifiers replaced, auth material deleted; for partners subject to statutory retention); a grievance is answered within the period the published notice states, at most 90 days under the Rules *(confirm with counsel)*.
- Retention (proposal, confirm with counsel): auth challenges purged 24 h after expiry; sessions and refresh tokens 90 d after absolute expiry or revocation (default, tunable); `quotes.subjects` (insured name, vehicle no.) deleted after 2 y; quotes 7 y; policy, finance and audit records 10 y (doc 05 §11.1). Security logs are kept at least one year and held in India. `audit_log` records field names, not values, for PII fields so it stays outside anonymisation.
- Aadhaar: optional and voluntary; the full number is never stored (UIDAI allows it only in an Aadhaar Data Vault); only the last four digits and a masked document copy are kept (`OQ-42`). PAN is encrypted (`pan_encrypted`) with a keyed hash (`pan_hash`) for duplicate detection; PII is confined to `users`, `partners.kyc`, `policyholders`, `quotes.subjects`.
- Breach runbook with the statutory clocks *(confirm with counsel)*: CERT-In within 6 hours of noticing a reportable incident (Directions of 28 April 2022); the Data Protection Board with a detailed report within 72 hours and affected data principals without delay (DPDP Rules 2025). Published contact person for data questions (a Data Protection Officer is required only of a Significant Data Fiduciary); vendor DPAs (SMS/email/cloud/LLM).
- Sector rules to confirm with counsel before launch: the IRDAI Information and Cyber Security Guidelines (2023, revised 2026) as they apply to this intermediary; the IRDAI Maintenance of Information Regulations 2025 (records held in data centres in India, which governs hosting and whether policy documents may be sent to an LLM API that runs outside India, `OQ-47`).
- Staging uses **synthetic or masked** data only; no real PII outside production.

## 5. Non-functional requirements

| Area | Requirement |
| --- | --- |
| Performance | `POST /quotes/calculate` p95 < 150 ms (API), PDF ready < 5 s p95, list endpoints p95 < 400 ms at 100k policies / 1M quotes; DB queries per request ≤ 15 |
| Scalability | stateless app nodes; queue workers scale independently; read replica for reports |
| Availability | 99.5%; health checks; graceful degradation (PDF queue backlog doesn't block calculate) |
| DR | RPO ≤ 15 min (PostgreSQL WAL PITR), RTO ≤ 4 h; restore tested quarterly |
| Reliability | idempotent POSTs; retries with backoff for SMS/email; dead-letter queue |
| Observability | request id correlation, structured JSON logs (PII-masked), metrics (calc latency, OTP send/fail, payout state counts), alerts on error-rate/latency/queue depth, audit trail |
| Maintainability | engine ≥ 80% line coverage (Vitest) + mutation tests on the pipeline; Playwright e2e; strict static analysis and formatting in CI; strict TypeScript, module boundaries enforced by lint rules; ADRs |
| Compatibility | Chrome/Edge/Safari/Firefox last 2 versions; installable where the browser supports installation (Chromium browsers, Safari on iOS/macOS; desktop Firefox runs it as a site); Web Push on iOS only when installed to the Home Screen; 360 px min width |
| Accessibility | WCAG 2.2 AA |
| i18n / l10n | Full i18n & l10n architecture (UTF-8, locale-aware `Intl` INR/date formatting, externalised string catalogue, Unicode PDF font support); English first, additional languages (`hi`, `or`, …) pluggable via translation bundles (`OQ-31`) |
| Time | storage UTC; business dates DATE; display IST; FY = Apr–Mar helper |
| Compliance | IRDAI-compliant disclaimers (illustration only); GST invoice rules; TDS statutory handling (OQ-18) |
| Cost | initial footprint: 1–2 app nodes, 1 PostgreSQL, 1 bucket (no Redis: jobs and rate limits are in PostgreSQL, C-11) |

## 6. Secure SDLC

Branch protection + PR review; secret scanning (gitleaks) and dependency audit (npm) in CI; database catalog tests in CI (RLS per actor kind, FK has index, immutable tables not updatable, secret-column naming and grants, SECURITY DEFINER hygiene); SAST; container scan; DAST on staging; pen-test before go-live; security headers (CSP, HSTS, X-Content-Type-Options); logging of auth events; runbooks for credential rotation, incident response.

## 7. Credential hygiene

Credentials (database, mail, object storage, encryption and pepper keys, SMS/WhatsApp gateway, OAuth clients, AI provider) live in a secrets vault and are never committed to the repo; secret scanning is enforced in CI.
