# Runbook: queue age over the limit

Alerts: `CalcQueueAgeDefault` (oldest job of group `default` over 5 minutes), `CalcQueueAgeRender` (group `render` over 15 minutes). Queue groups: doc 20 §3.

## Check

1. Are the `worker` processes up and serving the group (`WORKER_QUEUES`)? `docker compose -p calc-v2 ps worker` in profile S.
2. Queue depth per queue (dashboard): one queue growing, or all?
3. Worker logs: a handler failing and retrying, a provider timing out, Chromium failing to start (render).
4. `clamd` health for the `scan` group; it needs about 1.5 GB of memory.

## Act

- Workers down: start them; pg-boss picks up where it stopped. Jobs are idempotent (doc 20 §3).
- Backlog at normal load: add a `worker`, or split `render` or `bulk` into its own pool (doc 20 §11).
- A provider outage: work queues by design (doc 20 §1.7); confirm quoting and booking still work and wait, or switch the channel.

## Close

Oldest job age back under the limit. If the backlog was load, record it for sizing.
