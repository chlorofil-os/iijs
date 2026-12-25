#!/usr/bin/env bash
# The checks of an installation on its host (doc 20 §8; profiles S, M and L): watch.sh <env-dir>. Silent and 0 when all
# is well; else one line per problem and exit 1, for a cron or timer that mails or posts the output. Every five minutes.
#   MAX_DISK=80 percent   MAX_BACKUP_HOURS=26   MIN_CERT_DAYS=14
set -uo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); export ENV_DIR; IMAGE_TAG=$(cat "$ENV_DIR/release" 2>/dev/null || echo none); export IMAGE_TAG
cd "$(dirname "$0")"
. db/lib.sh
set -a; . "$ENV_DIR/stack.env"; [[ ! -e $ENV_DIR/db-topology.env ]] || . "$ENV_DIR/db-topology.env"; set +a
profile=${DB_PROFILE:-s}
bad=0; say() { echo "calc-v2: $*"; bad=1; }
origin=$(sed -n 's/^PUBLIC_ORIGIN=//p' "$ENV_DIR/app.env"); name=$(sed -E 's#^https://##; s#:[0-9]+$##' <<<"$origin")
mapfile -t cfiles < <(compose_files . "$profile")
compose() { docker compose "${cfiles[@]}" "$@"; }

code=$(curl -sk -m 10 --retry 2 --retry-delay 3 --retry-all-errors --connect-to "$name::127.0.0.1:$HTTPS_PORT" -o /dev/null -w '%{http_code}' "$origin/readyz")
[[ $code == 200 ]] || say "the app does not answer (readyz: $code)"
# The database services of the profile: in M the primary and standby of db-topology.env, never a fenced node.
for service in edge web worker clamd pdfprep $(db_services "$ENV_DIR" "$profile"); do
  state=$(docker inspect -f '{{.State.Status}}{{with .State.Health}} {{.Status}}{{end}}' "$(compose ps -aq "$service" 2>/dev/null | head -1)" 2>/dev/null || echo missing)
  [[ $state == running || $state == "running healthy" || $state == "running starting" ]] || say "$service is $state"
done
[[ $profile != m || -n ${DB_STANDBY:-} ]] || say "profile M runs without a standby since a failover: rebuild one (deploy/README.md, Database)"

last=$(cat "$BACKUP_DIR/last-success" 2>/dev/null || echo 0); hours=$(( ($(date +%s) - last) / 3600 ))
if [[ $last == 0 ]]; then say "there is no backup yet"; elif (( hours > ${MAX_BACKUP_HOURS:-26} )); then say "the last good backup is $hours hours old"; fi

for path in "$BACKUP_DIR" "$(docker info -f '{{.DockerRootDir}}' 2>/dev/null)"; do
  used=$(df --output=pcent "$path" 2>/dev/null | tail -1 | tr -dc 0-9)
  [[ -z $used || $used -le ${MAX_DISK:-80} ]] || say "the disk of $path is $used% full"
done

primary=$(primary_service "$ENV_DIR" "$profile" 2>/dev/null) || say "no database node is the primary"
failed=$(compose exec -T -u postgres "${primary:-db}" psql -d calc -XAtc "select string_agg(name || ' ' || n, ', ') from (select name, count(*) n from pgboss.job where name like '%.dead' and state = 'created' and created_on > now() - interval '1 day' group by name) s" 2>/dev/null)
[[ -z $failed ]] || say "jobs that failed for good in the last day: $failed"

if [[ $(sed -n 's/^SITE_TLS=//p' "$ENV_DIR/edge.env") != internal ]]; then
  end=$(openssl s_client -connect "127.0.0.1:$HTTPS_PORT" -servername "$name" </dev/null 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [[ -z $end ]]; then say "the certificate cannot be read"
  elif (( ($(date -d "$end" +%s) - $(date +%s)) / 86400 < ${MIN_CERT_DAYS:-14} )); then say "the certificate ends on $end"; fi
fi
exit $bad
