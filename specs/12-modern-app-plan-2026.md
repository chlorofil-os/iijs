# 12 — Modern App Plan (2026)

Builds on docs 01–11. This document decides *how to build v2 as a 2026 product*. The stack is TypeScript full-stack on ChloroFilOS with a PWA client ([doc 13](13-chlorofil-app-plan.md)). Version numbers are deliberately omitted: pin current LTS releases at kickoff.

## 1. What "modern 2026" means here

| Principle | Concrete meaning for calc-v2 |
| --- | --- |
| **API-first, typed end to end** | One OpenAPI/JSON-Schema contract generates server validation, web types and tests. No hand-copied field lists. |
| **Mobile-first, installable web** | Responsive PWA is the only client (agents use phones). An Android wrapper, if store presence is needed, is a shell around the PWA, not a second implementation (doc 13). |
| **Correctness as a product feature** | Calc engine is a pure, versioned library with golden vectors and property tests (doc 10). Money is decimal; rounding is a declared policy. |
| **Passwordless, phishing-resistant auth** | OTP (WhatsApp/SMS) + **passkeys (WebAuthn)** for partners/staff; MFA for finance actions. No passwords e-mailed, ever. |
| **Data-integrity in the database** | Constraints do the work: FKs, exclusion constraints so active rate cards/commission rules cannot overlap in time, row-level security for partner scoping. |
| **Observable & operable** | OpenTelemetry traces/metrics/logs, SLOs with alerts, audit trail, feature flags, one-command environments. |
| **Secure supply chain** | Lockfiles, dependency/secret scanning, SBOM, signed container images, least-privilege cloud roles. |
| **AI where it removes real toil, never in the money path** | LLMs extract, explain and assist; **every premium/commission number comes from the deterministic engine**. |

## 2. Recommended architecture (modular monolith, event-driven edges)

```mermaid
flowchart LR
  subgraph Clients
    PWA[Web PWA<br/>agents, partners, admin]
    WA[WhatsApp bot<br/>candidate, after v1]
  end
  GW[API gateway / edge<br/>WAF, rate limit, cache]
  subgraph Core[Modular monolith]
    API[HTTP API<br/>OpenAPI]
    CALC[calc-core<br/>pure library]
    DOM[Modules: IAM • Catalog • Tariff • Quotes • Partners • Policies • Finance • Reporting]
    WF[Durable workflows<br/>payout, imports, PDF, notifications]
  end
  PG[(PostgreSQL)]
  OBJ[(Object storage<br/>private, signed URLs)]
  AI[AI services<br/>document extraction, assistants]
  EXT[OTP/WhatsApp provider • email • PAN/GST/vehicle lookups • bank files]
  PWA & WA --> GW --> API
  API --> DOM --> CALC
  DOM --> PG & OBJ
  DOM -- outbox events --> WF --> EXT & AI & OBJ
```

- **Modular monolith** (as doc 02): one deployable, enforced module boundaries, events enqueued in the publisher's transaction (doc 14 §5) so modules react to events (`PolicyBooked → CommissionComputed`) without distributed-system cost.
- **calc-core** stays a framework-free TypeScript library. It is bundled for the server **and** the browser, giving instant local *preview* while the server remains authoritative for saved quotes (ADR-05).
- **Durable job runner** (pg-boss on PostgreSQL, doc 13 C-11) for long/retryable jobs (imports, PDFs, notifications, reminders) instead of ad-hoc queues and cron.

## 3. Technology choice

TypeScript full-stack: Node backend, React PWA, PostgreSQL, Vitest and Playwright. Stack detail lives in doc 13.

**PostgreSQL** (D-3): exclusion constraints with `daterange` make "no overlapping active rate card / commission rule" a database guarantee; row-level security enforces partner scoping as defence-in-depth; JSONB suits calculation snapshots; partial/functional indexes; transactional DDL for safer migrations.

## 4. Frontend plan

- **Schema-driven calculator**: render from `GET /vehicle-classes/{slug}/schema` (doc 03 §3). One component serves every vehicle class. Debounced live recalculation; breakdown rendered from `lines[]`.
- **PWA**: installable, offline shell + cached catalog/schemas (ETag); calculation online (or optional offline preview via browser-bundled engine with a visible "preview — final figure on save" badge).
- **Design system**: tokens (light/dark), accessible components (WCAG 2.2 AA), Indian number formatting, touch-first inputs (stepper, segmented controls for zone/fuel/NCB).
- **Native client**: none; an Android wrapper around the PWA only if store presence is required.
- **Admin console**: same codebase, role-gated routes; server-side tables, saved views, keyboard-friendly data entry.

## 5. AI features (additive, human-in-the-loop)

Ranked by value to this domain. Select a local or hosted provider through AP-19 at deployment. Keep logs PII-minimised. Policy extraction requires separate processing approval (OQ-47).

| # | Feature | Why | Guardrails |
| --- | --- | --- | --- |
| AI-1 | **Policy-PDF → MIS entry extraction**: upload an insurer policy PDF/image, extract insurer, policy no., dates, customer, vehicle, OD/TP/net; prefill the booking form | Policy data is otherwise keyed by hand from PDFs; this is the largest labour saving | Structured output validated against the booking schema; confidence + field highlighting; **human confirms**; OD+TP=net checks still enforced; never auto-submit |
| AI-2 | **Tariff/rate-card import assistant**: read IRDAI/insurer tariff circulars (PDF/XLSX), propose rate-card rows, flag diffs and anomalies | Rate tables need validation and effective dates | Output goes to *draft* rate card + deterministic validator (doc 03 §10); tariff admin approves; engine never reads LLM output directly |
| AI-3 | **Conversational quote entry (web/WhatsApp)**: "Quote for a 2022 Swift, IDV 5 lakh, Zone A, NCB 25" → fills the form, asks for missing fields | Faster for agents on phones | LLM only maps text → form fields; the engine computes; echo parsed fields for confirmation |
| AI-4 | **Explain this premium**: plain-language explanation of the breakdown for the customer, in English/Hindi/Odia | Trust; reduces support | Generated from the stored `lines[]` only; cannot alter numbers |
| AI-5 | **Commission/KYC anomaly review**: flag policies with no rule match, outlier commission, duplicate policy numbers, mismatched PAN/name, expiring licences | Catches silent zero or double payment | Rule-based first; LLM summarises for finance; no auto-actions |
| AI-6 | **Natural-language reports** over the read model ("business by partner last quarter") | Self-service reporting | Text-to-SQL only against read-only reporting views with row-level security; show the SQL |

Not recommended: LLM-computed premiums, LLM approval of payouts, sending raw KYC to a model without a data-processing agreement and masking.

## 6. Integrations to plan for (2026 India)

| Need | Integration | Notes |
| --- | --- | --- |
| OTP + messaging | WhatsApp Business Cloud API (primary), SMS with DLT-registered templates (fallback) | Provider behind an interface |
| Vehicle data | Reg-no → make/model/fuel/class lookup via a licensed provider | Needs commercial/legal check; would remove manual entry |
| Identity/KYC | PAN, GSTIN, bank-account verification APIs; DigiLocker/e-KYC if Aadhaar flows are needed | Avoid storing full Aadhaar (doc 08) |
| Payments | Bank payout file (NEFT/IMPS format) → later payout API | Doc 04 §6 |
| Insurer APIs | Optional later: real quotes/issuance (would give "insurer differs" meaning to Compare — OQ-01) | Out of v1 scope |
| Accounting | Webhooks/exports for Tally/Zoho | Optional |

## 7. Data & infrastructure

- **Hosting**: containers in an India region (IRDAI requires records in data centres in India); the deploy model is the container script of doc 13 §7, on a VPS or a managed container service, + PostgreSQL with PITR + S3-compatible private bucket. No Redis: jobs (pg-boss) and rate limits are in PostgreSQL (doc 13 C-11). Infrastructure as code (Terraform/OpenTofu).
- **Environments**: local (compose), preview-per-PR, staging (masked data), production. Secrets in a manager; no secrets in the repo.
- **CI/CD**: trunk-based; pipeline = lint/type-check → unit/golden → contract tests → build signed image → deploy preview → e2e → promote. Migrations are forward-only, expand/contract.
- **Observability/SLOs**: calculate p95 < 150 ms; quote→PDF p95 < 5 s; availability 99.5%; error-budget alerts.
- **Security**: WAF + rate limits at the edge; CSP/HSTS; passkeys + OTP; MFA for finance; secrets scanning; pen-test pre-launch (doc 08).
- **Privacy**: DPDP-aligned consent, retention jobs, export/delete, field-level encryption for PAN/bank (doc 08 §4).
- **Cost shape**: start with 1–2 app instances + one small Postgres; scale later.

## 8. Roadmap

The phase list of record is doc 13 §10 (P0–P7), with the unit build order in doc 14 §8; the table below is the indicative calendar view of the same work.

Principle: **burn down the biggest risk first** — the correctness of the numbers — with a walking skeleton before breadth.

| Phase | Weeks (indicative) | Deliverables | Exit criteria |
| --- | --- | --- | --- |
| **0. Foundations** | 1–2 | Repo + CI/CD, environments, OpenAPI skeleton, design tokens; decisions D-1…D-4 recorded; P0 questions answered (OQ-01, 02, 03, 05) | Pipeline green; decisions signed |
| **1. Engine & tariff** | 3–6 | `calc-core` (9 classes, comp/LO), rate-card store + import/validate/publish, seed `RC-2022-23` (doc 09), golden vectors G1–G4, property tests | Golden vectors and invariants green |
| **2. Quotes product** | 5–9 | Schema-driven calculator (web PWA), save/history, PDF, share, compare, OTP + passkey auth, admin tariff screens, AI-3/AI-4 (optional) | Pilot-ready: agent can quote → PDF → WhatsApp end to end |
| **3. Partners & policies (MIS)** | 8–13 | Partner onboarding/KYC, policy booking + import, document store, AI-1 extraction, MIS views/exports | Operations can run daily entry without DB access |
| **4. Finance** | 12–17 | Commission rules + resolver, entries, TDS/GST, payout batches with maker-checker, statements, bank file | Finance reconciles a month end to end |
| **5. Pilot** | 15–19 | Seed data (doc 09), pilot cohort | No P1 for 2 weeks |
| **6. Launch & harden** | 19–22 | Go-live, pen-test fixes, runbooks, SLO dashboards, AI-2/5/6 | Go-live checklist (doc 10 §9) |

Phases 2–4 overlap with 2–3 engineers per stream. A minimum viable release (Phases 0–2) delivers the calculator before the MIS is built.

**Team (indicative)**: 1 tech lead, 2 backend, 1–2 frontend, 1 QA/automation, 0.5 DevOps, 0.5 designer, plus part-time domain owner for tariff/finance decisions (the critical-path role).

## 9. Delivery guardrails

- **Definition of done**: tests incl. golden/property, OpenAPI updated, audit events for money/tariff actions, authorisation matrix entry, observability, docs.
- **Change control for numbers**: any change to rates, tax params or commission logic ships through a rate-card/rule version with diff and sign-off — never a code constant.
- **Feature flags** for SAOD/bundled variants, per-insurer overrides, IDV helper, AI features.
- **ADR log** kept in-repo; this folder's open questions (doc 11) are the decision backlog.

## 10. Decisions needed from you

| ID | Decision | Default if unanswered |
| --- | --- | --- |
| D-1 | Stack | TypeScript full-stack (doc 13) |
| D-2 | Clients | PWA only (doc 13) |
| D-3 | Database: PostgreSQL vs MySQL | PostgreSQL |
| D-4 | Scope of AI features for v1 (AI-1 and AI-3 first?) | AI-1 in Phase 3; others later |
| D-5 | Hosting region/provider and budget | India region, managed containers |
| D-6 | MVP boundary: calculator first (Phases 0–2) before MIS | Yes |
