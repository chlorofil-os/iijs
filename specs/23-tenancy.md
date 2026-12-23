# 23 — Tenant isolation and placement (OQ-50, OQ-54)

## TEN-01 Registry and routing

A business is a tenant. A selling partner and a workspace are both subordinate to it. Personal and dedicated installations resolve a single configured tenant. Shared installations use a separate control database with these records.

| Record | Invariants |
| --- | --- |
| tenants(tenant_id, operator_profile, state, revision) | UUID primary key. Provisioning → active ↔ suspended → archived. Archival requires retention checks. |
| domains(host, tenant_id, verified_at, state) | unique canonical host, one active owner, no routing before verification |
| placements(tenant_id, epoch, mode, database_ref, storage_ref, key_ref, state) | references only, unique active placement per tenant, monotonically increasing epoch |
| memberships(tenant_id, subject_id, local_user_id, state) | unique subject and local user per tenant. The IAM unit owns roles. |

Resolve a verified host before sign-in. Trust forwarded hosts only from configured ingress. Bind authentication challenges, OAuth state, refresh families, session, CSRF context and invitation to the selected tenant. Verify active placement, session tenant and membership for every authenticated request. Do not grant tenant access from a control-plane administrator role. A business switch starts a session on the destination domain. Return a generic unavailable response for unknown hosts. Reject stale epochs before committing writes.

## TEN-02 Storage

Dedicated tenants have independent databases. In pooled mode every business row in iam, catalog, tariff, quotes, partners, policies, commission, platform and workspace requires tenant_id. Include it in uniqueness, exclusion constraints, references and query predicates. Apply forced PostgreSQL row security to reads and writes using transaction-local verified context. Reporting views must preserve caller isolation. No shared business tables by default. Migration metadata and immutable public code lists may be shared. Service jobs, support tools and imports require explicit scope. Separate tenant namespaces for queues, idempotency, rate limits, storage, search, caches, logs and signing keys. Never derive a namespace from a client filename.

## TEN-03 Lifecycle

Control APIs use separate operator authentication and audited step-up. POST /control/tenants takes profile, requested placement and an idempotency key. Return 202 with operation ID. GET /control/operations/{id} returns state and sanitized errors. POST /control/tenants/{id}/moves takes target mode and expected epoch. Reject concurrent changes with 409. POST /control/tenants/{id}/suspend and /resume require a reason and revision. Suspension revokes sessions, stops new business work and preserves audit and recovery.

Provision storage, migrations, keys and owner invite before becoming active. Move by fencing writes and jobs, draining old transactions, copying one business, verifying doc 22 totals and scope, switching the registry epoch atomically and invalidating caches. Never route reads to an empty destination. Keep the previous placement frozen until reconciliation. A billing plan change only requests a move. Restore pooled data into isolated staging before copying one tenant.

Acceptance requires doc 10 §10 with reused identifiers, denied membership, pooled connection reuse, concurrent move and write, stale workers, forged tenant selectors, isolated backup restore, domain reassignment and revoked invitations.
