# Runbook: database pool exhaustion

Alert: `CalcDbPoolExhausted`. Requests waited for a database connection for 5 minutes.

## Check

1. Pool in use against its size (`DATABASE_POOL_MAX` in app.env) per process (dashboard).
2. Long transactions: `select pid, usename, state, now() - xact_start as age, left(query, 80) from pg_stat_activity where xact_start is not null order by age desc limit 20;`
3. Connection budget (doc 20 §5): web pool × web processes + worker pool × workers ≤ pooler limit < `max_connections`.
4. SSE streams must not hold a connection while idle (doc 20 §3); compare open streams with pool use.

## Act

- A runaway transaction or lock: end it with `pg_cancel_backend(pid)`, then `pg_terminate_backend(pid)` if needed, and report the query.
- Load: add the pooler (S → M) or raise its limits within the budget (doc 20 §11).

## Close

No waiting requests for 15 minutes.
