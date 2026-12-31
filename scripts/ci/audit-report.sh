#!/usr/bin/env bash
# main の audit.sh の結果を Issue にする（security-alerts.yml が毎日流す）。
#   audit-report.sh <run-url>
#   audit.sh 0  両方の Issue を閉じる
#   audit.sh 1  「脆弱性」を開き、「調べられない」を閉じる
#   ほか        「調べられない」を開く。「脆弱性」は、有無が分からないので触らない
# Issue の開閉と、同じ題で 2 件目を立てないことは deploy/monitor/report.sh が持つ。
#   Tests: scripts/ci/test/audit-report.test.sh
set -euo pipefail
RUN_URL=${1:?usage: audit-report.sh <run-url>}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
FOUND="[monitor] repo: audit で high 以上の脆弱性"
UNKNOWN="[monitor] repo: audit で脆弱性を調べられない"
export MONITOR_QUIET_REPEAT=1   # 中身（reason の行）が同じ日はコメントを足さない

rc=0
out=$(bash "$HERE/audit.sh") || rc=$?
echo "$out"
report() { bash "$HERE/../../deploy/monitor/report.sh" "$@"; }

BODY=$(mktemp); trap 'rm -f "$BODY"' EXIT
case $rc in
  0)
    report "$FOUND" ok
    report "$UNKNOWN" ok
    exit 0 ;;
  1)
    # 番号と部品の名前だけを書く。説明は公表元で読む
    ids=$(sed -nE 's/^!! (high|critical) ([^ ]+) ([^ :]+):.*/\2（\3、\1）/p' <<<"$out" | sort -u | paste -sd ' ')
    cat > "$BODY" <<MD
main の依存部品に、修正していない high 以上の脆弱性があります。

- reason: ${ids:-audit-ignore.txt の書き方の誤り}
- 実行: $RUN_URL
- 内容: https://github.com/advisories で上の番号を引く

部品を直った版に上げてください。直した版が無いときだけ、\`scripts/ci/audit-ignore.txt\` に期限と理由を付けて書きます。
毎朝のデータ更新は止まりません。ほかの PR は、直るまで必須の検査 audit が赤になります。直ればこの Issue は自動で閉じます。
MD
    report "$FOUND" fail "$BODY"
    report "$UNKNOWN" ok ;;
  *)
    cat > "$BODY" <<MD
main の依存部品に脆弱性があるかどうかを調べられませんでした。「脆弱性が無い」という意味ではありません。

- reason: audit.sh が exit $rc で終わった
- 実行: $RUN_URL

一覧の取得に失敗しただけなら、次の日の実行で自動で閉じます。
MD
    report "$UNKNOWN" fail "$BODY" ;;
esac
exit 1
