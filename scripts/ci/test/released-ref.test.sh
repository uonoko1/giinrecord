#!/usr/bin/env bash
# Tests for scripts/ci/released-ref.sh (Issue #134): `resolve` prints the ref deploy-data.yml should build
# (refs/tags/released if the remote has it, else main) and `overlay` replaces data/ with data/ from another ref.
# The write side is release.yml's own step, run as is against the same repo with a stand-in for `gh`.
# Runs against a throw-away git repo + bare "origin" under mktemp (no network).
#   bash scripts/ci/test/released-ref.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/../released-ref.sh"
PASS=0; FAIL=0
TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null

fail() { echo "    x $1"; CURRENT_FAILED=1; }
assert_eq() { [[ "$2" == "$1" ]] || fail "$3: expected [$1] got [$2]"; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "$3: expected to contain [$2] in: $1"; }
test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name"; fi
}

# make_repo → bare $TMP/remote with main: commit A (data/a.json=1, data/old.json, src=1)
#             then commit B (data/a.json=2, +data/new.json, -data/old.json, src=2). Sets $A / $B.
make_repo() {
  rm -rf "$TMP/remote" "$TMP/src" "$TMP/work"
  git init -q -b main "$TMP/src"
  ( cd "$TMP/src"
    mkdir -p data src
    echo 1 > data/a.json; echo 1 > src/app.ts; echo stale > data/old.json
    git add -A && git commit -qm A
    # `rm` + 次行の `git add -A` で削除を載せる。**`git rm` は使わない**（#1123 で
    # `destructive-git` 規則が `git rm` を持つようになった。ここは使い捨ての $TMP なので害は無いが、
    # **規則は「$TMP の中か」をテキストからは判定できない**——判定できるふりをすると穴になる）。
    echo 2 > data/a.json; echo new > data/new.json; rm data/old.json; echo 2 > src/app.ts
    git add -A && git commit -qm B )
  git clone -q --bare "$TMP/src" "$TMP/remote"
  A=$(git -C "$TMP/src" rev-parse HEAD~1); B=$(git -C "$TMP/src" rev-parse HEAD)
}
tag_released() { git --git-dir="$TMP/remote" update-ref refs/tags/released "$1"; }   # <object>
blob_of() { printf %s "$1" | git --git-dir="$TMP/remote" hash-object -w --stdin; }
# release <sha> → runs the step of release.yml that writes the tag, the way Actions does (`bash -e`).
# The stand-in `gh` keeps the refs in $TMP/remote and refuses a ref to a commit, as GitHub does (403) for a commit
# whose .github/workflows/ differs from main's.
release() {
  awk '/^  released-tag:/ { job=1 } job && /^        run: \|/ { on=1; next } on { if ($0 ~ /^          /) print substr($0, 11); else exit }' \
    "$HERE/../../../.github/workflows/release.yml" > "$TMP/step.sh"
  mkdir -p "$TMP/bin"
  cat > "$TMP/bin/gh" <<'GH'
#!/usr/bin/env bash
set -euo pipefail
export GIT_DIR=$REMOTE
method=GET path= ref= sha= content=
shift
while (($#)); do
  case "$1" in
    -X) method=$2; shift 2 ;;
    -f|-F) case "$2" in ref=*|sha=*|content=*) printf -v "${2%%=*}" '%s' "${2#*=}" ;; esac; shift 2 ;;
    --jq) shift 2 ;;
    --silent) shift ;;
    *) path=$1; shift ;;
  esac
done
write() { [[ $(git cat-file -t "$sha") == blob ]] || { echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1; }; git update-ref "$1" "$sha"; }
[[ "$method $path" != "${GH_FAILS:-}" ]] || { echo "gh: HTTP 500" >&2; exit 1; }
case "$method $path" in
  "POST repos/o/r/git/blobs") printf '%s' "$content" | git hash-object -w --stdin ;;
  "GET repos/o/r/git/ref/tags/"*) git rev-parse --verify --quiet "refs/tags/${path##*/}" ;;
  "PATCH repos/o/r/git/refs/tags/"*) git rev-parse --verify --quiet "refs/tags/${path##*/}" >/dev/null; write "refs/tags/${path##*/}" ;;
  "POST repos/o/r/git/refs") ! git rev-parse --verify --quiet "$ref" >/dev/null; write "$ref" ;;
  *) echo "gh stand-in: unexpected $method $path" >&2; exit 2 ;;
esac
GH
  chmod +x "$TMP/bin/gh"
  set +e
  OUT=$(PATH="$TMP/bin:$PATH" REMOTE="$TMP/remote" GH_REPO=o/r SHA=$1 REF=main GITHUB_STEP_SUMMARY=/dev/null bash -e "$TMP/step.sh" 2>&1); STATUS=$?
  set -e
}
# checkout <ref> → $TMP/work is a depth-1 checkout of <ref> with remote origin (what actions/checkout produces)
checkout() {
  rm -rf "$TMP/work"; git init -q "$TMP/work"
  git -C "$TMP/work" remote add origin "$TMP/remote"
  git -C "$TMP/work" fetch -q --depth=1 origin "$1" && git -C "$TMP/work" checkout -q FETCH_HEAD
}
run() { set +e; OUT=$(cd "$TMP/work" && bash "$SCRIPT" "$@" 2>&1); STATUS=$?; set -e; }

t_resolve_main_without_tag() {
  make_repo; checkout main; run resolve
  assert_eq 0 "$STATUS" "exit"; assert_eq main "$OUT" "prints main"
}
t_resolve_blob() {
  make_repo; tag_released "$(blob_of "$A")"; checkout main; run resolve
  assert_eq 0 "$STATUS" "exit"; assert_eq "$A" "$OUT" "prints the sha in the blob"
  tag_released "$(blob_of "$A"$'\n')"; run resolve
  assert_eq "$A" "$OUT" "a trailing newline (tag written by hand) does not matter"
}
t_resolve_commit() {
  make_repo; tag_released "$A"; checkout main; run resolve
  assert_eq 0 "$STATUS" "exit"; assert_eq "$A" "$OUT" "prints the tagged sha"
}
t_resolve_rejects_non_sha() {
  local content
  make_repo; checkout main
  for content in "" main "${A:0:39}" "${A}0" "$A"$'\nmain'; do
    tag_released "$(blob_of "$content")"; run resolve
    [[ $STATUS != 0 ]] || fail "must fail on [$content], printed: $OUT"
    assert_contains "$OUT" "does not name a commit sha" "says why"
  done
}
t_resolve_fails_when_unreadable() {
  make_repo; tag_released "$A"; checkout main; rm -rf "$TMP/remote"; run resolve
  [[ $STATUS != 0 ]] || fail "an unreadable origin must not read as 'no tag yet': $OUT"
}
t_release_then_resolve() {
  make_repo; checkout main
  release "$A"; assert_eq 0 "$STATUS" "first release: $OUT"; run resolve; assert_eq "$A" "$OUT" "first release"
  release "$B"; assert_eq 0 "$STATUS" "next release: $OUT"; run resolve; assert_eq "$B" "$OUT" "next release"
  release "$A"; assert_eq 0 "$STATUS" "rollback: $OUT"; run resolve; assert_eq "$A" "$OUT" "rollback"
}
t_release_over_commit_tag() {
  make_repo; tag_released "$B"; checkout main; release "$A"
  assert_eq 0 "$STATUS" "exit: $OUT"; run resolve; assert_eq "$A" "$OUT" "the old form is replaced"
}
t_release_fails_red() {
  local call
  make_repo; tag_released "$B"; checkout main
  release ""; [[ $STATUS != 0 ]] || fail "no sha must fail"
  for call in "POST repos/o/r/git/blobs" "PATCH repos/o/r/git/refs/tags/released"; do
    GH_FAILS=$call release "$A"; [[ $STATUS != 0 ]] || fail "a failed $call must fail the job"
    run resolve; assert_eq "$B" "$OUT" "tag untouched"
  done
  git --git-dir="$TMP/remote" update-ref -d refs/tags/released
  GH_FAILS="POST repos/o/r/git/refs" release "$A"; [[ $STATUS != 0 ]] || fail "a failed first write must fail the job"
}
t_overlay_replaces_data_only() {
  make_repo; tag_released "$A"; checkout "$A"; run overlay main
  assert_eq 0 "$STATUS" "exit: $OUT"
  assert_eq 2 "$(cat "$TMP/work/data/a.json")" "data updated from main"
  assert_eq new "$(cat "$TMP/work/data/new.json")" "file added on main appears"
  [[ ! -e "$TMP/work/data/old.json" ]] || fail "file deleted on main must not survive"
  assert_eq 1 "$(cat "$TMP/work/src/app.ts")" "code stays at the released ref"
  assert_eq "$B" "$(tail -c 41 <<< "$OUT" | tr -d '\n')" "prints the sha data/ came from"
}
t_overlay_noop_when_empty() {
  make_repo; checkout "$A"; run overlay ""
  assert_eq 0 "$STATUS" "exit"; assert_eq 1 "$(cat "$TMP/work/data/a.json")" "data untouched"
  assert_contains "$OUT" "skip" "says it skipped"
}
t_overlay_fails_on_missing_ref() {
  make_repo; checkout "$A"; run overlay nope
  [[ $STATUS != 0 ]] || fail "must fail on an unknown ref"
  assert_eq 1 "$(cat "$TMP/work/data/a.json")" "data untouched on failure"
}
t_usage() { make_repo; checkout main; run bogus; [[ $STATUS != 0 ]] || fail "unknown command must fail"; assert_contains "$OUT" "usage" "usage"; }

test_case "resolve → main when refs/tags/released is absent" t_resolve_main_without_tag
test_case "resolve → sha written in the blob refs/tags/released points at" t_resolve_blob
test_case "resolve → sha of the commit refs/tags/released points at (old form)" t_resolve_commit
test_case "resolve → fails when the tag's content is not a 40-digit sha" t_resolve_rejects_non_sha
test_case "resolve → fails when origin cannot be read" t_resolve_fails_when_unreadable
test_case "release.yml writes the tag, resolve reads it back: first, next, rollback" t_release_then_resolve
test_case "release.yml replaces a tag that points at a commit" t_release_over_commit_tag
test_case "release.yml: a failed write is red and leaves the tag" t_release_fails_red
test_case "overlay main → data/ becomes main's (adds+deletes), code untouched" t_overlay_replaces_data_only
test_case "overlay '' → no-op" t_overlay_noop_when_empty
test_case "overlay <unknown ref> → fails, data untouched" t_overlay_fails_on_missing_ref
test_case "unknown command → usage" t_usage
echo "passed $PASS, failed $FAIL"; [[ $FAIL == 0 ]]
