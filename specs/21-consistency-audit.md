# 21 — Specification consistency audit

Reviewed 2026-12-20 against source revision `18086f4`. This is a static review of docs 00–20, reference rules, the domain contract and selected implementation files. It does not establish runtime correctness, tariff accuracy or regulatory approval.

**Readiness.** Calculator and dedicated PostgreSQL development can continue. The current unit designs do not yet cover every approved deployment model. Resolve the storage and tenancy boundaries before adding more shared persistence. Gate each affected workflow on its own acceptance criteria below.

**Follow-up.** This audit records the baseline at the revision above. For the subsequent design and implementation status see [delivery](27-delivery.md).

## 1. Corrections made in this review

- Decision history: commit `feb554f` intentionally retired OQ-14, OQ-15 and OQ-34. Keep the numbers reserved. Retention is still subject to review under NFR-5.
- OQ-48: docs 03 and 15 now apply the same eligibility condition during validation and NCB calculation. The calculator and quote-flow references now allow explicit transfer when enabled.
- Docs 05, 16 and 18 now specify verified authority, component-specific GST rows and batch ownership for statements and invoices per M-12 to M-14. The field names and sentinel values below are target design choices. SQL migrations describe current behaviour.
- Doc 14 now maps FR-X1–X4 and identifies missing unit designs. Doc 13 scopes pg-boss to full deployments.

## 2. Contract and implementation gaps

| Area | Source evidence | Acceptance before enabling the workflow |
| --- | --- | --- |
| Quote inputs | CD-01 and DT-01 expose optional transfer, per-column rounding and published defaults. The dev environment covers disabled transfer, mixed explicit rounding, historical calculation and whole-rupee PDF replay. | Check enabled transfer, offline replay and per-insurer defaults against newly published cards. |
| Partner authority | Migration 0006 contains structured last-four-only Aadhaar and lower-deduction fields, but lacks M-12. | Require verified evidence before setting the flag. Reject expired authority at accrual, including delayed events. Test masked uploads separately. |
| Commission tax | Migration 0008 has posting date, tax year and invoice length checks. Its catch-up field is `is_catch_up_on_threshold`. The exclusion key lacks `gst_component` and the category check disallows the GST sentinel. | Preserve catch-up values on migration. Enforce one effective row per component and scope. Test overlapping dates and simultaneous CGST/SGST rows. Reconcile company supplier labels in 0009 with OQ-43 before invoice generation. |
| Documents | Migration 0009 lacks batch ownership. AP-10 currently stores statements and invoices under the partner. | Update ownership, access policies, version indexes and COM-06 together. Verify two batches for one partner cannot replace one another’s PDFs. |
| Reporting and search | No reporting schema or pg_trgm installation in the reviewed migrations. | Deliver M-15 views with scoped grants and OQ-53 indexes. Test visibility and counts on both storage adapters. |
| AI and operations | AP-19 imports the Anthropic SDK directly. Provider selection, local inference and deployment behaviour need verification. | Prove the disabled path, masking failure, approved local processing, key recovery and telemetry controls in doc 10 §12. |

**API coverage method.** The source OpenAPI file declares 16 operations across 14 paths. All 16 match doc 06 after stripping query strings. Doc 06 contains 68 distinct single-method table entries with a backtick-delimited path. The other 52 entries are outside the current contract, which intentionally covers an initial subset per the contract README. This count excludes combined methods and prose. A matching path does not prove payload, authorization or implementation parity.

## 3. Design work required for the full product

1. **Storage and tenancy (OQ-45, OQ-50, OQ-54–55).** Define tenant registry ownership, user membership, dedicated versus pooled routing and a table-by-table list of shared data. Include IAM, jobs, sync cursors and restores. Specify the SQLite schema, migration versions, equivalent integrity checks, recovery and promotion procedure. Exercise doc 10 §10 before onboarding a second tenant or moving a personal installation.
2. **Entitlements and commercial plans (FR-X1–X3).** Define the operator-to-role mapping, module dependencies, plan version, subscription lifecycle, seat and usage records, and billing event idempotency. Specify downgrade behaviour for pending work and historical records. Add API operations, permission checks and UI states. Keep subscription accounting separate from partner payouts.
3. **Branding (FR-X4).** Design verified domain and sender ownership, per-tenant manifest and cache keys, template publication, rollback and disclosure snapshots. Test two tenants in one browser.
4. **Release evidence.** Track tests in doc 10 separately from owner decisions. Retain tariff-owner verification, counsel and CA reviews, and final disclosure and branding assets in doc 11 §3. No professional approval is inferred from this audit.
