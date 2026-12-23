# Telemetry (OPS-09)

Collector configuration, dashboards as code and alert rules for calc-v2 (doc 20 §8). Each alert names its runbook.

| File | What it is |
| --- | --- |
| `collector.yaml` | OpenTelemetry Collector (contrib) configuration, profiles M and L |
| `alerts.yml` | alert rules in the Prometheus rule format, profiles M and L |
| `dashboards/calc-v2-overview.json` | the overview dashboard, Grafana JSON model |
| `metrics.tsv` | every metric the rules and the dashboard read, with its source |
| `runbooks/*.md` | one runbook per kind of alert; every alert's `runbook_url` points at one |
| `s-checks.sh` | profile S: uptime, backup-age and disk checks, sent to one channel |
| `telemetry.test.mjs` | the consistency check of all of the above, part of `npm run check` |

## What every profile has without this folder

Structured JSON logs on stdout with mobile, PAN and tokens masked, `/metrics` in Prometheus text on a private port, `/healthz` and `/readyz` (AP-15). Nothing leaves the host: external telemetry and error-reporting export is off by default in every profile (doc 20 §8, OQ-52).

## Profile S: one host

Run the three checks every 5 minutes from a systemd timer or cron:

```sh
deploy/telemetry/s-checks.sh /etc/calc-v2
```

- Uptime: `/readyz` through the edge. Backup age: `last-success` of `backup.sh` older than 26 hours. Disk: the Docker data, the backup folder or this checkout over 80%.
- One channel: put `ALERT_WEBHOOK_URL=` in `/etc/calc-v2/stack.env` to receive one JSON POST `{"text": "..."}` per failed run. Without it the findings go to stderr and the exit status is 1, for the timer to alert on.

## Profiles M and L: collector, rules, dashboard

Export needs all three: explicit enablement, an approved destination and redaction (doc 20 §8).

1. **Destination.** A self-hosted or managed metrics, log and trace store, approved for the data it receives. Security logs are kept at least one year, in India (doc 05 §11.1, doc 20 §1.8).
2. **Monitoring role.** The collector reads replication lag on the primary with a login that holds `pg_monitor` and no table grants (confirm: the name and that this role sits outside the four of doc 20 §5):

   ```sql
   create role calc_telemetry login password '<from the secret store>' in role pg_monitor;
   ```

3. **Collector.** One per app host, OpenTelemetry Collector contrib, a pinned release, with the host root mounted read-only at `/hostfs`, the Docker container logs and `BACKUP_DIR` mounted read-only, and the environment that the header of `collector.yaml` lists. `TELEMETRY_PG_STANDBYS` is the number of standbys and read replicas that stream from the primary (1 in M, 2 in L); the standby-missing alert compares the streaming count with it. The uptime check runs in this collector, so `CalcDown` also fires when no check result arrives (host or collector gone). Every pipeline redacts PAN, mobile numbers, 6-digit codes, bearer tokens and e-mail addresses before it exports, on top of the app's own masking.
4. **Rules.** Load `alerts.yml` into the ruler of the metrics store. Severity `page` goes to on-call (L) or the operations channel (M); `ticket` to the working-day queue. `runbook_url` is a path in this repository.
5. **Dashboard.** Import `dashboards/calc-v2-overview.json`; pick the metrics data source in its `Metrics` variable.

## Metrics not exported yet

`metrics.tsv` marks as `pending` the metrics doc 20 §8 names that AP-15 does not export yet: request latency per route group, oldest job age per queue group, job failures, the security events, open SSE streams, database pool in use and wait, PDF render time, provider latency and errors. Their rules and panels show no data until then, so the alerts on queue age, pool exhaustion and security events cannot fire yet. AP-15 does not serve `/metrics` on a port yet either. The restore-test panel reads `last-drill` in the backup folder, which `drill.sh` does not write yet.

## Changing this folder

A new rule or panel reads only catalogued metrics, and a new alert gets a runbook that names it; `telemetry.test.mjs` refuses anything else. The YAML files are kept in plain block style: the check reads them line by line.
