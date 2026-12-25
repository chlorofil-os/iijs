# OPS-12 release history of an installation (doc 20 §9), sourced by deploy.sh and rollback.sh.
# <env-dir>/release holds the commit running now; <env-dir>/releases one line per release, oldest first:
# "<commit> <UTC time> <deploy|rollback> <api digest> <api-render digest>", the digests being the verified images that
# ran (lib/images.sh). A line from before signed images has no digests. deploy/release.test.mjs tests these functions.

# record_release <env-dir> <commit> <how> [<api digest> <api-render digest>]: the commit is the one running now.
record_release() {
  printf '%s\n' "$2" > "$1/release"
  printf '%s %s %s%s\n' "$2" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$3" "${4:+ $4 ${5:?render digest}}" >> "$1/releases"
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

# release_digests <env-dir> <commit>: "<api digest> <api-render digest>" of the newest release of the commit that
# recorded them; fails when none did. A rollback pulls and verifies exactly these, never what a tag points to now.
release_digests() {
  [[ -s $1/releases ]] || return 1
  # A digest is "sha256:" and 64 hex digits (counted with length(): not every awk knows {64}).
  awk -v commit="$2" 'function digest(d) { return length(d) == 71 && d ~ /^sha256:[0-9a-f]+$/ }
    $1 == commit && digest($4) && digest($5) { digests = $4 " " $5 } END { if (digests == "") exit 1; print digests }' "$1/releases"
}
