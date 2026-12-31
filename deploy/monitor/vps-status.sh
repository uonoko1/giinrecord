#!/usr/bin/env bash
# VPS の中の監視（health.sh）の結果を、公開 URL から読む。
#   vps-status.sh <origin>   → `ok vps …` / `fail vps <理由>` を 1 行。fail なら exit 1（stuck-data-pr.sh と同じ形式）
#
# health.sh が自分で Issue を開くには VPS にトークンが要るが、置いた記録が無く（#155）、`[monitor] vps:` の Issue は
# 1 度も開いていない。トークンが無ければ 8 つの check は root のログに書くだけで、誰にも届かない。
# 理由に数や時刻を入れない: report.sh が「理由が変わったか」を文字列で見る。
#   Tests: deploy/test/monitor-probe.test.sh
set -euo pipefail
ORIGIN=${1:?usage: vps-status.sh <origin>}
# health.sh は 5 分ごと。60 分は 12 回ぶんの欠け
MAX_MINUTES=${PROBE_VPS_MAX_MINUTES:-60}

if ! got=$(curl -sS --max-time 20 -w '\n%{http_code}' "$ORIGIN/.well-known/giinrecord-monitor.json" 2>/dev/null); then
  echo "fail vps 測れなかった (接続できない)"; exit 1
fi
code=${got##*$'\n'}
case "$code" in
  200) ;;
  404) echo "fail vps VPS の監視が未設置か古い (結果のファイルが無い)"; exit 1 ;;
  *) echo "fail vps 測れなかった (HTTP $code)"; exit 1 ;;
esac

if ! verdict=$(jq -er --argjson max "$MAX_MINUTES" '
  {missing: "未設置", stale: "集計が古い", zero: "動いたが 0 件"} as $why
  | (.analytics | if . == "ok" then "" else $why[.] // error("analytics") end) as $analytics
  | (.failures | map(if . == "analytics" then "analytics(\($analytics))"
                     elif test("^[a-z-]+$") then . else error("name") end)) as $failures
  | if now - (.checkedAt | fromdate) > $max * 60 then "fail vps VPS の監視が止まっている (結果が \($max) 分より古い)"
    elif $failures != [] then "fail vps VPS の check が失敗: " + ($failures | join(", "))
    else "ok vps" end' <<<"${got%$'\n'*}" 2>/dev/null); then
  echo "fail vps 測れなかった (結果を解釈できない)"; exit 1
fi
echo "$verdict"
[ "$verdict" = "ok vps" ]
