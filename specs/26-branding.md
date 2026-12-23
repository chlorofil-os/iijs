# 26 — Tenant branding (FR-X4)

## BRAND-01 Publication

A brand version belongs to one tenant and contains display name, accessible palette, immutable asset references, application icons, PWA identity, verified domain and sender references, support and grievance contacts, licence disclosures, privacy and terms URLs and versions, locale and template references. Separate draft, validated, published and superseded states. One active version per tenant. Pin branding and disclosure versions on issued documents. A rollback publishes a new revision referring to prior approved content after fresh validation.

Tenant admins edit a preview via GET and PUT /settings/brand/draft with expected revision. POST /settings/brand/validate returns field errors. POST /settings/brand/publish requires step-up, revision and a reason. Reject stale or unverified changes. Record the audit event and cache invalidation with the publication. Public GET /app-config and the manifest expose only the active host’s public fields. Keep drafts and provider credentials private.

## BRAND-02 Domain and email

POST /settings/brand/domains and /senders issue expiring ownership challenges. Verify DNS ownership and TLS readiness before enabling a domain. Verify a sender through the configured delivery provider before use. Enforce uniqueness in TEN-01. Revalidate before reassignment and on scheduled checks. On loss of verification disable the binding, purge edge entries and stop affected delivery. Never fall back to a different tenant. Generate links from the verified mapping.

## BRAND-03 Rendering

Accept bounded image uploads with verified content type and dimensions through AP-10. Use approved template tokens, escape values and reject arbitrary scripts, network references and removal of mandatory disclosures. Render test PDFs and email previews with synthetic data. Keep the manifest ID stable across cosmetic edits. Scope service workers, IndexedDB and cached responses to origin and tenant. Clear private state on logout and tenant change. Distinct installations on one origin require disjoint scopes.

Test two tenants with the same asset filenames, expired verification, conflicting domains, revision races, long translated disclosures, PDF replay after rollback, unsupported image types, unverified sender and offline launch after tenant change.
