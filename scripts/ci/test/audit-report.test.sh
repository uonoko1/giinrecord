#!/usr/bin/env bash
# Tests for scripts/ci/audit-report.sh。report.sh は本物で、gh だけを「Issue を覚えている stub」にして日を進める。
#   bash scripts/ci/test/audit-report.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
PASS=0; FAIL=0
TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT
mkdir -p "$TMP/bin"
cat > "$TMP/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
cat "$STUB_JSON"
exit 1
STUB
# $DB = [{number,title,state,createdAt,labels:[{name}],body,comments:[{body}]}]
cat > "$TMP/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
cmd="$1 $2"; shift 2; num=''; [[ ${1:-} =~ ^[0-9]+$ ]] && { num=$1; shift; }
title='' body='' jq='.' label=''
while [ $# -gt 0 ]; do case $1 in
  --title) title=$2; shift ;; --body) body=$2; shift ;; --body-file) body=$(cat "$2"); shift ;;
  --jq) jq=$2; shift ;; --add-label) label=$2; shift ;; esac; shift; done
save() { jq --argjson n "${num:-0}" --arg t "$title" --arg b "$body" --arg l "$label" "$1" "$DB" > "$DB.new" && mv "$DB.new" "$DB"; }
case $cmd in
  "issue list") jq '[.[] | select(.state == "open")]' "$DB" | jq -r "$jq" ;;
  "issue view") jq --argjson n "$num" '.[] | select(.number == $n)' "$DB" | jq -r "$jq" ;;
  "issue create") save '. + [{number: (length + 1), title: $t, state: "open", createdAt: (now | todate), labels: [], body: $b, comments: []}]' ;;
  "issue comment") save 'map(if .number == $n then .comments += [{body: $b}] else . end)' ;;
  "issue close") save 'map(if .number == $n then .state = "closed" else . end)' ;;
  "issue edit") save 'map(if .number == $n then .title = (if $t == "" then .title else $t end) | .labels += (if $l == "" then [] else [{name: $l}] end) else . end)' ;;
  "label create") ;;
  *) echo "stub gh: $cmd" >&2; exit 9 ;;
esac
STUB
chmod +x "$TMP/bin/pnpm" "$TMP/bin/gh"

fail() { echo "    x $1"; CURRENT_FAILED=1; }
test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name"; fi
}
fresh() { export DB="$TMP/db.json"; echo '[]' > "$DB"; }
adv() { local id a=(); for id in "$@"; do a+=("\"$id\":{\"github_advisory_id\":\"$id\",\"severity\":\"high\",\"module_name\":\"@x/leftpad\",\"title\":\"secret recipe\"}"); done; local IFS=,; echo "{\"advisories\":{${a[*]}}}"; }
day() { # day <pnpm の出力>
  echo "$1" > "$TMP/audit.json"
  RC=0
  PATH="$TMP/bin:$PATH" STUB_JSON="$TMP/audit.json" AUDIT_IGNORE_FILE=/dev/null bash "$HERE/../audit-report.sh" https://example/run > "$TMP/out" 2>&1 || RC=$?
}
is() { local got; got=$(jq -r "$1" "$DB"); [[ $got == "$2" ]] || fail "$3: 期待 [$2] 実際 [$got] $(cat "$TMP/out")"; }
OPEN='[.[] | select(.state == "open") | .title] | join("|")'
FOUND="[monitor] repo: audit で high 以上の脆弱性"
UNKNOWN="[monitor] repo: audit で脆弱性を調べられない"
DOWN='{"error":{"code":"pnpm","message":"fetch failed"}}'

t_lifecycle() {
  fresh
  day "$(adv GHSA-aaaa-bbbb-cccc)"
  [[ $RC == 1 ]] || fail "見つけた日の run が赤くない（exit $RC）"
  is "$OPEN" "$FOUND" "1 日目"
  is '.[0].body | contains("GHSA-aaaa-bbbb-cccc（@x/leftpad、high）") and contains("https://example/run") and (contains("secret recipe") | not)' true "本文"
  day "$(adv GHSA-aaaa-bbbb-cccc)"; day "$(adv GHSA-aaaa-bbbb-cccc)"
  is length 1 "同じ件が続いても Issue は 1 件"
  is '.[0].comments | length' 0 "同じ件ではコメントも足さない"
  day "$(adv GHSA-aaaa-bbbb-cccc GHSA-dddd-eeee-ffff)"
  is length 1 "別の件が増えても Issue は 1 件"
  is '.[0].comments[-1].body // "" | contains("GHSA-dddd-eeee-ffff")' true "増えた件はコメントで知らせる"
  day "$DOWN"
  is "$OPEN" "$FOUND|$UNKNOWN" "調べられない日に、見つけた Issue を閉じない"
  day "$(adv)"
  [[ $RC == 0 ]] || fail "直った日の run が緑でない（exit $RC）"
  is "$OPEN" "" "直ったら両方閉じる"
}
t_unknown_is_disproved_by_a_finding() {
  fresh; day "$DOWN"; is "$OPEN" "$UNKNOWN" "調べられない"
  [[ $RC == 1 ]] || fail "調べられない日の run が赤くない（exit $RC）"
  day "$(adv GHSA-aaaa-bbbb-cccc)"; is "$OPEN" "$FOUND" "調べられたら入れ替わる"
}
t_wired() {
  local wf; wf=$(cat "$ROOT/.github/workflows/security-alerts.yml")
  [[ $wf == *"bash scripts/ci/audit-report.sh"* ]] || fail "security-alerts.yml が audit-report.sh を流していない"
  grep -qE '^    - cron: "[0-9]+ [0-9]+ \* \* \*"' <<<"$wf" || fail "毎日の予定が無い"
  # 先の step（GitHub のアラート）が赤い日も、3 つの step が全部走る
  # shellcheck disable=SC2016
  [[ $(sed -n '/pnpm\/action-setup@/,$p' <<<"$wf" | grep -cF 'if: ${{ !cancelled() && github.event_name != '"'pull_request'"' }}') == 3 ]] || fail "アラートが赤い日に main の audit が走らない"
}

test_case "Issue は 1 件だけ立ち、続く日に増えず、直ったら閉じる" t_lifecycle
test_case "調べられない日は別の Issue。見つかったら入れ替わる" t_unknown_is_disproved_by_a_finding
test_case "security-alerts.yml が毎日流す" t_wired

echo; echo "passed: $PASS  failed: $FAIL"
[[ $FAIL == 0 ]]
