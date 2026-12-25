#!/usr/bin/env bash
# Goes back to an earlier release on this host: rollback.sh <env-dir> [commit]  (doc 20 §9: rollback is redeploying
# the previous commit). Without a commit, the newest release before the one running now. Only a commit released here
# before is taken, and only once cosign has verified its images again: the digests recorded when it was released, or
# for a release from before signed images, the signed digest of its tag (lib/images.sh). No migration runs:
# migrations only go forward and every release keeps the one before it working on the new schema, so the database
# stays as it is and nothing in it is undone.
set -euo pipefail
ENV_DIR=$(cd "${1:?env dir}" && pwd); export ENV_DIR
cd "$(dirname "$0")"
. lib/releases.sh
. lib/images.sh
. db/lib.sh
root=$(git rev-parse --show-toplevel)
current=$(cat "$ENV_DIR/release" 2>/dev/null || true)
if [[ -n ${2:-} ]]; then
  target=$(git -C "$root" rev-parse --verify "$2^{commit}")
else
  target=$(previous_release "$ENV_DIR") || { echo "refused: no earlier release in $ENV_DIR/releases" >&2; exit 1; }
fi
was_released "$ENV_DIR" "$target" || { echo "refused: ${target:0:12} was never released here" >&2; exit 1; }
[[ $target != "$current" ]] || { echo "refused: ${target:0:12} is running now" >&2; exit 1; }
set -a; . "$ENV_DIR/stack.env"; [[ ! -e $ENV_DIR/db-topology.env ]] || . "$ENV_DIR/db-topology.env"; set +a
need_registry; need_public_key
mapfile -t cfiles < <(compose_files . "${DB_PROFILE:-s}")
compose() { docker compose "${cfiles[@]}" "$@"; }
IMAGE_TAG=$target; export IMAGE_TAG

recorded=$(release_digests "$ENV_DIR" "$target" || true)
digests=$(pull_release "$target" $recorded) || { echo "FAILED: ${target:0:12} has no verified image; nothing was changed" >&2; exit 1; }
check_budget . "$ENV_DIR" "${DB_PROFILE:-s}" >/dev/null || { echo "FAILED: the connections budget is broken (deploy/db/budget.sh); nothing was changed" >&2; exit 1; }
if compose up -d --wait --wait-timeout 90 worker && compose up -d --wait --wait-timeout 90 web edge && ./smoke.sh "$ENV_DIR"; then
  record_release "$ENV_DIR" "$IMAGE_TAG" rollback $digests; echo "rolled back to ${IMAGE_TAG:0:12}"; exit 0
fi
compose logs --tail 20 web worker >&2 || true
if [[ -n $current ]]; then
  if running=$(release_digests "$ENV_DIR" "$current") && ! release_is_local "$current" $running; then
    echo "not healthy, and ${current:0:12} is no longer the verified image here: run deploy.sh $current" >&2
  else
    echo "not healthy: going back to ${current:0:12}" >&2
    IMAGE_TAG=$current compose up -d --wait --wait-timeout 90 worker web
  fi
fi
echo "FAILED: ${target:0:12} was not started" >&2; exit 1
