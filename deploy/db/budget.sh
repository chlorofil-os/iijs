#!/usr/bin/env bash
# OPS-11 connections budget (doc 20 §5): budget.sh <env-file>... reads the settings of an installation (app.env,
# stack.env, db.env, pooler.env, or a profile's examples; a later file wins) and checks
#   web pool × web processes + worker pool × workers ≤ pooler limit < PostgreSQL max_connections
# Every process holds DATABASE_POOL_MAX connections as calc_app, as many as calc_readonly, and JOBS_POOL_MAX for
# pg-boss (as calc_app). With a pooler (profiles M and L) the calc_app connections must fit PGBOUNCER_APP_POOL and the
# calc_readonly ones PGBOUNCER_READONLY_POOL; both limits and DIRECT_CONNECTIONS (migrator, backups, an operator, and
# the one LISTEN connection of each web and worker process, DATABASE_LISTEN_URL: TAR-04 tariff_change)
# stay under max_connections, because after a failover in M, or with the read replica down in L, both reach one node.
# Without a pooler (S) the processes' connections and the direct ones stay under max_connections.
# Exits 1 and names each broken rule.
set -uo pipefail
# The pg-boss pool of each process: POOL_MAX of apps/api/src/platform/jobs/index.ts (a test keeps them equal).
JOBS_POOL_MAX=4
[[ $# -gt 0 ]] || { echo "usage: budget.sh <env-file>..." >&2; exit 2; }
declare -A env
for file in "$@"; do
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line#"${line%%[![:space:]]*}"}
    [[ -z $line || $line == \#* || $line != *=* ]] && continue
    env[${line%%=*}]=${line#*=}
  done < "$file"
done
problems=()
num() {
  local value=${env[$1]:-${2:-}}
  if [[ $value =~ ^[1-9][0-9]*$ ]]; then echo "$value"; else echo "bad:$1:${value:-missing}"; fi
}
pool=$(num DATABASE_POOL_MAX); web=$(num WEB_PROCESSES); workers=$(num WORKER_PROCESSES)
max=$(num POSTGRES_MAX_CONNECTIONS 100); direct=$(num DIRECT_CONNECTIONS)
for pair in "DATABASE_POOL_MAX:$pool" "WEB_PROCESSES:$web" "WORKER_PROCESSES:$workers" "POSTGRES_MAX_CONNECTIONS:$max" "DIRECT_CONNECTIONS:$direct"; do
  [[ ${pair#*:} == bad:* ]] && problems+=("${pair%%:*} must be a whole number above zero (is ${pair##*:})")
done
n() { [[ $1 == bad:* ]] && echo 0 || echo "$1"; }
pool=$(n "$pool") web=$(n "$web") workers=$(n "$workers") max=$(n "$max") direct=$(n "$direct")
processes=$((web + workers)); app=$((processes * (pool + JOBS_POOL_MAX))); readonly_=$((processes * pool))
echo "processes $processes: calc_app $app (pool $pool + pg-boss $JOBS_POOL_MAX each), calc_readonly $readonly_"
if [[ ${env[DB_PROFILE]:-s} != s ]]; then
  app_pool=$(num PGBOUNCER_APP_POOL) ro_pool=$(num PGBOUNCER_READONLY_POOL) clients=$(num PGBOUNCER_MAX_CLIENT_CONN 500)
  for pair in "PGBOUNCER_APP_POOL:$app_pool" "PGBOUNCER_READONLY_POOL:$ro_pool" "PGBOUNCER_MAX_CLIENT_CONN:$clients"; do
    [[ ${pair#*:} == bad:* ]] && problems+=("${pair%%:*} must be a whole number above zero (is ${pair##*:})")
  done
  app_pool=$(n "$app_pool") ro_pool=$(n "$ro_pool") clients=$(n "$clients")
  echo "pooler: calc_app $app_pool, calc_readonly $ro_pool, direct $direct, max_connections $max"
  ((app <= app_pool)) || problems+=("calc_app needs $app connections, more than the pooler limit PGBOUNCER_APP_POOL=$app_pool")
  ((readonly_ <= ro_pool)) || problems+=("calc_readonly needs $readonly_ connections, more than PGBOUNCER_READONLY_POOL=$ro_pool")
  ((app_pool + ro_pool + direct < max)) || problems+=("the pooler limits and the direct connections ($((app_pool + ro_pool + direct))) must stay under max_connections=$max")
  ((app + readonly_ <= clients)) || problems+=("the processes open $((app + readonly_)) client connections, more than PGBOUNCER_MAX_CLIENT_CONN=$clients")
else
  echo "no pooler: direct $direct, max_connections $max"
  ((app + readonly_ + direct < max)) || problems+=("the processes and the direct connections ($((app + readonly_ + direct))) must stay under max_connections=$max")
fi
for problem in "${problems[@]}"; do echo "budget: $problem" >&2; done
if [[ ${#problems[@]} == 0 ]]; then echo "budget: ok"; else echo "budget: BROKEN"; exit 1; fi
