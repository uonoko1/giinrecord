#!/usr/bin/env bash
# Tests for scripts/ci/etl-local-each.sh (#1207). `docker` だけをスタブにし、data/ は本物のファイルで見る。
#   bash scripts/ci/test/etl-local-each.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/../etl-local-each.sh"
PASS=0; FAIL=0
TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT

fail() { echo "    x $1"; CURRENT_FAILED=1; }
assert_eq() { [[ "$2" == "$1" ]] || fail "$3: expected [$1] got [$2]"; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "$3: expected to contain [$2] in:
$1"; }
test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name"; fi
}

# `docker run … -v <dir>:/app/data … src/local-cli.ts <name>` の代わり。
# writeLocalAssembly と同じ順に書く: 自分のディレクトリを消す → 書く → 全県共有の members/index.json に足す。
# MODE_<name> で落ち方を選ぶ。
mkdir -p "$TMP/bin"
cat > "$TMP/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
echo "$*" >> "$STUB_CALLS"
name=${*: -1}; data=""; prev=""
for a in "$@"; do
  if [[ $prev == -v && $a == *:/app/data ]]; then data=${a%:/app/data}; fi
  prev=$a
done
mode_var="MODE_$name"; mode=${!mode_var:-ok}
[[ $mode == fetch ]] && { printf 'node:internal/x:1\n    throw new Error(\n\nError: fetch failed after 3 attempt(s): https://example.jp/%s (TypeError: fetch failed: other side closed)\n    at x\n' "$name" >&2; exit 1; }
rm -rf "$data/assemblies/$name"; mkdir -p "$data/assemblies/$name"
echo new > "$data/assemblies/$name/sessions.json"
[[ $mode == midway ]] && { echo "Error: ENOSPC: no space left" >&2; exit 1; }
[[ $mode == hang ]] && exec sleep 30
echo "$name" >> "$data/members/index.json"
[[ $mode == contract ]] && { printf 'local assembly contract violations: 1\n  members/index.json: broken\n' >&2; exit 1; }
echo done
STUB
chmod +x "$TMP/bin/docker"

setup() {
  WORK=$TMP/work; rm -rf "$WORK"; mkdir -p "$WORK/data/members" "$TMP/runner"
  local n; for n in a b c; do mkdir -p "$WORK/data/assemblies/$n"; echo old > "$WORK/data/assemblies/$n/sessions.json"; echo old > "$WORK/data/assemblies/$n/meta.json"; done
  echo diet > "$WORK/data/members/index.json"
  echo hold > "$WORK/data/.refresh-hold"
  BEFORE=$(tree_of)
  : > "$TMP/calls"; : > "$TMP/output"
}
tree_of() { (cd "$WORK/data" && find . -type f | sort | xargs md5sum); }
# run_each [VAR=value …] → RC
run_each() {
  RC=0
  (cd "$WORK" && env PATH="$TMP/bin:$PATH" STUB_CALLS="$TMP/calls" RUNNER_TEMP="$TMP/runner" GITHUB_OUTPUT="$TMP/output" \
    ASSEMBLIES="a=pref-01 b=pref-02 c=pref-03" ASSEMBLY_LIMIT_SEC=20 ETL_TOTAL_SEC=60 "$@" bash "$SCRIPT" > "$TMP/log" 2>&1) || RC=$?
}
sessions() { cat "$WORK/data/assemblies/$1/sessions.json"; }
members() { tr '\n' ' ' < "$WORK/data/members/index.json"; }

t_all_ok() {
  setup; run_each
  assert_eq 0 "$RC" "exit"
  assert_eq "new new new" "$(sessions a) $(sessions b) $(sessions c)" "3 県とも新しい"
  assert_eq "diet a b c " "$(members)" "共有の名簿に 3 県ぶんが順に積まれる"
  assert_eq "failed=" "$(cat "$TMP/output")" "失敗は無い"
  assert_eq "" "$(cat "$WORK/etl-failures.log")" "失敗の記録は空"
  assert_eq hold "$(cat "$WORK/data/.refresh-hold")" "停止ファイルが残る"
}

t_one_fetch_failure() {
  setup; run_each MODE_b=fetch
  assert_eq 0 "$RC" "成功した県があるので先へ進む"
  assert_eq "new old new" "$(sessions a) $(sessions b) $(sessions c)" "落ちた b だけ前のまま。後ろの c も流れる"
  assert_eq "diet a c " "$(members)" "共有の名簿に b の行は混ざらない"
  assert_eq "failed=b" "$(cat "$TMP/output")" "落ちた県を後の step に渡す"
  assert_eq "b (pref-02): Error: fetch failed after 3 attempt(s): https://example.jp/b (TypeError: fetch failed: other side closed)" \
    "$(cat "$WORK/etl-failures.log")" "県名と理由"
}

t_half_written_is_discarded() {
  local mode
  for mode in midway contract; do
    setup; run_each MODE_b="$mode"
    assert_eq 0 "$RC" "$mode: exit"
    assert_eq "old old" "$(sessions b) $(cat "$WORK/data/assemblies/b/meta.json")" "$mode: b は消えても書きかけでもなく、前のまま"
    assert_eq "diet a c " "$(members)" "$mode: 共有の名簿に b の行は混ざらない"
  done
  assert_contains "$(cat "$WORK/etl-failures.log")" "contract violations: 1 members/index.json: broken" "契約違反は中身まで理由に出る"
}

t_all_failed() {
  setup; run_each MODE_a=fetch MODE_b=midway MODE_c=contract
  assert_eq 1 "$RC" "全県失敗なら step を落とす（PR を作る step に進ませない）"
  assert_eq "$BEFORE" "$(tree_of)" "data/ は 1 バイトも変わらない"
  assert_eq 3 "$(wc -l < "$WORK/etl-failures.log")" "3 県ぶんの理由"
}

t_hang_is_cut() {
  setup; run_each MODE_a=hang ASSEMBLY_LIMIT_SEC=1
  assert_eq 0 "$RC" "exit"
  assert_eq "old new new" "$(sessions a) $(sessions b) $(sessions c)" "止まった a を切って先へ進む"
  assert_contains "$(cat "$WORK/etl-failures.log")" "a (pref-01): 1 秒で終わらなかったので打ち切った" "理由"
}

t_total_limit() {
  # 1 秒にすると、起動が秒の変わり目をまたいだときに 1 県目も流れず、たまに赤くなる
  setup; run_each MODE_a=hang ETL_TOTAL_SEC=3
  assert_eq 1 "$RC" "どの県も成功していない"
  assert_eq "$BEFORE" "$(tree_of)" "data/ は変わらない"
  assert_eq 1 "$(wc -l < "$TMP/calls")" "時間を使い切ったら、残りの県は取りに行かない"
  assert_contains "$(cat "$WORK/etl-failures.log")" "c (pref-03): 全体の上限 3 秒を使い切ったので流していない" "流していない県も名指しする"
}

t_container_arguments() {
  setup; run_each
  local first; first=$(head -1 "$TMP/calls")
  assert_eq 3 "$(wc -l < "$TMP/calls")" "1 県 1 回だけ（県ごとの流し直しはしない）"
  assert_contains "$first" "run --rm --init --user $(id -u):$(id -g)" "ホストの uid。--init は打ち切りの信号を node に届ける"
  assert_contains "$first" "$WORK/packages/etl/.cache:/app/packages/etl/.cache" "PDF のキャッシュは共有する"
  assert_contains "$first" "--entrypoint node giinrecord-etl:ci --import tsx src/local-cli.ts a" "日次と同じイメージ"
}

test_case "全県成功: 3 県ぶんが data/ に入る" t_all_ok
test_case "1 県だけ取得に失敗: その県だけ前のまま、後ろの県も流れる" t_one_fetch_failure
test_case "書き出しの途中・検査で落ちた県の半端な data/ は残らない" t_half_written_is_discarded
test_case "全県失敗: exit 1 で、data/ は変わらない" t_all_failed
test_case "応答が返らない県は打ち切って先へ進む" t_hang_is_cut
test_case "全体の上限を使い切ったら残りの県を流さない" t_total_limit
test_case "コンテナの起動の引数" t_container_arguments

echo
echo "$PASS passed, $FAIL failed"
[[ $FAIL == 0 ]]
