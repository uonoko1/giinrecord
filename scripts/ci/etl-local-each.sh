#!/usr/bin/env bash
# 地方議会 ETL を県ごとに独立して流す（#1207）。.github/workflows/local-assemblies.yml が呼ぶ。
#
# 県ごとに data/ の写しへ書かせ、成功したときだけ data/ と入れ替える。落ちた県の書きかけは
# data/ に触れない（local-cli.ts は自分の県を消してから書き、全県を検査して落ちることがある）。
#
#   ASSEMBLIES          "miyagi=pref-04 …"（順に直列で流す）
#   ASSEMBLY_LIMIT_SEC  1 県の上限
#   ETL_TOTAL_SEC       全体の上限。使い切ったら残りの県は流さず、失敗として記録する
#
# exit 0: 1 県以上が成功（落ちた県は GITHUB_OUTPUT の failed= と etl-failures.log）
# exit 1: 全県が失敗（data/ は変わっていない）
set -euo pipefail
: "${ASSEMBLIES:?}" "${ASSEMBLY_LIMIT_SEC:?}" "${ETL_TOTAL_SEC:?}"
LOG=etl.log
FAILURES=etl-failures.log
WORK=$(mktemp -d "${RUNNER_TEMP:-/tmp}/etl-local.XXXXXX"); trap 'rm -rf "$WORK" || true' EXIT

# 公開の Issue に載るので 1 行に絞る。
reason_of() {
  local rc=$1 limit=$2 line
  if [[ $rc == 124 ]]; then echo "$limit 秒で終わらなかったので打ち切った"; return; fi
  line=$(grep -m1 -A1 'contract violations' "$WORK/one.log" | tr -s '\n ' ' ' || true)
  [[ -n $line ]] || line=$(grep -m1 -E '^\[?[A-Za-z]*Error\b' "$WORK/one.log" || true)
  [[ -n $line ]] || line="終了コード $rc"
  echo "${line:0:300}"
}

mkdir -p packages/etl/.cache
: > "$LOG"
: > "$FAILURES"
FAILED=()
ok=0
for pair in $ASSEMBLIES; do
  name=${pair%%=*}
  id=${pair#*=}
  echo "### $name ($id)" | tee -a "$LOG"
  limit=$((ETL_TOTAL_SEC - SECONDS))
  if ((limit > ASSEMBLY_LIMIT_SEC)); then limit=$ASSEMBLY_LIMIT_SEC; fi
  if ((limit <= 0)); then
    FAILED+=("$name")
    echo "$name ($id): 全体の上限 $ETL_TOTAL_SEC 秒を使い切ったので流していない" | tee -a "$LOG" "$FAILURES"
    continue
  fi
  rm -rf "$WORK/data"
  cp -a data "$WORK/data"
  rc=0
  # --init: 無いと node が PID 1 になり、打ち切りの SIGTERM を無視して取得を続ける。
  timeout --kill-after=30 "$limit" docker run --rm --init --user "$(id -u):$(id -g)" \
    -v "$WORK/data:/app/data" -v "$PWD/packages/etl/.cache:/app/packages/etl/.cache" \
    --entrypoint node giinrecord-etl:ci --import tsx src/local-cli.ts "$name" 2>&1 \
    | tee "$WORK/one.log" | tee -a "$LOG" || rc=$?
  if ((rc == 0)); then
    mv data "$WORK/old"
    mv "$WORK/data" data
    rm -rf "$WORK/old"
    ok=$((ok + 1))
  else
    FAILED+=("$name")
    echo "$name ($id): $(reason_of "$rc" "$limit")" | tee -a "$LOG" "$FAILURES"
  fi
done

echo "failed=${FAILED[*]}" >> "${GITHUB_OUTPUT:-/dev/null}"
echo "成功 $ok 県 / 失敗 ${#FAILED[@]} 県"
((ok > 0))
