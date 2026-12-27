#!/usr/bin/env bash
# Moves the settings of an installation to the database of profile M or L (doc 20 §5): profile-setup.sh <env-dir> m|l
# From deploy/profiles/<profile>.db.env.example it adds each missing key to the file its section names (stack.env,
# db.env, pooler.env), makes the passwords it can (replication; the pooler takes the app's from migrate.env), writes
# db-topology.env (M), points app.env at the pooler and checks the connections budget. Keys already set are kept.
# The object storage keys of pgBackRest are the installation's: it lists the empty ones. It never starts anything.
set -euo pipefail
dir=${1:?env dir} profile=${2:?m or l}
[[ $profile == m || $profile == l ]] || { echo "profile-setup.sh: the profile is m or l" >&2; exit 2; }
dir=$(cd "$dir" && pwd); here=$(cd "$(dirname "$0")" && pwd)
for f in stack db migrate app; do [[ -s $dir/$f.env ]] || { echo "refused: $dir/$f.env is missing (deploy/init-env.sh first)" >&2; exit 1; }; done
current=$(sed -n 's/^DB_PROFILE=//p' "$dir/stack.env" | tail -1)
[[ -z $current || $current == s || $current == "$profile" ]] || { echo "refused: the installation is profile $current" >&2; exit 1; }
umask 077; touch "$dir/pooler.env"
value() { sed -n "s/^$2=//p" "$1" | tail -1; }
has() { grep -q "^$2=" "$1"; }
migrate_password() { value "$dir/migrate.env" "$1"; }
fill() {
  case $1 in
    REPLICATION_PASSWORD) openssl rand -hex 24 ;;
    CALC_APP_PASSWORD|CALC_READONLY_PASSWORD) migrate_password "$1" ;;
    *) echo "" ;;
  esac
}
section=stack empty=()
while IFS= read -r line; do
  case $line in
    "# stack.env"*) section=stack; continue ;; "# db.env"*) section=db; continue ;; "# pooler.env"*) section=pooler; continue ;;
    ""|"#"*) continue ;;
  esac
  key=${line%%=*} val=${line#*=} file=$dir/$section.env
  has "$file" "$key" && continue
  [[ -n $val ]] || val=$(fill "$key")
  printf '%s=%s\n' "$key" "$val" >> "$file"
  [[ -n $val ]] || empty+=("$section.env $key")
done < "$here/../profiles/$profile.db.env.example"
sed -i "s/^DB_PROFILE=.*/DB_PROFILE=$profile/" "$dir/stack.env"
if [[ $profile == m && ! -e $dir/db-topology.env ]]; then printf 'DB_PRIMARY=db\nDB_STANDBY=db2\n' > "$dir/db-topology.env"; fi
if [[ $profile == m ]]; then app_host=pgbouncer:6432 ro_host=pgbouncer:6432; else app_host=db:6432 ro_host=db:6433; fi
# The LISTEN connection of each process (TAR-04 tariff_change) bypasses PgBouncer, which does not deliver NOTIFY in
# transaction mode: M the primary (failover.sh repoints it), L HAProxy to the leader. Written once, from DATABASE_URL.
if ! grep -q '^DATABASE_LISTEN_URL=' "$dir/app.env"; then
  listen=$(sed -n -E "s#^DATABASE_URL=(postgresql://[^@]+@)[^/]+/calc\$#DATABASE_LISTEN_URL=\1db:5432/calc#p" "$dir/app.env")
  [[ -n $listen ]] && printf '%s\n' "$listen" >> "$dir/app.env"
fi
sed -i -E "s#^(DATABASE_URL=postgresql://[^@]+@)[^/]+/calc\$#\1$app_host/calc#; s#^(DATABASE_READONLY_URL=postgresql://[^@]+@)[^/]+/calc(_ro)?\$#\1$ro_host/calc_ro#" "$dir/app.env"
"$here/budget.sh" "$dir/app.env" "$dir/stack.env" "$dir/db.env" "$dir/pooler.env"
echo "profile $profile: app.env reads $app_host/calc and $ro_host/calc_ro; the migrator stays on db:5432."
for item in "${empty[@]}"; do echo "to fill in: $item"; done
