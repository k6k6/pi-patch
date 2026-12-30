#!/usr/bin/env bash
# Merge upstream into the personal branch without committing or rewriting history.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$(git rev-parse --show-toplevel)
cd "$ROOT"

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

[[ $# -eq 0 ]] || fail "Usage: bash personal/sync.sh"
[[ "$(git branch --show-current)" == "personal/main" ]] || fail "Run this script on personal/main."
[[ -z "$(git status --porcelain)" ]] || fail "Working tree is dirty; commit your changes before syncing."

TEMP=$(mktemp -d "${TMPDIR:-/tmp}/pi-personal-sync.XXXXXX")
trap 'rm -rf "$TEMP"' EXIT

printf 'Upstream: %s\n' "$(git remote get-url origin)"
git fetch origin
[[ -z "$(git status --porcelain)" ]] || fail "Working tree changed during fetch; stopping."

UPSTREAM=$(git rev-parse refs/remotes/origin/main)
BASE=$(git merge-base HEAD "$UPSTREAM")
git diff --name-only "$BASE" HEAD | LC_ALL=C sort -u > "$TEMP/personal-files"
git diff --name-only "$BASE" "$UPSTREAM" | LC_ALL=C sort -u > "$TEMP/upstream-files"
LC_ALL=C comm -12 "$TEMP/personal-files" "$TEMP/upstream-files" > "$TEMP/overlap"

printf '\nPersonal commits:\n'
git log --no-merges --oneline "$BASE"..HEAD
printf '\nUpstream changes: %s files\n' "$(wc -l < "$TEMP/upstream-files" | tr -d ' ')"
printf 'Overlapping paths:\n'
if [[ -s "$TEMP/overlap" ]]; then
    cat "$TEMP/overlap"
else
    printf '(none)\n'
fi

MAIN=$(git rev-parse refs/heads/main)
git merge-base --is-ancestor "$MAIN" "$UPSTREAM" || fail "main has non-upstream commits; refusing to overwrite it."
if git worktree list --porcelain | grep -Fxq 'branch refs/heads/main'; then
    fail "main is checked out in another worktree; refusing to move it."
fi
[[ -z "$(git status --porcelain)" ]] || fail "Working tree changed before merge; stopping."
git update-ref refs/heads/main "$UPSTREAM" "$MAIN"

if git merge-base --is-ancestor "$UPSTREAM" HEAD; then
    printf '\nAlready synchronized with origin/main.\n'
    exit 0
fi

if ! git merge --no-commit --no-ff origin/main; then
    printf '\nMerge stopped; resolve conflicts manually. Nothing was committed.\n' >&2
    git diff --name-only --diff-filter=U
    exit 1
fi

printf '\nMerge prepared, not committed. Review the diff and run:\n'
printf '  bash personal/verify.sh\n'
printf 'Then complete the merge with an explicit git commit.\n'
