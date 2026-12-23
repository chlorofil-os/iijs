# Runbook: the app is down

Alert: `CalcDown` (M and L), or the uptime check of `s-checks.sh` (profile S). `/readyz` through the edge did not answer `2xx`, or no check result arrived at all (the check runs in the collector of the app hosts, so a lost host or a stopped collector reads as down).

## Check

1. From outside: `curl -sS -o /dev/null -w '%{http_code}\n' https://<host>/readyz`. A TLS or DNS error points at the edge; a `503` at the app's readiness.
2. No check result: is the host up, and is its collector running (`health_check` on 127.0.0.1:13133)? A stopped collector with the app answering is a monitoring fault; restart the collector.
3. Edge (Caddy in S, the load balancer in M and L): running, certificate valid (`certificate-expiry.md`).
4. App: `docker compose -p calc-v2 ps` in S; the `web` processes in M and L. `/readyz` fails when the database is unreachable, migrations are not at the expected version or a required driver is unreachable; the log says which check failed.
5. Database: `pg_isready`; disk full (`disk-usage.md`).

## Act

- After a release: redeploy the previous SHA.
- Migration version mismatch: run the `migrate` one-shot of the release, never a hand edit.
- Host lost (S): rebuild from image and restore; the procedure is the restore drill (deploy/README.md, doc 20 §10).

## Close

`/readyz` answers `2xx` through the edge for 10 minutes; run `deploy/smoke.sh <env-dir>` once.
