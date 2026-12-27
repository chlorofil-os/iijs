#!/usr/bin/env bash
# Manual failover of profile M (doc 20 §5): failover.sh <env-dir> [--dry-run] [--yes]
# Fences the primary first (stopped, and marked so it refuses to start), then promotes the standby, writes the new
# topology (db-topology.env), points the migrator at the new primary and restarts PgBouncer on it. In that order, two
# primaries never take writes at once. --dry-run prints every step and changes nothing; without --yes nothing runs.
# After it: rebuild the old primary as the new standby (deploy/README.md, "Database: failover").
# The UNLOGGED tables (iam.throttles, iam.oauth_states) start empty on the new primary: rate-limit counters restart
# and a sign-in with Google or Microsoft in progress is repeated (doc 20 §5, accepted).
set -euo pipefail
usage() { echo "usage: failover.sh <env-dir> [--dry-run] [--yes]" >&2; exit 2; }
[[ $# -ge 1 ]] || usage
ENV_DIR=$1; shift; dry=no yes=no
for arg in "$@"; do case $arg in --dry-run) dry=yes ;; --yes) yes=yes ;; *) usage ;; esac; done
[[ -d $ENV_DIR ]] || { echo "no env dir $ENV_DIR" >&2; exit 2; }
ENV_DIR=$(cd "$ENV_DIR" && pwd); export ENV_DIR
here=$(cd "$(dirname "$0")" && pwd); deploy=$(dirname "$here")
. "$here/lib.sh"
set -a; . "$ENV_DIR/stack.env"; [[ ! -e $ENV_DIR/db-topology.env ]] || . "$ENV_DIR/db-topology.env"; set +a
[[ ${DB_PROFILE:-s} == m ]] || { echo "refused: failover.sh is for profile M; L fails over by itself (Patroni), S has no standby" >&2; exit 1; }
IMAGE_TAG=${IMAGE_TAG:-$(cat "$ENV_DIR/release" 2>/dev/null || echo none)}; export IMAGE_TAG
mapfile -t files < <(compose_files "$deploy" m)
compose() { docker compose "${files[@]}" "$@"; }
run() { if [[ $dry == yes ]]; then printf '+ %s\n' "$*"; else "$@"; fi; }
sql() { compose exec -T -u postgres "$1" psql -d postgres -XAtc "$2"; }

primary=$(topology_value "$ENV_DIR" DB_PRIMARY db); standby=$(other_node "$primary")
echo "primary: $primary, standby: $standby"
[[ $(sql "$standby" "select pg_is_in_recovery()" 2>/dev/null || true) == t ]] \
  || { echo "refused: $standby is not a running standby; nothing to promote" >&2; exit 1; }
echo "standby replay: $(sql "$standby" "select coalesce(round(extract(epoch from now() - pg_last_xact_replay_timestamp()))::text || ' s behind the last commit it saw', 'no transaction replayed yet')")"
if [[ $(sql "$primary" "select 1" 2>/dev/null || true) == 1 ]]; then
  echo "warning: $primary still answers; it is fenced now, and what it wrote after the standby's last replay stays on it" >&2
fi
[[ $dry == yes || $yes == yes ]] || { echo "refused: give --yes to fail over (or --dry-run to see the steps)" >&2; exit 1; }

echo "1. fence $primary"
run compose stop -t 30 "$primary"
run compose run --rm --no-deps -T --entrypoint sh "$primary" -c "date -u +'fenced %Y-%m-%dT%H:%M:%SZ by failover.sh' > /var/lib/postgresql/FENCED"
echo "2. promote $standby"
if [[ $dry == yes ]]; then run sql "$standby" "select pg_promote(true, 60)"
else [[ $(sql "$standby" "select pg_promote(true, 60)") == t ]] || { echo "FAILED: $standby did not promote; $primary stays fenced" >&2; exit 1; }
fi
echo "3. topology: $standby is the primary, no standby"
topology="DB_PRIMARY=$standby
DB_STANDBY=
DB_FENCED=$primary"
if [[ $dry == yes ]]; then printf '+ write %s/db-topology.env:\n%s\n' "$ENV_DIR" "$topology"
else printf '%s\n' "$topology" > "$ENV_DIR/db-topology.env.part" && mv "$ENV_DIR/db-topology.env.part" "$ENV_DIR/db-topology.env"
fi
run sed -i "s#@$primary:5432/#@$standby:5432/#" "$ENV_DIR/migrate.env"
# The LISTEN connection of web and worker (TAR-04 tariff_change) reaches the primary directly; it is read at boot.
listen_moved=no
if [[ -f $ENV_DIR/app.env ]] && grep -q "^DATABASE_LISTEN_URL=.*@$primary:5432/" "$ENV_DIR/app.env"; then
  run sed -i "s#^\(DATABASE_LISTEN_URL=.*\)@$primary:5432/#\1@$standby:5432/#" "$ENV_DIR/app.env"
  listen_moved=yes
fi
export DB_PRIMARY=$standby DB_STANDBY=
echo "4. PgBouncer on $standby"
run compose up -d --force-recreate --no-deps pgbouncer
if [[ $listen_moved == yes ]]; then
  echo "5. web and worker, to LISTEN on $standby"
  run compose up -d --force-recreate --no-deps web worker
fi
if [[ $dry == no ]]; then
  [[ $(sql "$standby" "select pg_is_in_recovery()") == f ]] || { echo "FAILED: $standby is still in recovery" >&2; exit 1; }
fi
echo "failed over to $standby. Next: rebuild $primary as the standby (deploy/README.md), then take a full backup."
