# 07 — UI & Mobile Specification

UI requirements for the ChloroFilOS React PWA (doc 13): schema-driven calculator, quote PDF, partner/admin screens.

## 1. Principles

1. **Schema-driven calculator form**: one component renders any vehicle class from `GET /vehicle-classes/{slug}/schema`; field visibility, options, limits and defaults come from the server (doc 03 §3). One component for all classes; no per-class screens or parallel validation lists.
2. **Single calculation path**: the preview uses the same pure calc-core as the server and renders `lines[]`; the server result on Get Quotation is authoritative and any difference is surfaced (doc 13 §4). Auto-recalculate (debounced 400 ms) on any input change.
3. **Progressive disclosure** (zone → type → age → band → IDV → NCB → additional options); all validations inline and numeric inputs sanitised.
4. One responsive PWA for phone, tablet and desktop; the admin console targets desktop widths.
5. Accessibility & i18n/l10n: WCAG 2.2 AA, 48 px touch targets, full i18n/l10n compatibility (externalised string catalogue, locale-aware `Intl` ₹/`en-IN` and date formatting, active locales configurable in `platform.settings`; English first, `hi`/`or`/other translation packs pluggable without code changes, `OQ-31`).

## 2. Information architecture

```text
Public:    Optional Landing/Marketing route (admin-configurable in `platform.settings` — off by default, or custom landing/external URL, `OQ-32`)  •  Sign-in (OTP, magic link, passkey, OAuth)  •  Terms/Privacy/Support/IRDAI disclosures
Customer / Agent:
  Home (vehicle class grid) → Calculator (form + live summary) → Quote saved → PDF / Share
  Compare (select 2–4 insurers) → side-by-side
  My Quotes (list, search, filter, open, delete)
  Profile, Security (passkeys, sessions), Contact us, T&C, Logout
Partner portal (responsive):
  Dashboard • My Business (policies) • Add Business (if enabled) • Statements (commission/TDS/GST/payouts)
  Profile & KYC status • Documents • Security (passkeys, linked accounts, sessions) • Resources (knowledge base)
Admin console:
  Dashboard • Partners (list/add/edit/KYC/commission rules) • Policies (MIS list/add/import/export)
  Payouts (batches) • Reports • Tariff (rate cards) • Catalog (insurers, classes) • Users & roles • Auth policies • Settings • Audit log
```

## 3. Calculator screen

Layout (phone width): sticky header (class title, insurer chip), scrollable form sections, **sticky bottom bar** showing `Final Premium ₹ x` + "Get Quotation" button; tap bar to expand the breakdown sheet. Desktop width: two columns (form left, live breakdown right).

Sections (rendered only when enabled by capability):

1. **Insurer & Policy**: insurer dropdown (25; applies insurer's published OD/add-on overrides when available, else base tariff), policy variant (the variants the class capability offers: Comprehensive, Liability Only, Stand-alone Own Damage).
2. **Vehicle**: zone (A/B/C per class), fuel (EV / Non-EV; GCV-3W also `E-CART` vs other), sub-class (private/public/school/seating tier), age (New, 1–10, >10; commercial slabs shown as ranges), cc or kW band, GVW (GCV-4W), Misc-D type.
3. **Value**: IDV or Sum Insured; NCB (for `New`, show only after selecting an enabled NCB transfer).
4. **Adjustments**: Loading (0/10/15/20/25) *or* Commercial Discount (0–100%); voluntary deductible (2W).
5. **Covers & add-ons**: add-on group (Zero-Dep, Engine Protect, Consumables, RTI, Towing/RSA, NCB-Protect, EV Battery Protect — manual ₹ or optional `% of IDV` / `% of Base OD` helper per insurer with user override), accessories, CNG/LPG kit (inbuilt/external + value), CPA, pillion PA, paid driver, passengers (count and PA amount where applicable), LL to employees (n), geo extension, IMT-23, Misc-D IMTs.
6. **Result**: grouped breakdown driven by the active guideline's `disclosure_sections[]` — *A. Own Damage / B. Liability*, or for two-wheeler and private car from 2026-12-15 the IRDAI four-layer *Section I (TP) / Section II (Occupant LL) / Section III (PA) / Section IV (OD)* with mandatory/optional indicators and the choices of the option form — *Total (Net)*, *GST*, *Total incl. GST*; numbers right-aligned with Indian grouping; badge showing `pricing_source` (`insurer_override` vs. `base_tariff`).
7. **Actions**: Get Quotation (modal: insured name, vehicle no.; creates quote), Download PDF, Share (WhatsApp, email), Compare, Print.

Validation (client mirrors server): numbers only, decimals ≤2, IDV > 0, NCB list, discount 0–100, employees 0..max; server errors shown inline under field using `errors[field]`.

Disclaimer copy (required): "Premium shown is for illustration purpose only, not giving any guarantee of insurance cover. Final premium may change because of change in NCB, IDV or any other cover." Use correct spelling in all UI strings.

### Field catalogue (names = API fields)

`zone`, `fuel`, `vehicle_age`, `cc_band|kw_band`, `subclass`, `gvw_kg`, `miscd_type`, `insured_value`, `ncb_pct`, `adjustment{type,pct}`, `voluntary_deductible`, `addons{zero_dep,engine_protector,consumable,rti,towing_rsa,ncb_protect,ev_battery_protect}` (each `{amount}` or `{pct_of_idv}` / `{pct_of_od}`), `accessories_value`, `cng_lpg_kit{type,kit_value}`, `cpa_amount`, `pillion_pa`, `paid_driver`, `passenger_cover{…}`, `ll_employees`, `geo_extension`, `imt23`, `miscd_imt{imt34,imt44,imt46,imt47}`. Option lists (served from the rate card, shown here for orientation): NCB `0,20,25,35,45,50`; Loading `0,10,15,20,25`; voluntary deductible `0,500,750,1000,1500,3000`; car passenger PA `₹1,00,000 | ₹2,00,000`; 2W cc `up to 75 | 76-150 | 151-350 | above 350`; 2W kW `up to 3 | above 3 to 7 | above 7 to 16 | above 16`; car cc `up to 1000 | 1001-1500 | above 1500`; car kW `up to 30 | above 30 to 65 | above 65`; GCV-4W weight bands (TP index); PCV-3W seating `≤6 | 6-17 | >17`; bus `Public | School`.

## 4. Quote PDF

Single A4 portrait page, generated server-side from stored snapshot (so it can be re-rendered identically):

- Header: insurer logo + name; "Quotation for {Comprehensive Package | Liability Only | Stand-alone Own Damage}"; date; vehicle class + zone.
- Insured block: Name of insured, registration no. (upper-case), vehicle type/class, GVW or seating, passengers, IDV / sum insured.
- Breakdown sections rendered from the snapshot's active guideline disclosure layout (**A. OWN DAMAGE / B. LIABILITY**, or for two-wheeler and private car from 2026-12-15 the IRDAI four-layer **Sections I–IV** with mandatory vs. optional section disclosure).
- Totals: Net premium (A+B incl. loading), GST (per group), **Total premium incl. GST**.
- Footer: disclaimer, "Quote generated from {brand}", contact line (agent phone), quote id + rate-card id + validity date (`quote_validity_days`, default 15, configurable in `platform.settings`, `OQ-33`).
- Technical: embed a subset font containing `₹` (target < 80 KB per page); optional signed non-PII QR verification (`GET /quotes/verify?t=...`, admin-toggleable in `platform.settings`, `OQ-33`).

Delivery: private storage, signed URL (10 min); WhatsApp share sends a short-lived link or the file via share sheet — **not** a public guessable URL.

## 5. PWA client (React, installable, offline shell)

The client is the ChloroFilOS React PWA only (doc 13); there is no native app. Calculator = full view of the `quote` card; domain wording via `strings`.

| Aspect | Requirement |
| --- | --- |
| Calculation | Preview runs client-side through the same pure calc-core as the server, using the tariff bundle (rate card, guideline, insurer overrides) from `GET /tariff/bundle` (cached in IndexedDB, ETag). Authoritative result on Get Quotation (`POST /quotes`, server re-runs and persists) |
| Auth | Passwordless only (doc 05 §2, doc 06 §2): OTP, magic link, passkeys, OAuth/OIDC for any role (`OQ-39`); httpOnly `__Host-` session cookie + CSRF (doc 06 §1); idle and absolute session expiry; logout revokes the session; step-up modal for money actions |
| State | typed models generated from the OpenAPI contract; schema from `GET /vehicle-classes/{slug}/schema` |
| Bootstrap | loading state only while fetching `/app-config` (min client version check, forced reload) |
| PDF | download the signed server PDF; share via Web Share API where available, else link/copy |
| Install | web app manifest + service worker; installable on Android, iOS (Add to Home Screen) and desktop Chromium browsers; a store wrapper only if required (doc 13 C-4) |
| Screens | Sign-in, Home (class grid from API), Calculator, Quote result, My Quotes, Compare, Profile, Security, Contact, Terms, Settings |
| Offline | cache schemas, insurers and the tariff bundle (ETag); server-verified quote save requires network; queue "save quote" (candidate) |
| Back/exit | confirm before leaving an unsaved calculation |

### 5.1 Sign-in and security screens

| Screen | Behaviour |
| --- | --- |
| Sign-in | **Any user can sign in with any passwordless method** (`OTP SMS/WhatsApp`, `Magic Link`, `Passkey`, `OAuth/OIDC`); role-tailored defaults (e.g. OTP-first for customers/agents, Passkey/OAuth for staff) are shown as **recommendations only, never restrictions** (`OQ-39`). Identical, non-enumerating messages for unknown and known targets ("If an account exists, a code was sent"); resend countdown; attempts left never reveal the target |
| Magic-link landing (`/auth/magic#t=…`) | Shows a **Continue** button; opening the page never signs in. If the same-browser cookie is missing (e.g. in-app mail browser) it says "Open this link in the browser where you asked for it, or sign in with an OTP" and offers the OTP fallback (SMS/WhatsApp OTP or optional email OTP; no cross-device approval, `OQ-38`) |
| Invite acceptance | Link → OTP to the mobile recorded by the admin → "Set up a passkey" (TOTP as fallback for staff). No password field exists anywhere |
| Security (Profile) | Passkeys (list, add, rename, revoke), authenticator app (TOTP enrol with QR, shown once), recovery codes (regenerate, shown once, print/copy warning), linked sign-in accounts (link/unlink, any role), active sessions (device label, last seen, idle and absolute expiry, "Sign out" per session and "Sign out everywhere"). Removing the last usable factor is blocked with an explanation |
| Step-up modal | Opened when an API call answers `403 step_up_required` (payout approve/pay, commission-rule approval, rate-card publish, user admin, factor changes): asks for a passkey or TOTP (or OTP where policy allows), then retries the action; valid for the policy window (5 min) |
| Second factor | Roles with `is_multi_factor_required` see this screen after the primary method: passkey with user verification, authenticator code, or a recovery code |

Branding, icons (`192×192`, `512×512`, `512×512` maskable, `180×180` Apple touch), colors, support/GRO contacts, IRDAI licence disclosures, and T&C/DPDP privacy copy/URLs load at runtime from `platform.settings` via `/app-config` and dynamic `manifest.webmanifest` (`OQ-30`), using neutral placeholders in dev and final owner/counsel assets as a pre-launch gate. Bundle id / store identifier is only relevant if a store wrapper is built; decide then.

## 6. Admin / partner web UI

MIS screens:

| Screen | Fields / behaviour | Requirement |
| --- | --- | --- |
| Partners list | code, name, email, mobile, status | server-side table with filters, status chips, KYC badge |
| Add partner | name, email, mobile, alt contact, address (country/state/district/city/pin), PAN, Aadhaar, licence no/expiry, bank (a/c, IFSC, bank, name), 4 documents with "Available" checkbox | wizard: Basics → KYC → Bank → Documents → Review; server validation; masks; invite email |
| Edit partner | same | same wizard, versioned docs |
| Commission page | insurer → LOB → vehicle type → subtype/fuel/engine/seat/make cascade; OD/TP/Net %, flat; tax-profile form (category, PAN status, TDS section, GST registration; finance only) | rule builder with validity ranges, maker-checker approval, conflict warnings, "test against policy" (resolve) |
| MIS add (admin & partner) | LOB and product, insurer, policy number, net premium, payment type, policyholder, motor fields (cover type, vehicle class, subtype, fuel, registration number, make, model, seats, cc), OD/TP, 4 documents with checkboxes | single form with LOB-aware sections; live OD+TP=net check; warns on a duplicate of the partner's own policy number; a number held by another partner is refused with a generic message (no cause shown); import tab |
| MIS view | date range + partner filter; table: Sl#, name, mobile, insurer, type, plan, vehicle no, policy no (opens CP PDF), OD, TP, net, risk start, partner; copy/excel/print | server-side paging, saved filters, export, document viewer |
| Payout | partner + date range; per-policy rows with OD/TP/premium/commission/TDS/net PO; Process modal (mode, UTR, date; the amount is the frozen total payable, differences are posted as adjustments); approve and pay behind the step-up modal; invoice PDF from the batch snapshot; XLSX export | batch workflow screens (draft → approved → paid → reconciled), statement PDF, partner view |
| Dashboards | tiles + charts | KPI cards + trend charts (consistent windows) |
| Admin: settings, insurers, users and roles, auth policies, audit log, quote reports | users: invite, roles, disable (revokes sessions); auth policies: methods, MFA, idle/absolute age, step-up windows (super_admin, step-up) | Settings, Insurers, Users, Auth policies, Audit log (auth events included), Quotes report |

Menus are permission-driven (see §2 for the admin and partner sections).

## 7. Notification content (templates)

| Event | Channel | Content |
| --- | --- | --- |
| OTP | SMS | "Your {brand} OTP is {code}. Valid 5 min." as a DLT-registered content template (registered header, tagged variables) |
| OTP | WhatsApp | a WhatsApp **authentication template**: the body is fixed by the platform ("{code} is your verification code."), with the optional security line and expiry footer (5 minutes); no custom text |
| Partner invite | Email | single-use link to accept the invite (then an OTP to the registered mobile and passkey set-up); no password, no secret in the mail |
| KYC rejected / verified | Email + in-app | reason |
| Payout paid | Email/SMS | amount, UTR, statement link (in SMS the link is a tagged template variable on a whitelisted domain, as TRAI requires for any URL) |
| Magic link | Email | "Continue signing in" link (10 min, same browser), no code in the mail |
| Security change | Email + in-app | passkey added/revoked, sign-in account linked/unlinked, recovery codes regenerated, new session on a new device |
| Quote shared | WhatsApp/email | link to PDF |

## 8. Content/branding assets to obtain from owner

Logo(s), brand colours, insurer logos, T&C / privacy text, contact details, support WhatsApp number, company legal block for invoices (name, GSTIN, PAN, address), PWA icons (manifest, maskable) and any store-listing assets if a wrapper is built.
