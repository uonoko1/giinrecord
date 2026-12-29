#!/usr/bin/env bash
# scripts/ci/run-parallel.sh のテスト。
#   bash scripts/ci/test/run-parallel.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/../run-parallel.sh"
PASS=0; FAIL=0; FAILED=(); OUT=; STATUS=0
TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT

fail() { echo "    x $1"; CURRENT_FAILED=1; }
assert_eq()       { [[ "$2" == "$1" ]] || fail "$3: expected [$1] got [$2]"; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "$3: expected to contain [$2] in:
$1"; }
test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"
  else FAIL=$((FAIL+1)); FAILED+=("$name"); echo "FAIL $name"; fi
}
run() { set +e; OUT=$(SHELL_TEST_JOBS=${JOBS:-4} bash "$SCRIPT" "$@" 2>&1); STATUS=$?; set -e; }

for i in 1 2 3 4 5; do printf 'echo "out-%s"\n' "$i" > "$TMP/ok$i.sh"; done
printf 'echo "bad output"; exit 3\n' > "$TMP/bad.sh"
# 自分を流している run_one ごと消える（終了コードが残らない形）
# shellcheck disable=SC2016  # 書き出す側で展開させない
printf 'kill -KILL "$PPID"\n' > "$TMP/vanish.sh"

t_all_green() {
  run --min 5 "$TMP"/ok*.sh
  assert_eq 0 "$STATUS" "全部通れば 0"
  assert_contains "$OUT" "ran: 5 (floor 5)  failed: 0" "流した本数を出す"
  local i; for i in 1 2 3 4 5; do assert_contains "$OUT" "out-$i" "$i 本目の出力を捨てない"; done
}
t_one_failure_is_red_wherever_it_sits() {
  run --min 1 "$TMP/bad.sh" "$TMP"/ok*.sh
  assert_eq 1 "$STATUS" "先頭が落ちても赤"
  run --min 1 "$TMP"/ok*.sh "$TMP/bad.sh"
  assert_eq 1 "$STATUS" "末尾が落ちても赤"
  JOBS=1 run --min 1 "$TMP/ok1.sh" "$TMP/bad.sh" "$TMP/ok2.sh"
  assert_eq 1 "$STATUS" "1 本ずつでも赤"
  assert_contains "$OUT" "FAIL: $TMP/bad.sh (exit 3)" "落ちたものを名指しする"
  assert_contains "$OUT" "bad output" "落ちたものの出力を出す"
  assert_contains "$OUT" "out-2" "残りも最後まで流す"
}
t_vanished_script_is_red() {
  run --min 1 "$TMP/ok1.sh" "$TMP/vanish.sh"
  assert_eq 1 "$STATUS" "終了コードを残さず消えたら赤"
  assert_contains "$OUT" "FAIL: $TMP/vanish.sh (exit 記録なし)" "消えたものを名指しする"
  assert_contains "$OUT" "ran: 1 " "消えたものは流した本数に数えない"
}
t_floor() {
  run --min 6 "$TMP"/ok*.sh
  assert_eq 1 "$STATUS" "下限を割ったら赤"
  assert_contains "$OUT" "下限を割った" "理由を言う"
  run --min 1
  assert_eq 1 "$STATUS" "0 本は緑ではない"
  run "$TMP/ok1.sh"
  assert_eq 2 "$STATUS" "--min は省けない"
  run --min 0 "$TMP/ok1.sh"
  assert_eq 2 "$STATUS" "下限 0 は受けない"
}
t_missing_file_is_red() {
  # glob が 1 本も拾わないと、bash は綴りをそのまま渡す
  run --min 1 "$TMP/ok1.sh" "$TMP/no-such-*.test.sh"
  assert_eq 1 "$STATUS" "在りもしないファイルは赤"
}
t_actually_parallel() {
  # 互いを待ち合う 2 本。同時に流れていなければ終わらない
  local i
  for i in 1 2; do
    # shellcheck disable=SC2016  # 同上
    printf 'touch "%s/up%s"; for _ in $(seq 100); do [ -e "%s/up%s" ] && exit 0; sleep 0.1; done; exit 1\n' \
      "$TMP" "$i" "$TMP" "$((3 - i))" > "$TMP/meet$i.sh"
  done
  JOBS=2 run --min 2 "$TMP/meet1.sh" "$TMP/meet2.sh"
  assert_eq 0 "$STATUS" "2 本が同時に流れている"
}

test_case "全部通れば緑で、本数と全部の出力を出す" t_all_green
test_case "1 本でも落ちたら赤で、名指しする" t_one_failure_is_red_wherever_it_sits
test_case "終了コードを残さず消えたものを緑に数えない" t_vanished_script_is_red
test_case "流した本数の下限を割ったら赤" t_floor
test_case "glob が何も拾わなければ赤" t_missing_file_is_red
test_case "本当に同時に流している" t_actually_parallel

echo; echo "passed: $PASS  failed: $FAIL"
[[ $FAIL == 0 ]] || { printf '  - %s\n' "${FAILED[@]}"; exit 1; }
