#!/usr/bin/env bash
# PgBouncer 1.26 in transaction mode (doc 20 §5): writes pgbouncer.ini and its userlist from the environment and runs it.
# `pgbouncer-start.sh --print` prints both files instead (deploy/db/db.test.mjs).
#   PGBOUNCER_PRIMARY_HOST   the database the web and worker write to (default DB_PRIMARY of db-topology.env, profile M)
#   PGBOUNCER_READONLY_HOST  the database reports read (default DB_STANDBY; the primary when there is none)
#   PGBOUNCER_APP_POOL       server connections for calc_app on the primary: the pooler limit of the budget
#   PGBOUNCER_READONLY_POOL  server connections for calc_readonly on the reports host
#   PGBOUNCER_MAX_CLIENT_CONN, CALC_APP_PASSWORD, CALC_READONLY_PASSWORD
# Safe in transaction mode: the actor settings are transaction-local and no code needs session state; pg-boss uses
# transaction-scoped locks and no LISTEN. The migrator, which takes a session lock, connects to PostgreSQL directly.
set -euo pipefail
PGBOUNCER_PRIMARY_HOST=${PGBOUNCER_PRIMARY_HOST:-${DB_PRIMARY:-}} PGBOUNCER_READONLY_HOST=${PGBOUNCER_READONLY_HOST:-${DB_STANDBY:-}}
: "${PGBOUNCER_PRIMARY_HOST:?}" "${PGBOUNCER_APP_POOL:?}" "${PGBOUNCER_READONLY_POOL:?}" "${CALC_APP_PASSWORD:?}" "${CALC_READONLY_PASSWORD:?}"
readonly_host=${PGBOUNCER_READONLY_HOST:-$PGBOUNCER_PRIMARY_HOST}
quote() { printf '"%s"' "${1//\"/\"\"}"; }
ini() {
  cat <<INI
[databases]
calc = host=$PGBOUNCER_PRIMARY_HOST port=${PGBOUNCER_PRIMARY_PORT:-5432} dbname=calc pool_size=$PGBOUNCER_APP_POOL max_db_connections=$PGBOUNCER_APP_POOL
calc_ro = host=$readonly_host port=${PGBOUNCER_READONLY_PORT:-5432} dbname=calc pool_size=$PGBOUNCER_READONLY_POOL max_db_connections=$PGBOUNCER_READONLY_POOL

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
unix_socket_dir =
pool_mode = transaction
max_prepared_statements = ${PGBOUNCER_MAX_PREPARED_STATEMENTS:-200}
max_client_conn = ${PGBOUNCER_MAX_CLIENT_CONN:-500}
default_pool_size = $PGBOUNCER_APP_POOL
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt
server_tls_sslmode = prefer
server_reset_query =
server_check_query = select 1
ignore_startup_parameters = extra_float_digits,options
log_connections = 0
log_disconnections = 0
INI
}
userlist() {
  printf '%s %s\n' "$(quote calc_app)" "$(quote "$CALC_APP_PASSWORD")" "$(quote calc_readonly)" "$(quote "$CALC_READONLY_PASSWORD")"
}
if [[ ${1:-} == --print ]]; then ini; echo "---"; userlist; exit 0; fi
umask 077
ini > /etc/pgbouncer/pgbouncer.ini
userlist > /etc/pgbouncer/userlist.txt
exec pgbouncer /etc/pgbouncer/pgbouncer.ini
