#!/usr/bin/env bash
# 互いに独立なシェルのテストを同時に流す。
#   bash scripts/ci/run-parallel.sh --min <本数の下限> <script>...
# 同時に流す数は SHELL_TEST_JOBS（既定は nproc）。
#
# - 1 本の出力は混ぜず、終わった順にまとめて出す。落ちたものは最後に名指しする。
# - 1 本でも落ちたら exit 1。終了コードを残さずに消えたものも「落ちた」に数える。
# - --min は渡された数ではなく**流し終えた数**と比べる（glob が痩せたことに気づくため。#533）。
set -euo pipefail

[[ ${1:-} == --min && ${2:-} =~ ^[1-9][0-9]*$ ]] || { echo "usage: $0 --min <N> <script>..." >&2; exit 2; }
min=$2; shift 2
jobs=${SHELL_TEST_JOBS:-$(nproc)}
[[ $jobs =~ ^[1-9][0-9]*$ ]] || { echo "SHELL_TEST_JOBS は 1 以上の整数: [$jobs]" >&2; exit 2; }

TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT

run_one() {  # run_one <番号> <script>
  local n=$1 t=$2 rc=0 t0=$SECONDS
  bash "$t" > "$TMP/$n.log" 2>&1 < /dev/null || rc=$?
  {
    flock 9
    echo "== $t (exit $rc, $((SECONDS - t0))s)"
    cat "$TMP/$n.log"
  } 9> "$TMP/lock"
  echo "$rc" > "$TMP/$n.rc"
}

n=0
for t in "$@"; do
  while [[ $(jobs -rp | wc -l) -ge $jobs ]]; do wait -n || true; done
  run_one "$n" "$t" &
  n=$((n + 1))
done
wait

ran=0; failed=(); n=0
for t in "$@"; do
  rc=$(cat "$TMP/$n.rc" 2>/dev/null) || rc="記録なし"
  [[ $rc == "記録なし" ]] || ran=$((ran + 1))
  [[ $rc == 0 ]] || failed+=("$t (exit $rc)")
  n=$((n + 1))
done

echo
echo "ran: $ran (floor $min)  failed: ${#failed[@]}"
if [[ ${#failed[@]} -gt 0 ]]; then printf 'FAIL: %s\n' "${failed[@]}"; exit 1; fi
[[ $ran -ge $min ]] || { echo "FAIL: 流れた本数が下限を割った。glob が痩せたか、ファイルが消えた"; exit 1; }
