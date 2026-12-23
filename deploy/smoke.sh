#!/usr/bin/env bash
# What a release must answer through the edge: the app, its settings, and a refusal without a session.
set -euo pipefail
. "$1/stack.env"
origin=$(sed -n 's/^PUBLIC_ORIGIN=//p' "$1/app.env"); name=$(sed -E 's#^https://##; s#:[0-9]+$##' <<<"$origin")
get() { curl -sk -m 10 --retry 8 --retry-delay 1 --retry-all-errors --connect-to "$name::127.0.0.1:$HTTPS_PORT" "$origin$1" "${@:2}"; }
code() { get "$1" -o /dev/null -w '%{http_code}'; }
[[ $(get / ) == *'id="root"'* ]] || { echo "smoke: no app page" >&2; exit 1; }
[[ $(get /api/v1/app-config) == *site_name* ]] || { echo "smoke: no app-config" >&2; exit 1; }
[[ $(code /api/v1/quotes) == 401 ]] || { echo "smoke: quotes are not guarded" >&2; exit 1; }
echo "smoke: ok"
