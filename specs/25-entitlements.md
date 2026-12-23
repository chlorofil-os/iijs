# 25 — Module access (FR-X1, FR-X2)

## ENT-01 Resolution

Store versioned deployment capabilities, plan grants (BILL-01), tenant preferences, provider readiness and recorded approvals separately. Use one server resolver for every operation. Inputs are trusted tenant, actor, operation, resource and effective time. Check tenant and membership, installed capability, plan, tenant toggle, operation prerequisites, permission, ownership, approval and quota in that order. Deny unknown operations. Profiles suggest onboarding defaults only. Personal users need no partner identity to calculate. Agents, POSPs and intermediary staff need verified authority where required. Insurers and technology providers receive no implicit access to other businesses.

| Module | Action prerequisites |
| --- | --- |
| calculator | published tariff, applicable guideline and engine |
| quotations | calculator for new quotes, original snapshot for reads |
| partners | identity and configured KYC checks |
| policies | authorized owner, partners for partner bookings. Manual entry independent of quotations |
| commissions | eligible partners, policies and approved finance rules |
| payouts | approved ledger entries and finance permissions |
| renewals | policies, delivery adapter for reminders only |
| CRM | separately installed post-v1 capability |
| extraction | policies plus AP-19 processing approval |
| reporting | scope each dataset independently |
| billing | provider only for externally collected plans |

## ENT-02 Updates

GET /me/capabilities returns revision, available operations, user-safe reasons and limits. GET /settings/modules returns configured versus effective state to tenant administrators. PATCH /settings/modules accepts boolean changes, expected revision and reason. Require step-up. Return 409 for a stale revision and 422 with unmet prerequisites for an impossible activation. Preview affected workflows before disablement. Commit settings, audit and invalidation in one transaction. A child toggle cannot broaden a parent grant.

Bind cached capability responses to tenant, subject and revision. Recheck on the server before every write, sync replay and queued side effect. A disabled action cannot be restored through offline replay. Preserve failed drafts for user review. Pause pending work and resume only after reauthorization. Keep authorized history, exports, statutory obligations and reconciliation available through separately permissioned operations. Reserve quota and persist the deduplicated business event atomically.

Tests cover each factor independently, dependency cycles, removal during a transaction, tenant override above plan, revoked membership with stale cache, identical offline retries, quota concurrency and history after downgrade.
