#!/usr/bin/env bash
# Tests for scripts/ci/audit-pr.sh。本物の git で「main と PR の merge commit を depth 2 で取った状態」を作る。pnpm は stub。
#   bash scripts/ci/test/audit-pr.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
SCRIPT="$HERE/../audit-pr.sh"
PASS=0; FAIL=0
TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com

mkdir -p "$TMP/bin"
cat > "$TMP/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
cat "$STUB_JSON"
exit 1
STUB
chmod +x "$TMP/bin/pnpm"
echo '{"advisories":{"1":{"github_advisory_id":"GHSA-aaaa-bbbb-cccc","severity":"high","module_name":"leftpad","title":"t"}}}' > "$TMP/high.json"
echo '{"advisories":{}}' > "$TMP/clean.json"
echo '{"error":{"code":"pnpm","message":"fetch failed"}}' > "$TMP/down.json"

fail() { echo "    x $1"; CURRENT_FAILED=1; }
test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name"; fi
}

# pr <変更する関数> → $R に origin、$W に GitHub と同じ形の checkout（detached、depth 2）、$HEAD_SHA に PR の先頭
N=0
pr() {
  N=$((N+1)); R="$TMP/origin$N"; W="$TMP/work$N"
  git init -q -b main "$R"
  mkdir -p "$R/data/bills"
  echo '{}' > "$R/data/meta.json"; echo '{}' > "$R/data/bills/old.json"; echo lock > "$R/pnpm-lock.yaml"; echo '{}' > "$R/package.json"
  git -C "$R" add . && git -C "$R" commit -qm base
  git -C "$R" switch -qc data/refresh
  (cd "$R" && "$@")
  git -C "$R" add -A && git -C "$R" commit -qm pr --allow-empty
  HEAD_SHA=$(git -C "$R" rev-parse HEAD)
  # PR のあとに main も進む
  git -C "$R" switch -q main && echo later > "$R/later.txt" && git -C "$R" add . && git -C "$R" commit -qm later
  git -C "$R" switch -q --detach && git -C "$R" merge -q --no-ff -m merge data/refresh && git -C "$R" update-ref refs/pull/1/merge HEAD
  checkout refs/pull/1/merge
}
checkout() { # checkout <ref> [depth]
  rm -rf "$W"; git init -q "$W"
  git -C "$W" fetch -q --depth="${2:-2}" "file://$R" "$1" && git -C "$W" checkout -q --detach FETCH_HEAD
}
run() { # run [JSON の名前]
  set +e
  OUT=$(cd "$W" && PATH="$TMP/bin:$PATH" STUB_JSON="$TMP/${1:-high}.json" AUDIT_IGNORE_FILE=/dev/null \
    BASE_REF="${BASE_REF-main}" PR_HEAD_SHA="${PR_HEAD_SHA-$HEAD_SHA}" bash "$SCRIPT" 2>&1)
  RC=$?
  set -e
}
green() { [[ $RC == 0 ]] || fail "緑のはずが exit $RC: $OUT"; }
stays_red() { [[ $RC == "${2:-1}" ]] || fail "赤（exit ${2:-1}）のはずが exit $RC: $OUT"; [[ $OUT == *"$1"* ]] || fail "理由に [$1] が無い: $OUT"; }

data_update() { echo '{"a":1}' > data/meta.json; echo '{}' > "data/bills/221-衆法-12.json"; rm data/bills/old.json; }

t_data_pr() {
  pr data_update
  # 直す前の必須の検査は audit.sh を直に流していた。同じ PR がここで止まっていた（2026-12-21〜23 の #1419 / #1421 / #1422 の形）
  local before=0
  (cd "$W" && PATH="$TMP/bin:$PATH" STUB_JSON="$TMP/high.json" AUDIT_IGNORE_FILE=/dev/null bash "$HERE/../audit.sh") > /dev/null 2>&1 || before=$?
  [[ $before == 1 ]] || fail "直す前の書き方が赤にならない（exit $before）"
  run; green
  [[ $OUT == *GHSA-aaaa-bbbb-cccc* ]] || fail "見つけた脆弱性がログに無い: $OUT"
  [[ $OUT == *"3 件"*data/bills/old.json*data/meta.json* ]] || fail "見たファイルがログに無い: $OUT"
}
t_registry_down() { pr data_update; run down; green; pr with_code; run down; stays_red "データ以外が在る" 2; }
t_clean() { pr with_lock; run clean; green; }

with_code() { data_update; mkdir -p src; echo x > src/a.ts; }
with_lock() { data_update; echo changed > pnpm-lock.yaml; }
with_root_pkg() { data_update; echo '{"dependencies":{}}' > package.json; }
delete_outside() { data_update; rm pnpm-lock.yaml; }
rename_in() { git mv pnpm-lock.yaml data/bills/lock.json; }
lock_in_data() { data_update; echo lock > data/pnpm-lock.yaml; }
pkg_in_data() { data_update; echo '{}' > data/bills/package.json; }
npmrc_in_data() { data_update; echo x > data/.npmrc; }
data_as_link() { rm -r data; ln -s . data; }
lookalike() { data_update; mkdir -p data-x x/data; echo '{}' > data-x/a.json; }
nested_data() { data_update; mkdir -p x/data; echo '{}' > x/data/a.json; }
t_outside() {
  local c
  for c in with_code with_lock with_root_pkg delete_outside rename_in lock_in_data npmrc_in_data data_as_link lookalike nested_data; do
    pr "$c"; run; stays_red "データ以外が在る"
  done
  pr pkg_in_data; run; stays_red "依存の定義が在る"
}
t_empty() { pr true; run; stays_red "差分が空"; }
t_not_pr() { pr data_update; BASE_REF='' run; stays_red "main への PR ではない"; BASE_REF=other run; stays_red "main への PR ではない"; }
t_no_diff() {
  pr data_update
  checkout refs/pull/1/merge 1; run; stays_red "merge commit ではない"
  checkout main; run; stays_red "merge commit ではない"
  checkout refs/pull/1/merge; PR_HEAD_SHA='' run; stays_red "merge commit ではない"
  checkout refs/pull/1/merge
  local tree; tree=$(git -C "$W" rev-parse 'HEAD^1^{tree}')
  rm -f "$W/.git/objects/${tree:0:2}/${tree:2}" "$W"/.git/objects/pack/*
  run; stays_red "差分を取れない"
}
# 依存を変えた枝の先頭に、作者が data/ だけの merge commit を載せる。それが HEAD でも main とは比べていない
t_authors_own_merge() {
  pr with_lock
  git -C "$R" switch -q data/refresh
  git -C "$R" switch -qc side && echo '{"b":1}' > "$R/data/meta.json" && git -C "$R" commit -qam side
  git -C "$R" switch -q data/refresh && git -C "$R" merge -q --no-ff -m own side
  HEAD_SHA=$(git -C "$R" rev-parse HEAD)
  checkout data/refresh; run; stays_red "merge commit ではない"
}
t_wired() {
  local job; job=$(sed -n '/^  audit:$/,$p' "$ROOT/.github/workflows/security.yml")
  [[ $job == *"run: bash scripts/ci/audit-pr.sh"* ]] || fail "audit の job が audit-pr.sh を流していない"
  [[ $job == *"fetch-depth: 2"* ]] || fail "merge commit の親を取っていない"
  # shellcheck disable=SC2016
  [[ $job == *'BASE_REF: ${{ github.base_ref }}'*'PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}'* ]] || fail "PR の情報を渡していない"
  # job ごと飛ばすと、結果の付かない必須の検査になる
  if grep -qE '^ +(if|continue-on-error):' <<<"$job"; then fail "audit の job に if か continue-on-error が在る"; fi
}

test_case "data/ だけの PR は緑。直す前の書き方では赤。見たファイルをログに出す" t_data_pr
test_case "一覧を取れない日も data/ だけなら緑、ほかは赤" t_registry_down
test_case "脆弱性が無ければ、何を変えた PR でも緑" t_clean
test_case "data/ の外・依存の定義・改名・data に似た名前が 1 つでも在れば赤" t_outside
test_case "差分が空なら赤" t_empty
test_case "PR でない、または main への PR でなければ赤" t_not_pr
test_case "main と比べられなければ赤" t_no_diff
test_case "作者が作った merge commit では抜けられない" t_authors_own_merge
test_case "security.yml の必須の job がこれを流す" t_wired

echo; echo "passed: $PASS  failed: $FAIL"
[[ $FAIL == 0 ]]
