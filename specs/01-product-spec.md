# 01 — Product Specification

## 1. Background

calc-v2 serves personal users and insurance businesses through three core functions:

1. **Premium calculator** (installable web app): motor-insurance premium quotations for agents and customers, PDF output.
2. **MIS / partner portal**: onboarding of partners (agents, POSPs, dealers; an "IMD code" is an insurer's code for an intermediary, not a partner category), booking of policies ("MIS entry"), per-partner commission, TDS and payout.
3. **Admin back office** for calculator users, reports and site settings.

They share an identity system and rule engine and ship as one installable PWA on ChloroFilOS (doc 13). Storage and tenant placement vary by deployment (doc 20).

### 1.1 Product configuration

- **FR-X1 — Operator profiles.** Support personal users without a business, individual agents, POSPs, corporate agents, insurance brokers, insurance marketing firms, technology providers and insurers. A profile configures workflows. It grants no automatic access to client data or authority to earn commission.
- **FR-X2 — Modules.** Allow deployment and tenant administrators to configure the calculator, quotations, partner management, policy MIS, commissions and payouts, renewals, CRM, AI document extraction, reporting and subscription billing independently. CRM remains scheduled after v1 (OQ-25). Show unmet dependencies before activation. Effective access requires deployment capability, tenant enablement, plan entitlement, user permission and applicable approvals. Enforce these checks in the API, sync and jobs as well as the UI. Disabling a module preserves its records and audit history. SQLite supports all feasible workflows, including finance, without a database-specific product tier.
- **FR-X3 — Commercial models.** Support free, internal, freemium, monthly and annual subscriptions, per-user and usage-based pricing and custom enterprise contracts. Version plan terms, included modules, limits and effective dates. Track seat changes and deduplicate metered events per tenant and billing period. Keep subscription charges separate from insurance commissions and payouts. Free and internal deployments require no billing provider.
- **FR-X4 — White-labelling.** Each business can configure name, colours, logos, verified custom domain and email sender, PDF templates, PWA identity and legal disclosures. Scope settings, cached assets and manifests to the business. Validate mandatory disclosures before publication, audit changes and retain the version used on issued documents.

## 2. Goals / non-goals

**Goals:**

- G1. One authoritative, **data-driven** premium engine (effective-dated tariffs) shared by web, mobile, admin and MIS.
- G2. One identity & RBAC model (customers, agents, partners, staff) with real OTP login.
- G3. Quotation → policy booking → commission → payout as a connected lifecycle .
- G4. Correct, auditable money handling (decimal arithmetic, rounding policy, tax by component, immutable calculation snapshots).
- G5. Secure by default (doc 08); no duplicated rule code.

**Non-goals (for v1 of v2)** — each is an open question if the owner wants it:

- Issuing policies / live insurer integrations.
- Health, life, term, non-motor *calculators* (the MIS records health/non-motor policies as bookings only).
- Group-head / override commission, leads CRM, calendar/meetings and renewal persistency metrics. V1 includes reporting-only partner hierarchy (FR-P7, OQ-23) and a renewal due list with configurable reminders (FR-M9, OQ-25).

## 3. Personas and roles

| Persona | Needs |
| --- | --- |
| **Customer** | Quick quote, PDF/WhatsApp share, quote history |
| **Insurance professional (agent)** | Fast quotes for clients, comparison, branded PDF, history |
| **Partner (agent / POSP / dealer / sales person)** | Own business listing, commission & payout statements, KYC status, book/upload policies (if permitted) |
| **Operations admin** | Onboard partners, verify KYC, enter/import policies, set commission rules |
| **Finance admin** | Run payouts, TDS/GST, invoices, exports |
| **Tariff admin** | Maintain rate cards, add-on parameters, tax rates, insurers |
| **Super admin** | Users, roles, audit |

## 4. Scope and functional requirements

Priority: **M** = MVP, **S** = second release, **C** = candidate (owner decision).

### 4.1 Identity & access (module IAM)

| ID | Requirement | Pri |
| --- | --- | --- |
| FR-A1 | Mobile-number OTP login for customers/agents; OTP delivered by SMS/WhatsApp (an e-mail code only as the optional magic-link fallback of `OQ-38`), 6 digits, 5-min expiry, ≤5 attempts, per-mobile+IP rate limit; never returned in an API response | M |
| FR-A2 | Passwordless sign-in for every role with any enabled method (OTP, magic link, passkey, OAuth/OIDC; role defaults are recommendations only, `OQ-39`); OAuth never creates an account; TOTP second factor with single-use recovery codes; step-up authentication before finance actions; throttling and lockout. No passwords are stored | M |
| FR-A3 | RBAC: roles (Customer, Agent, Partner, Operations, Finance, TariffAdmin, SuperAdmin) × permissions; policies enforced server-side per resource (partner sees only own data) | M |
| FR-A4 | Session auth per doc 13 (cookie + CSRF for the PWA; short-lived revocable bearer tokens only if a wrapper needs them); device registry | M |
| FR-A5 | Profile (name, org, state, PIN, profession); account deletion/anonymisation | M/S |
| FR-A6 | Admin can deactivate users; INACTIVE blocks login | M |
| FR-A7 | Audit log of logins, permission changes, money-affecting actions | M |

### 4.2 Catalog & tariff (module CAT/TAR)

| ID | Requirement | Pri |
| --- | --- | --- |
| FR-C1 | Insurer master (one master for calculator and MIS; active flag, logo, slug, effective dates, lines served) | M |
| FR-C2 | Vehicle-class master (9 classes below) with capability metadata (fields, option lists, limits) | M |
| FR-C3 | **Effective-dated rate cards**: OD % by (class, zone, fuel, age slab, cc/kW/seat band); TP amounts by (class, fuel, band/GVW/seating, tenure); per-passenger TP; add-on and statutory parameters; tax parameters | M |
| FR-C4 | Rate-card lifecycle: `draft → validated → published` (maker ≠ checker); scheduled, active and retired are derived from `valid_during`, not stored; diff view; a card that has left draft cannot be edited (create a new version); import from CSV/XLSX | M |
| FR-C5 | **Governed per-insurer overrides**: effective-dated OD rates/discounts, loadings and add-on pricing per insurer, constrained by the active regulatory guideline config (`FR-C7`) — enables meaningful comparison while keeping statutory TP uniform | M |
| FR-C6 | Zone resolution helper (admin-maintained RTO prefix / pincode → zone auto-suggest with manual override; post-v1 Vahan sync) | C |
| FR-C7 | **Common regulatory guideline config**: effective-dated, immutable rule config defining which components/parameters are statutory (`locked`, e.g. TP rates, the mandatory owner-driver PA cover, tax rates) vs. insurer-overridable (`bounded`/`overridable` with min/max bounds), plus effective-dated section/disclosure layouts per vehicle class to absorb IRDAI structural rule changes (e.g. the four-layer structure for private cars and two-wheelers, `IRDAI/CIR/MOT/10/2026`, in force 2026-12-15) without code changes | M |

### 4.3 Premium calculation (module CALC)

Vehicle classes (slug / keyword): Two Wheeler (`two-wheeler`/`private-2w`), Two Wheeler PCV (`two-wheeler-pcv`/`pcv-2w`), Private Car (`private-car`), PCV Taxi (`pcv-taxi`), PCV Three Wheeler (`pcv-three-wheeler`/`pcv-3w`), PCV Bus (`pcv-bus`), GCV Three Wheeler (`gcv-three-wheeler`/`gcv-3w`), GCV Four Wheeler (`gcv-four-wheeler`/`gcv-4w`), Misc-D (`misc-d`; tractor±trailer, hearse, ambulance, construction equipment).

| ID | Requirement | Pri |
| --- | --- | --- |
| FR-K1 | Single calculation service `calculate(request) → breakdown` used by every client; deterministic, side-effect free | M |
| FR-K2 | Policy variants: Comprehensive, Liability-only (TP) | M |
| FR-K3 | Additional policy variants: SAOD (`own_damage_only`) for two-wheeler and private car (the classes the stand-alone OD product exists for); new-vehicle multi-year TP (5 years two-wheeler, 3 years private car) with one-year OD on a comprehensive quote, which is the current bundled product (the 3-year/5-year OD packages were withdrawn in 2020); `addon_only` after v1 | M |
| FR-K4 | Full line-item breakdown (code, label, base, rate, amount, section OD/TP/Other, regulatory disclosure section, tax group) instead of an unstructured variable dump | M |
| FR-K5 | Each OD/TP/add-on item and constant from versioned parameters (no literals in code) | M |
| FR-K6 | Decimal arithmetic + configurable rounding by insurer and rate card (OQ-49) | M |
| FR-K7 | GST by tax group per line (e.g. goods-vehicle basic TP at 12% pre-2025-09-22, 5% from 2025-09-22; all other lines 18%); rates effective-dated | M |
| FR-K8 | NCB including optional transfer on new vehicles (off by default, OQ-48), commercial discount/loading, voluntary deductible (2W), zero-dep & add-ons, accessories, CNG/LPG kit, IMT-1/23/34/44/46/47, LL to employees, CPA, pillion/paid-driver, passenger covers, GVW surcharge — all as pipeline steps with class applicability | M |
| FR-K9 | IDV helper: optional computation from ex-showroom price and age depreciation; user override | M |
| FR-K10 | Add-on pricing: manual ₹ amounts + optional `% of IDV` / `% of Base OD` helpers per insurer override/param (with user override) for Zero-Dep, Engine Protect, Consumables, RTI, Towing/RSA, NCB-Protect, EV Battery Protect | M |
| FR-K11 | Input validation generated from capability metadata (same schema drives forms) | M |
| FR-K12 | Calculation metadata returned: rate-card version, engine version, parameters used | M |

### 4.4 Quotes, comparison, reports (module QUO)

| ID | Requirement | Pri |
| --- | --- | --- |
| FR-Q1 | Save a quote only on explicit action; store inputs, rate-card id, engine version, full breakdown, totals as decimals | M |
| FR-Q2 | Quote history per user ("my quotations"), search by insured name/vehicle no., soft delete | M |
| FR-Q3 | Compare: **one** `comparison` card with N quote columns (a card, not a table); compute without persisting; saving a column is a normal quote save | M |
| FR-Q4 | PDF quotation (section grouping driven by the active regulatory guideline — A. Own Damage / B. Liability, or the IRDAI four-layer Sections I–IV for private cars and two-wheelers from 2026-12-15 — plus totals, disclaimer, insurer logo), generated on demand, stored privately, expiring signed URLs; rupee glyph font subset | M |
| FR-Q5 | Share via WhatsApp link / system share sheet / email | M |
| FR-Q6 | Quote → policy booking conversion (prefill MIS entry from quote; admin enable/disable globally in `platform.settings` and per-partner, `OQ-27`) | S |

### 4.5 Partner management (module PRT)

| ID | Requirement | Pri |
| --- | --- | --- |
| FR-P1 | Admin creates partner (name, email, mobile, type, KYC, bank, address); invite link with OTP to the recorded mobile, then first sign-in method enrolment | M |
| FR-P2 | Partner code allocation: sequential, zero-padded 6-digit, race-safe (DB sequence) | M |
| FR-P3 | KYC: documents (PAN, licence or POSP certificate, bank passbook; Aadhaar optional, masked copy and last four digits only) validated type/size/MIME, virus-scanned, private storage, verification status (pending/verified/rejected), expiry alerts for licence | M |
| FR-P4 | Status workflow: DRAFT → PENDING_KYC (↔ REJECTED) → ACTIVE ↔ INACTIVE/SUSPENDED → TERMINATED (soft delete, keeps history; code/email not reusable) | M |
| FR-P5 | PAN/IFSC/account format validation; mask in UI; encrypt PAN and bank account at rest; Aadhaar full number never stored | M |
| FR-P6 | Partner types (Sales Person, Dealer, Advisor, …) with attributes (POSP licence, exam) | S |
| FR-P7 | Virtual reporting hierarchy (`parent_partner_id` on `partners.partners`, acyclic, admin-configurable) for internal MIS roll-up reporting & hierarchy visualization only; official policy tagging and commissions stay flat on the direct partner (`OQ-23`) | S |
| FR-P8 | Partner self-service portal: profile (read/edit allowed fields), sign-in methods (passkeys, TOTP, recovery codes, sessions), documents, business list, commission statements | M/S |

### 4.6 Policy booking / MIS (module POL)

| ID | Requirement | Pri |
| --- | --- | --- |
| FR-M1 | Book policy: LOB (motor/health/non-motor), insurer, insurer policy no. (DB-unique per partner and insurer; a number already booked by another partner is refused by a server check that reveals nothing, doc 05 §11.4), partner (server-enforced ownership), customer (de-duplicated by mobile), net premium, payment type (online / cut-n-pay), policy dates (start, end — explicit) | M |
| FR-M2 | Motor details: package (comprehensive / SATP / SAOD), class, fuel, reg no, make, model, seats, OD/TP split with consistency check (OD+TP=net; single-component packages validated) | M |
| FR-M3 | Health / non-motor sub-types (ind/float/pa; sfp/cpm/car/ear/wcec) with sum insured, period | S |
| FR-M4 | Policy documents (CP, previous policy, RC, photo): typed, private, versioned, partner-visible for own policies | M |
| FR-M5 | Edit / cancel / endorse policy with audit trail and commission recompute/clawback | M |
| FR-M6 | Bulk import (CSV/XLSX) from insurer MIS files with validation report | S |
| FR-M7 | MIS listing with server-side pagination, filters (partner, insurer, LOB, date by policy date vs entry date), saved views | M |
| FR-M8 | MIS exports (XLSX/CSV) server-generated; configurable columns | M |
| FR-M9 | Renewal tracker: due list (configurable 45/30/15/7 days before `policy_end_on`) and admin-toggleable reminders (`OQ-25`); persistency metrics post-v1 | S |

### 4.7 Commission, TDS, GST, payout (module FIN)

| ID | Requirement | Pri |
| --- | --- | --- |
| FR-F1 | Commission rules: effective-dated, scoped by partner (or default/partner-type), insurer (null=any), LOB, vehicle attributes (type, subtype, fuel, engine band, seats, make), basis (OD%+TP% | Net% | flat); decimal percentages; most-specific-wins resolution; no silent zero (warn when unmatched) | M |
| FR-F2 | Commission computed once per policy into an immutable **commission entry** (snapshot of rule, inputs, amounts); recomputed only through explicit actions | M |
| FR-F3 | TDS: per-partner profile (PAN status, category individual/company/HUF/other, section, lower-deduction certificate), threshold and tax-year cumulative handling keyed to the date of credit, no-PAN rate, certificate data | M |
| FR-F4 | GST on commission: GSTIN capture, GST registered flag, state→TIN, CGST/SGST vs IGST, invoice numbering, reverse-charge flag | M |
| FR-F5 | Payout lifecycle: DRAFT → APPROVED → PAID (UTR/ref) → RECONCILED; CANCELLED, FAILED, REVERSED; maker-checker; batches by partner+period; **amount = computed amount**; a difference is a separate adjustment entry with a reason | M |
| FR-F6 | Cut-n-pay (policies where partner retained commission): excluded from payout but recorded/reconciled; off by default and subject to the legal gate of `OQ-40` | M |
| FR-F7 | Invoice / statement PDF (partner statement; tax invoice with the registered partner as supplier, doc 04 §5) with correct period, numbering (at most 16 characters), amount in words | M |
| FR-F8 | Payout export: XLSX/CSV and bank-upload file (format TBD) | S |
| FR-F9 | Partner-visible statements (commission by policy, TDS, GST, payouts) | M |
| FR-F10 | Clawback on policy cancellation/endorsement | S |

### 4.8 Administration & reporting (module ADM/RPT)

| ID | Requirement | Pri |
| --- | --- | --- |
| FR-R1 | Dashboards: quotes/day, active users, top insurers/classes; MIS premium by LOB/period (consistent time windows), partner leaderboard, payouts pending | M |
| FR-R2 | Reports: business by partner/insurer/LOB/vehicle, commission payable vs paid, TDS register, GST register, KYC expiry, quote funnel | S |
| FR-R3 | Site settings: name, logo, banner, support contact, min app version | M |
| FR-R4 | Notifications: email + SMS/WhatsApp templates (partner invite, OTP, payout paid, KYC rejected) via queue | M |
| FR-R5 | Time zone IST for display/reporting; storage UTC | M |

## 5. Non-functional requirements (summary — detail in doc 08)

| ID | Target |
| --- | --- |
| NFR-1 Correctness | 100% of golden vectors pass (doc 10); calculation reproducible from stored snapshot |
| NFR-2 Performance | `calculate` p95 < 150 ms server-side; list endpoints p95 < 400 ms at 100k policies |
| NFR-3 Availability | 99.5% (single region), RPO ≤ 15 min, RTO ≤ 4 h |
| NFR-4 Security | OWASP ASVS L2; no secrets/PII in repo; encryption at rest for KYC/bank fields |
| NFR-5 Privacy | DPDP Act 2023 readiness: consent, retention, deletion/export |
| NFR-6 Observability | structured logs, request ids, metrics, audit trail |
| NFR-7 Maintainability | ≥80% unit coverage of calc engine (Vitest); e2e in Playwright; no duplicated rule code; CI gates |
| NFR-8 Compatibility | Installable offline-capable PWA: evergreen browsers + 360 px width; Android via PWA (store wrapper only if required, doc 13 C-4) |

## 6. Assumptions (unverified — validate in doc 11)

- A1. Initial tariff basis: third-party rates of the MoRTH Motor Vehicles (Third Party Insurance Base Premium and Liability) Rules, 2022 (in force 2022-06-01), with the own-damage rates of the India Motor Tariff as the reference base (de-notified by IRDAI from 2024-04-01, so OD is market convention, not statute). Loaded as rate card `RC-2022-23` from 2022-06-01, followed by `RC-2024-01` and `RC-2025-09` (doc 09) *(values under verification, `reference/tariff-verification.md`)*.
- A2. Policy net amount is premium excluding GST.
- A3. "Cut n Pay" (`cut_and_pay`) = partner deducts own commission from premium collected, so no payout. Insurance Act s.64VB(4) forbids an insurance agent from deducting commission from collected premium, so the mode is off by default pending `OQ-40`.
- A4. The calculator is a tariff illustrator: figures come from the base rate card, and differ by insurer only where a published insurer override card exists (`OQ-01`, FR-C5).
- A6. Company state for GST is Odisha (code 21) *(confirm)*; held in `settings`.

## 7. Success metrics

- 100% of golden vectors pass.
- Zero plaintext credentials; zero public PDFs; pen-test with no High findings.
- Quote creation → PDF in < 5 s (p95) including generation.
- Partner onboarding to first payout without DB access by developers.
