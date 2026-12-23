# Runbook: error rate over the SLO

Alerts: `CalcErrorRateHigh`, `CalcErrorBudgetBurn` (alerts.yml). Availability target 99.5% (doc 08 §5, NFR-3).

## What it means

More than 0.5% of answered requests were in the `5xx` class, or the 30-day error budget is burning fast. Users see failures.

## Check

1. Which route groups: the "Errors by route group" panel of the overview dashboard, or `sum by (route_group) (rate(calc_http_requests_total{status_class="5xx"}[5m]))`.
2. `/readyz` of each `web` process: database reachable, migrations at the expected version, drivers reachable.
3. Logs of the last 15 minutes at level `error`; follow one `request_id` (it is in every problem response) to its stack and trace.
4. Did a release just roll out (doc 20 §9)? Compare the start of the errors with the deploy time.
5. A `503 no_active_rate_card` on calculate is a misconfiguration (no published rate card or guideline for the date, specs/17 TAR-04), not a code fault.

## Act

- After a release: redeploy the previous SHA (`deploy/deploy.sh <env-dir> <commit>` in profile S; the release rollback in M and L). An expand migration stays.
- Database unreachable or saturated: see `pool-exhaustion.md` and `replication-lag.md`.
- One provider failing (SMS, mail, AI): its work is queued (doc 20 §1.7); errors on a synchronous route mean a route calls it inline, which is a defect to report.

## Close

The ratio is back under 0.5% for 30 minutes. Note the cause and the request ids in the incident record.
