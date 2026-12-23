# Runbook: latency over the SLO

Alerts: `CalcCalculateLatencyHigh` (calculate p95 over 150 ms), `CalcRequestLatencyHigh` (a route group p95 over 400 ms), `CalcPdfRenderLatencyHigh` (PDF render p95 over 5 s). Targets: doc 08 §5.

## Check

1. CPU of the `web` processes and the open connections; open SSE streams per process (dashboard).
2. Database pool in use and waiting (`pool-exhaustion.md`); slow queries in `pg_stat_statements` if enabled.
3. For calculate: the tariff bundle is cached in memory per process (TAR-04); a burst of publish events reloads it. Look for a rate-card publish at the start of the rise.
4. For PDF render: memory and CPU of the `worker` processes running the `render` group, the Chromium pool (restarts, pages open), and the depth of the render queues (`queue-age.md`).
5. Report queries on the primary: `DATABASE_READONLY_URL` should point at the replica in M and L (doc 20 §4).

## Act

- CPU over 70% sustained or calculate p95 over 150 ms at normal load: add a `web` process (doc 20 §11).
- Pool wait above zero at peak: add or raise the pooler (doc 20 §11).
- Reports slowing writes: move them to the read replica.
- PDF render slow under memory pressure: restart the render workers, then add a worker for the `render` group (doc 20 §11).

## Close

p95 under target for 30 minutes. Record the measured load; sizing is settled by the k6 tests (doc 10 §7).
