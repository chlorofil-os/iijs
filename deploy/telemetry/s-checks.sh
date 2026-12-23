#!/usr/bin/env bash
# OPS-09, profile S (doc 20 §8): the uptime check, the backup-age check and the disk check, sent to one channel.
# Run every 5 minutes from a systemd timer or cron: s-checks.sh <env-dir>
#
# The channel: ALERT_WEBHOOK_URL in stack.env receives one JSON POST {"text": "..."} per failed run (confirm:
# the payload shape suits the chosen chat or paging service). Without it the findings go to stderr and the
# exit status is 1, for the timer to alert on, as with backup.sh. Each finding names its runbook.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd)
set -a; . "$ENV_DIR/stack.env"; set +a
cd "$(dirname "$0")"
runbooks=$(pwd)/runbooks
findings=()

# Uptime: /readyz through the edge, as smoke.sh reaches it.
origin=$(sed -n 's/^PUBLIC_ORIGIN=//p' "$ENV_DIR/app.env"); name=$(sed -E 's#^https://##; s#:[0-9]+$##' <<<"$origin")
status=$(curl -sk -m 10 -o /dev/null -w '%{http_code}' --connect-to "$name::127.0.0.1:${HTTPS_PORT:-443}" "$origin/readyz" || true)
[[ $status == 2* ]] || findings+=("uptime: /readyz answered '${status:-nothing}' (runbook $runbooks/uptime.md)")

# Backup age: last-success is written by backup.sh after a good run; older than 26 hours is an alert.
marker="${BACKUP_DIR:?}/last-success"
if [[ -r $marker && $(cat "$marker") =~ ^[0-9]+$ ]]; then
  age=$(( $(date -u +%s) - $(cat "$marker") ))
  (( age <= 26 * 3600 )) || findings+=("backup: the last good backup is $(( age / 3600 )) hours old (runbook $runbooks/backup-age.md)")
else
  findings+=("backup: no readable time in $marker (runbook $runbooks/backup-age.md)")
fi

# Disk: every filesystem holding the Docker data, the backups or this folder, over 80% in use.
docker_root=$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)
while read -r use mount; do
  (( ${use%\%} <= 80 )) || findings+=("disk: $mount is $use full (runbook $runbooks/disk-usage.md)")
done < <(df -P "$docker_root" "$BACKUP_DIR" . 2>/dev/null | awk 'NR > 1 { print $5, $6 }' | sort -u)

(( ${#findings[@]} == 0 )) && exit 0
text="calc-v2 ${STACK_NAME:-calc-v2} on $(hostname): $(printf '%s; ' "${findings[@]}")"
printf '%s\n' "${findings[@]}" >&2
if [[ -n ${ALERT_WEBHOOK_URL:-} ]]; then
  body=$(printf '%s' "$text" | sed 's/\\/\\\\/g; s/"/\\"/g')
  curl -sS -m 10 -H 'Content-Type: application/json' --data-binary "{\"text\":\"$body\"}" "$ALERT_WEBHOOK_URL" >/dev/null ||
    echo "s-checks: the alert channel did not accept the message" >&2
fi
exit 1
