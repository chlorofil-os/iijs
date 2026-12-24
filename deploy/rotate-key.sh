#!/usr/bin/env bash
# Adds a new version of the key that protects PAN, bank accounts and sign-in secrets, and makes it the active one:
# rotate-key.sh <env-dir>. What was written before stays readable with its own version, so no version is ever removed.
# The app restarts. If it does not come up healthy the former key file and setting are put back.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); IMAGE_TAG=$(cat "$ENV_DIR/release"); export ENV_DIR IMAGE_TAG
cd "$(dirname "$0")"
set -a; . "$ENV_DIR/stack.env"; set +a
old=$(sed -n 's/^KEY_ACTIVE_VERSION=//p' "$ENV_DIR/app.env"); new=$((old + 1)); stamp=$(date -u +%Y%m%dT%H%M%SZ)
! grep -q "\"$new\":" "$ENV_DIR/kek.json" || { echo "refused: version $new exists already" >&2; exit 1; }
umask 077
cp -p "$ENV_DIR/kek.json" "$ENV_DIR/kek.json.$stamp"; cp -p "$ENV_DIR/app.env" "$ENV_DIR/app.env.$stamp"
owner=$(stat -c %u:%g "$ENV_DIR/kek.json")
sed -E "s#\}[[:space:]]*\$#,\"$new\":\"$(openssl rand -base64 32)\"}#" "$ENV_DIR/kek.json" > "$ENV_DIR/kek.json.new"
sed "s/^KEY_ACTIVE_VERSION=.*/KEY_ACTIVE_VERSION=$new/" "$ENV_DIR/app.env" > "$ENV_DIR/app.env.new"
chmod 400 "$ENV_DIR/kek.json.new"; [[ $(id -u) != 0 ]] || chown "$owner" "$ENV_DIR/kek.json.new"
mv -f "$ENV_DIR/kek.json.new" "$ENV_DIR/kek.json"; mv -f "$ENV_DIR/app.env.new" "$ENV_DIR/app.env"
restart() { docker compose -f compose.yml up -d --force-recreate --wait --wait-timeout 90 web worker; }
readable() { docker compose -f compose.yml exec -T "$1" node -e "process.exit(Buffer.from(JSON.parse(require('fs').readFileSync('/run/keys/kek.json'))['$new'] ?? '', 'base64').length === 32 ? 0 : 1)"; }
if restart && readable web && readable worker && ./smoke.sh "$ENV_DIR"; then
  rm -f "$ENV_DIR/app.env.$stamp" "$ENV_DIR/kek.json.$stamp"
  echo "key version $new is active. Copy kek.json to the safe place now: without it nothing written from today can be read."; exit 0
fi
mv -f "$ENV_DIR/kek.json.$stamp" "$ENV_DIR/kek.json"; mv -f "$ENV_DIR/app.env.$stamp" "$ENV_DIR/app.env"; restart || true
echo "FAILED: version $old is active again" >&2; exit 1
