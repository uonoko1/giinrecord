#!/usr/bin/env bash
# データ PR（選挙区・地方議会）が merge されないまま残っていないかを見る（#1457）。
#   stuck-data-pr.sh   → `ok datapr …` / `fail datapr <理由>` を 1 行。fail なら exit 1（etl-streak.sh と同じ形式）
#
# deploy-started.sh が見るのは merge の後だけ、`data` check が見るのは日次の data/refresh だけなので、
# この 2 系統は merge の手前で詰まっても鳴らなかった（#1365 は 25 日、#1331 は 49 日）。
#
# 48 時間の根拠（2026-12-28 実測。createdAt → mergedAt）:
#   data/districts 7 本 … 5 本は 15 分以内、詰まった 2 本は 164 時間と 597 時間
#   data/local-assemblies 6 本 … すべて 5 分以内
# data/refresh を入れないのは、意図して止めることがあり、`data` check がその状態を言い分けているため（#1230）。
#   Tests: deploy/test/monitor-probe.test.sh
set -euo pipefail
MAX_HOURS=${PROBE_DATA_PR_MAX_HOURS:-48}
BRANCHES=(data/districts data/local-assemblies)

stuck=''
for branch in "${BRANCHES[@]}"; do
  # 空の応答も「0 件」ではなく「測れなかった」にする（#1056）
  if ! prs=$(gh pr list --state open --head "$branch" --json number,createdAt 2>/dev/null) \
    || ! line=$(jq -er --arg b "$branch" --argjson max "$MAX_HOURS" '
      [.[] | {number, hours: ((now - (.createdAt | fromdate)) / 3600 | floor)} | select(.hours >= $max)]
      | map("#\(.number) \($b) \(.hours)時間") | join(", ")' <<<"${prs:-null}" 2>/dev/null); then
    echo "fail datapr 測れなかった (${branch} の PR 一覧を読めない)"
    exit 1
  fi
  [ -z "$line" ] || stuck="${stuck:+$stuck, }$line"
done

if [ -n "$stuck" ]; then
  echo "fail datapr データ PR が merge されないまま残っている (しきい値 ${MAX_HOURS}時間): $stuck"
  exit 1
fi
echo "ok datapr (${MAX_HOURS}時間を超えて開いているデータ PR は 0 本、${#BRANCHES[@]}系統を確認)"
