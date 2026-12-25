# OPS-12 release history of an installation (doc 20 §9), sourced by deploy.sh and rollback.sh.
# <env-dir>/release holds the commit running now; <env-dir>/releases one line per release, oldest first:
# "<commit> <UTC time> <deploy|rollback>". deploy/release.test.mjs tests the history functions; build_images alone uses Docker.

# record_release <env-dir> <commit> <how>: the commit is the one running now.
record_release() {
  printf '%s\n' "$2" > "$1/release"
  printf '%s %s %s\n' "$2" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$3" >> "$1/releases"
}

# previous_release <env-dir>: the release that ran before the one running now was first released; fails when there is
# none. Going back from C to B and then once more reaches A, never C again (A B C B in the history).
previous_release() {
  local current
  current=$(cat "$1/release" 2>/dev/null || true)
  [[ -s $1/releases ]] || return 1
  awk -v current="$current" 'NF == 0 { next } $1 == current { exit } { last = $1 } END { if (last == "") exit 1; print last }' "$1/releases"
}

# was_released <env-dir> <commit>: true when the commit ran here before; a rollback goes only to such a commit.
was_released() {
  [[ -s $1/releases ]] && cut -d' ' -f1 "$1/releases" | grep -qx -- "$2"
}

# build_images <repo-root>: the two app images of $IMAGE_TAG, built from the commit when this host lacks them.
build_images() {
  local name target
  for pair in calc-v2-api:api calc-v2-api-render:api-render; do
    name=${pair%%:*}; target=${pair##*:}
    docker image inspect "$name:$IMAGE_TAG" >/dev/null 2>&1 || git -C "$1" archive "$IMAGE_TAG" | docker build -q --target "$target" -t "$name:$IMAGE_TAG" -
  done
}
