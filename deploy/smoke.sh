#!/usr/bin/env bash
# What a release must answer (doc 20 §9): through the edge, the app, its settings and a refusal without a session;
# in the web container, one calculation against golden vector G1 (doc 10) on this installation's tariff.
# smoke.sh <env-dir>; deploy.sh and rollback.sh set IMAGE_TAG, else it is the release running now.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); export ENV_DIR
here=$(cd "$(dirname "$0")" && pwd)
. "$here/db/lib.sh"
set -a; . "$ENV_DIR/stack.env"; [[ ! -e $ENV_DIR/db-topology.env ]] || . "$ENV_DIR/db-topology.env"; set +a
# The compose files of the profile (doc 20 §5): in M and L, web runs beside the database services of the overlay.
mapfile -t cfiles < <(compose_files "$here" "${DB_PROFILE:-s}")
IMAGE_TAG=${IMAGE_TAG:-$(cat "$ENV_DIR/release")}; export IMAGE_TAG
origin=$(sed -n 's/^PUBLIC_ORIGIN=//p' "$ENV_DIR/app.env"); name=$(sed -E 's#^https://##; s#:[0-9]+$##' <<<"$origin")
get() { curl -sk -m 10 --retry 8 --retry-delay 1 --retry-all-errors --connect-to "$name::127.0.0.1:$HTTPS_PORT" "$origin$1" "${@:2}"; }
code() { get "$1" -o /dev/null -w '%{http_code}'; }
[[ $(get / ) == *'id="root"'* ]] || { echo "smoke: no app page" >&2; exit 1; }
[[ $(get /api/v1/app-config) == *site_name* ]] || { echo "smoke: no app-config" >&2; exit 1; }
[[ $(code /api/v1/quotes) == 401 ]] || { echo "smoke: quotes are not guarded" >&2; exit 1; }
web() { docker compose "${cfiles[@]}" exec -T web "$@"; }
# A release from before the golden check has no smoke-calc; a rollback to it still gets the edge checks.
if web test -e apps/api/dist/smoke-calc.mjs; then
  web node apps/api/dist/smoke-calc.mjs >&2 || { echo "smoke: the golden calculation failed" >&2; exit 1; }
else
  echo "smoke: this release has no golden calculation check" >&2
fi
echo "smoke: ok"
