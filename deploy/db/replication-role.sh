#!/usr/bin/env bash
# The replication role on a primary that existed before profile M (a new cluster makes it at its first start):
# replication-role.sh <env-dir>. Creates or updates `replicator` with REPLICATION_PASSWORD of db.env; repeatable.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); export ENV_DIR
here=$(cd "$(dirname "$0")" && pwd); . "$here/lib.sh"
set -a; . "$ENV_DIR/stack.env"; . "$ENV_DIR/db.env"; [[ ! -e $ENV_DIR/db-topology.env ]] || . "$ENV_DIR/db-topology.env"; set +a
IMAGE_TAG=${IMAGE_TAG:-$(cat "$ENV_DIR/release")}; export IMAGE_TAG
: "${REPLICATION_PASSWORD:?db.env has no REPLICATION_PASSWORD (profile-setup.sh)}"
mapfile -t files < <(compose_files "$(dirname "$here")" "${DB_PROFILE:-s}")
docker compose "${files[@]}" exec -T -u postgres "${DB_PRIMARY:-db}" psql -d postgres -v ON_ERROR_STOP=1 -v pw="$REPLICATION_PASSWORD" <<'SQL'
select case when exists (select 1 from pg_roles where rolname = 'replicator')
  then format('alter role replicator with replication login password %L', :'pw')
  else format('create role replicator with replication login password %L', :'pw') end \gexec
SQL
echo "replicator ready on ${DB_PRIMARY:-db}; restart it once so its pg_hba.conf takes the replication line"
