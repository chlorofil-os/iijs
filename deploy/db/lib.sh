# OPS-11 database helpers (doc 20 §5), sourced by the start scripts of the db image and by failover.sh.
# They only read files and the environment, so deploy/db/db.test.mjs runs them in a scratch folder.

# check_layout <base>: refuses a data folder the PostgreSQL 18 image must not start on.
#  - a PostgreSQL 16 cluster in the folder's root (the volume mounted at .../data before 18): upgrade it first
#  - a node fenced by a failover: it was a primary and must not accept writes again; rebuild it as a standby
check_layout() {
  local base=$1
  if [[ -e $base/PG_VERSION && ! -e $base/18/docker/PG_VERSION ]]; then
    echo "refused: $base holds a PostgreSQL $(cat "$base/PG_VERSION") cluster; run deploy/db/upgrade-major.sh first" >&2; return 1
  fi
  if [[ -e $base/FENCED ]]; then
    echo "refused: this node was fenced by a failover ($(cat "$base/FENCED")); rebuild it as a standby (deploy/README.md)" >&2; return 1
  fi
}

# db_role <node> <primary>: "primary" when this node is the primary of the topology, else "standby".
db_role() {
  [[ ${1:?node} == "${2:?primary}" ]] && echo primary || echo standby
}

# slot_name <node>: the physical replication slot a standby streams from.
slot_name() {
  printf 'standby_%s\n' "${1//[^a-z0-9]/_}"
}

# topology_value <env-dir> <key> [default]: a key of <env-dir>/db-topology.env.
topology_value() {
  local value
  value=$(sed -n "s/^$2=//p" "$1/db-topology.env" 2>/dev/null | tail -1 || true)
  printf '%s\n' "${value:-${3:-}}"
}

# compose_files <deploy-dir> <profile>: the compose files of a profile (DB_PROFILE in stack.env; S when unset).
compose_files() {
  local files=(-f "$1/compose.yml")
  case ${2:-s} in
    s) ;;
    m|l) files+=(-f "$1/compose.$2.yml") ;;
    *) echo "unknown DB_PROFILE $2 (s, m or l)" >&2; return 1 ;;
  esac
  printf '%s\n' "${files[@]}"
}

# other_node <primary>: the second node of profile M.
other_node() {
  case $1 in db) echo db2 ;; db2) echo db ;; *) echo "not a node of profile M: $1" >&2; return 1 ;; esac
}

# primary_service <env-dir> <profile>: the compose service that is the primary now. S: db. M: DB_PRIMARY of
# db-topology.env. L: the Patroni node not in recovery, asked through the caller's `compose` function.
primary_service() {
  case ${2:-s} in
    s) echo db ;;
    m) topology_value "$1" DB_PRIMARY db ;;
    l)
      local node
      for node in patroni1 patroni2 patroni3; do
        if [[ $(compose exec -T -u postgres "$node" psql -d postgres -XAtc "select not pg_is_in_recovery()" 2>/dev/null) == t ]]; then
          echo "$node"; return 0
        fi
      done
      echo "no Patroni node leads" >&2; return 1 ;;
  esac
}

# db_services <env-dir> <profile>: the database services a release brings up before the migration. S: db. M: the
# primary and the standby of db-topology.env (a fenced node is in neither) and PgBouncer. L: etcd, Patroni, PgBouncer
# and HAProxy (`db`).
db_services() {
  case ${2:-s} in
    s) echo db ;;
    m) local standby; standby=$(topology_value "$1" DB_STANDBY "")
       echo "$(topology_value "$1" DB_PRIMARY db)${standby:+ $standby} pgbouncer" ;;
    l) echo "etcd1 etcd2 etcd3 patroni1 patroni2 patroni3 pgbouncer1 pgbouncer2 pgbouncer3 db" ;;
    *) echo "unknown profile ${2}" >&2; return 1 ;;
  esac
}

# check_budget <deploy-dir> <env-dir> <profile>: the connections budget (budget.sh) over the profile's defaults and
# the installation's settings, which win. Exits non-zero when a rule is broken.
check_budget() {
  local files=("$1/profiles/${3:-s}.db.env.example") name
  for name in app stack db pooler; do [[ ! -e $2/$name.env ]] || files+=("$2/$name.env"); done
  bash "$1/db/budget.sh" "${files[@]}"
}
