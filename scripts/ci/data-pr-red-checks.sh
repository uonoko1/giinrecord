#!/usr/bin/env bash
# データ PR が時間内に取り込まれなかったとき、赤い検査の名前と URL を Markdown で出す（#1278）。
#   data-pr-red-checks.sh <PR 番号>    常に exit 0（調べられなければ、そう書く）
# etl.yml / districts.yml / local-assemblies.yml が Job summary と失敗 Issue に載せる。
# checks の API ではなく actions の API を読む（この 3 つの workflow の token は actions の権限しか持たない）。
#   Tests: scripts/ci/test/data-pr-red-checks.test.sh
set -euo pipefail
PR=${1:?usage: data-pr-red-checks.sh <PR 番号>}
API="repos/$GITHUB_REPOSITORY/actions/runs"

echo "データ PR #$PR が時間内に取り込まれず、サイトは更新されていない。"
unknown() { echo "赤い検査を調べられなかった（$1）。PR の画面で確かめる。"; exit 0; }

sha=$(gh pr view "$PR" --json headRefOid -q .headRefOid) || unknown "PR を読めない"
runs=$(gh api "$API?head_sha=$sha&event=pull_request&per_page=100") || unknown "検査の一覧を読めない"
# 同じ workflow が 2 回以上流れていたら、最後の 1 回だけを見る
latest=$(jq -r '.workflow_runs | group_by(.workflow_id)[] | max_by(.run_number)
  | select(.conclusion != "success" and .conclusion != "skipped") | [.id, .name, .conclusion // "未完了", .html_url] | @tsv' <<<"$runs") \
  || unknown "検査の一覧の形が違う"

red='' pending=''
while IFS=$'\t' read -r id name conclusion url; do
  [ -n "$id" ] || continue
  jobs=$(gh api "$API/$id/jobs?per_page=100") || unknown "$name の中身を読めない"
  lines=$(jq -r '.jobs[] | select(.status == "completed" and (.conclusion | IN("success", "skipped", "neutral") | not))
    | "- `\(.name)`（\(.conclusion)）: \(.html_url)"' <<<"$jobs")
  waiting=$(jq -r '.jobs[] | select(.status != "completed") | "- `\(.name)`: \(.html_url)"' <<<"$jobs")
  # 承認待ちや起動の失敗では job が 1 つも無い
  [ -n "$lines$waiting" ] || lines="- $name（$conclusion）: $url"
  red+="${lines:+$lines$'\n'}"
  pending+="${waiting:+$waiting$'\n'}"
done <<<"$latest"

[ -z "$red" ] || printf '\n赤い検査:\n%s' "$red"
[ -z "$pending" ] || printf '\nまだ終わっていない検査:\n%s' "$pending"
if [ -z "$red$pending" ]; then
  echo "赤い検査は無い（見た検査の実行は $(jq '.workflow_runs | length' <<<"$runs") 件。0 件なら、検査が始まっていない）。"
fi
