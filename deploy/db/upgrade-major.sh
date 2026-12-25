#!/usr/bin/env bash
# Moves the database of a profile S installation from PostgreSQL 16 to 18 (doc 20 §5): upgrade-major.sh <env-dir> [--dry-run]
# The 18 image refuses a volume that still holds the 16 cluster (deploy/db/lib.sh check_layout); this is the way past it:
#   1. stops web, worker and db; counts the rows of every table and dumps the cluster with a PostgreSQL 16 server
#   2. moves the 16 cluster aside inside its volume (16-old/), so it can be put back by hand
#   3. starts PostgreSQL 18 on the empty volume and loads the dump; the row counts must be the same as before
#   4. moves the pgBackRest stanza to 18 (stanza-upgrade) and takes a full backup
# Then deploy.sh starts the app. Remove 16-old/ once a restore drill on 18 has passed. Downtime: the dump and the load.
set -euo pipefail
usage() { echo "usage: upgrade-major.sh <env-dir> [--dry-run]" >&2; exit 2; }
[[ $# -ge 1 && -d $1 ]] || usage
ENV_DIR=$(cd "$1" && pwd); export ENV_DIR; dry=no
[[ ${2:-} == "" ]] || { [[ $2 == --dry-run ]] && dry=yes || usage; }
here=$(cd "$(dirname "$0")" && pwd); deploy=$(dirname "$here")
. "$here/lib.sh"
set -a; . "$ENV_DIR/stack.env"; . "$ENV_DIR/db.env"; set +a
[[ ${DB_PROFILE:-s} == s ]] || { echo "refused: upgrade-major.sh moves profile S; M and L are built on 18 (doc 20 §5)" >&2; exit 1; }
IMAGE_TAG=${IMAGE_TAG:-$(cat "$ENV_DIR/release" 2>/dev/null || echo none)}; export IMAGE_TAG
compose() { docker compose -f "$deploy/compose.yml" "$@"; }
run() { if [[ $dry == yes ]]; then printf '+ %s\n' "$*"; else "$@"; fi; }
volume=${STACK_NAME:-calc-v2}_pgdata old=${STACK_NAME:-calc-v2}-pg16 dump=$ENV_DIR/upgrade-16-to-18.sql
counts="select format('select %L, count(*) from %I.%I', schemaname||'.'||relname, schemaname, relname) from pg_stat_user_tables
  where schemaname in ('iam','catalog','tariff','quotes','partners','policies','commission','platform','workspace','reporting') order by 1 \\gexec"

echo "1. stop the app and dump PostgreSQL 16 from $volume"
run compose stop web worker db
run docker run -d --name "$old" -v "$volume:/var/lib/postgresql/data" -e POSTGRES_PASSWORD postgres:16 -c archive_mode=off
if [[ $dry == no ]]; then
  for _ in $(seq 60); do docker exec "$old" pg_isready -q -U postgres && break; sleep 1; done
  docker exec -i "$old" psql -U postgres -d calc -XAt <<<"$counts" > "$ENV_DIR/upgrade-counts-16"
  (umask 077; docker exec "$old" pg_dumpall -U postgres > "$dump")
  docker rm -f "$old" >/dev/null
fi
echo "2. move the 16 cluster aside to 16-old/ in $volume"
run docker run --rm -v "$volume:/v" --entrypoint sh postgres:18-trixie -c \
  'cd /v && mkdir 16-old && find . -mindepth 1 -maxdepth 1 ! -name 16-old -exec mv {} 16-old/ \;'
echo "3. start PostgreSQL 18 and load the dump"
run compose up -d --wait db
if [[ $dry == no ]]; then
  # The dump creates roles and the database the new cluster already has; those statements fail, and nothing else may.
  compose exec -T -u postgres db psql -d postgres -X -q < "$dump" 2> "$ENV_DIR/upgrade-load.log" || true
  compose exec -T -u postgres db psql -d calc -XAt <<<"$counts" > "$ENV_DIR/upgrade-counts-18"
  diff "$ENV_DIR/upgrade-counts-16" "$ENV_DIR/upgrade-counts-18" \
    || { echo "FAILED: the row counts differ (above; load log $ENV_DIR/upgrade-load.log); 16-old/ is untouched" >&2; exit 1; }
fi
echo "4. pgBackRest on 18"
run compose exec -T -u postgres db pgbackrest --stanza=calc stanza-upgrade
run compose exec -T -u postgres db pgbackrest --stanza=calc --type=full backup
echo "upgraded to PostgreSQL 18. Next: deploy/deploy.sh $ENV_DIR, then deploy/backup/drill.sh; then remove 16-old/ and $dump."
