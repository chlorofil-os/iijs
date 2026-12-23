# 24 — Subscription billing and licensing (FR-X3)

## BILL-01 Plans

A deployment may operate free or internally without external services. Freemium sets included limits and a fallback plan. Paid contracts combine a monthly or annual base, billable seats and usage meters. Enterprise contracts may override those components through approved immutable versions. No automatic conversion to a paid contract.

| Record | Key and behaviour |
| --- | --- |
| plan_version | plan_id and version, effective dates, currency, interval, included modules, limits, component prices and billing policy. Published versions are immutable. |
| subscription | tenant_id, subscription_id, version reference, period start/end, state, revision, provider reference, next version and cancellation date. One active base contract. |
| seat_event | unique subscription, subject and change ID. Record activation and removal as immutable events. |
| usage_event | unique tenant, meter and source event ID. Integer units, occurred_at and received_at. Corrections reference the original event. |
| billing_period | unique subscription and start. Record frozen plan, seats, usage totals, adjustments, taxes and amount due. |
| billing_event | unique provider and event ID, tenant, payload digest, outcome and receipt time. Store no payment credentials. |

## BILL-02 Lifecycle and calculation

An authorized billing administrator previews a change with old and new entitlements, effective date and price. Confirm using a short-lived quote ID, expected revision and idempotency key. Paid access follows verified settlement or approved contractual credit. Never infer payment from a browser redirect. Active → past_due → restricted after the configured grace deadline. Reconcile delayed events with the provider before reducing access. A cancellation stops renewal at period end. Downgrade to the agreed fallback or restrict new writes while retaining permitted history, exports and payment access. Preserve already incurred obligations.

Use half-open periods anchored to the contracted billing date and zone. Clamp short months without moving the original anchor. Count distinct billable seats using the versioned aggregation rule, exclude unaccepted invites. For each meter charge max(0, consumed minus included) times the versioned price. Sum base, seats, usage and approved adjustments using exact decimal arithmetic. Quantize according to contract currency and store line snapshots. Proration, tax treatment, grace and overage behaviour require explicit plan terms before publication. Late events produce an adjustment to an open period. Never mutate closed statements or use the insurance commission ledger.

## BILL-03 Interfaces

Tenant billing admins use GET /billing/subscription, GET /billing/usage?period=, GET /billing/statements/{id}, POST /billing/preview, POST /billing/changes and POST /billing/cancellation. Mutations require step-up and an audit reason. Return 409 for stale revision or conflicting key reuse. Provider callbacks at POST /billing/events/{provider} verify origin using the provider library before recording a deduplicated event. Match by stored merchant and subscription references. Apply changes and outbox events in one transaction. A reconciliation worker resolves ambiguous results without double collection.

Test included limits, concurrent final units, seat churn, leap dates, monthly and annual cycles, repeated callbacks, cancellation races, failed settlement, retry, late reversals, restricted exports and complete free-mode operation without credentials.
