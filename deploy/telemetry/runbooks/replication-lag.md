# Runbook: replication lag over 60 seconds

Alerts: `CalcReplicationLag` (a connected standby or replica more than 60 seconds behind) and `CalcStandbyMissing` (fewer streaming than `TELEMETRY_PG_STANDBYS`, or the replication query reports nothing). Read on the primary from `pg_stat_replication` (collector, role `calc_telemetry`). Profiles M and L (doc 20 §5). A standby that stopped streaming has no row there, so only `CalcStandbyMissing` sees it.

## Check

1. No data at all (`CalcStandbyMissing` with no streaming count): the collector or its login to the primary; the collector log names the failed query.
2. Which standby: `select application_name, client_addr, state, replay_lag from pg_stat_replication;` on the primary.
3. On a missing standby: its log (`requested WAL segment has already been removed` means it must be re-cloned from a base backup), its WAL receiver, the network.
4. Network between primary and standby; disk and I/O on the standby; a long query on the replica holding replay (`max_standby_streaming_delay`).
5. WAL volume: a bulk import (`bulk` group) or a large migration produces a burst.

## Act

- Burst from a bulk job: watch it fall; reports show their "as of" time and tolerate lag (doc 20 §5).
- Standby stuck or disconnected: in L the synchronous standby blocks commits when it is gone, so restore it or let the cluster manager fail over (doc 20 §5); in M follow the manual failover runbook of `deploy/postgres/` (OPS-11).
- Read replica far behind: point `DATABASE_READONLY_URL` at the primary until it catches up, if report freshness matters.

## Close

Every standby streaming again and lag under 60 seconds for 15 minutes.
