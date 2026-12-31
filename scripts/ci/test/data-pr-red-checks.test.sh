#!/usr/bin/env bash
# Tests for scripts/ci/data-pr-red-checks.sh（#1278）。gh は stub で、API の応答をファイルから返す。
#   bash scripts/ci/test/data-pr-red-checks.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PASS=0; FAIL=0
TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT
mkdir -p "$TMP/bin"
cat > "$TMP/bin/gh" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  "pr view 7 --json headRefOid -q .headRefOid") echo abc ;;
  "api repos/o/r/actions/runs?head_sha=abc&"*) cat "$D/runs.json" ;;
  "api repos/o/r/actions/runs/"*/jobs*) id=${2#*/runs/}; cat "$D/jobs-${id%%/*}.json" ;;
  *) echo "stub gh: $*" >&2; exit 9 ;;
esac
STUB
chmod +x "$TMP/bin/gh"

fail() { echo "    x $1"; CURRENT_FAILED=1; }
test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name"; fi
}
fresh() { D="$TMP/$1"; mkdir -p "$D"; export D; }
# wf <run id> <workflow id> <run number> <name> <conclusion か null>
wf() { jq -nc --argjson i "$1" --argjson w "$2" --argjson n "$3" --arg name "$4" --argjson c "$5" '{id: $i, workflow_id: $w, run_number: $n, name: $name, conclusion: $c, html_url: "https://x/runs/\($i)"}'; }
runs() { printf '%s\n' "$@" | jq -s '{workflow_runs: .}' > "$D/runs.json"; }
job() { jq -nc --arg n "$1" --arg s "$2" --argjson c "$3" '{name: $n, status: $s, conclusion: $c, html_url: "https://x/job/\($n)"}'; }
jobs() { local id=$1; shift; printf '%s\n' "$@" | jq -s '{jobs: .}' > "$D/jobs-$id.json"; }
run() { RC=0; OUT=$(PATH="$TMP/bin:$PATH" GITHUB_REPOSITORY=o/r bash "$HERE/../data-pr-red-checks.sh" 7 2>&1) || RC=$?; [[ $RC == 0 ]] || fail "exit $RC: $OUT"; }
has() { [[ $OUT == *"$1"* ]] || fail "[$1] が無い: $OUT"; }
hasnt() { [[ $OUT != *"$1"* ]] || fail "[$1] が在る: $OUT"; }

t_names_red_checks() {
  fresh red
  runs "$(wf 1 10 5 CI null)" "$(wf 2 20 5 Security '"failure"')" "$(wf 3 20 4 Security '"cancelled"')" "$(wf 4 30 5 'PR body' '"success"')"
  jobs 1 "$(job lint completed '"success"')" "$(job check in_progress null)"
  jobs 2 "$(job audit completed '"failure"')" "$(job gitleaks completed '"success"')" "$(job issue-secrets completed '"skipped"')"
  run
  has '#7'
  # shellcheck disable=SC2016
  has '赤い検査:
- `audit`（failure）: https://x/job/audit'
  # shellcheck disable=SC2016
  has 'まだ終わっていない検査:
- `check`: https://x/job/check'
  hasnt gitleaks; hasnt issue-secrets; hasnt lint; hasnt 調べられなかった
}
t_run_without_jobs() { fresh nojobs; runs "$(wf 1 10 5 CI '"action_required"')"; echo '{"jobs":[]}' > "$D/jobs-1.json"; run; has "- CI（action_required）: https://x/runs/1"; }
t_nothing_red() { fresh none; echo '{"workflow_runs":[]}' > "$D/runs.json"; run; has "赤い検査は無い"; has "0 件"; }
t_unreadable() {
  fresh gone; run; has "赤い検査を調べられなかった"; hasnt "赤い検査は無い"
  echo '{"message":"x"}' > "$D/runs.json"; run; has "赤い検査を調べられなかった"; hasnt "赤い検査は無い"
}

test_case "赤い検査と終わっていない検査の名前と URL を出す（最後の run だけ）" t_names_red_checks
test_case "job の無い run は run の名前で出す" t_run_without_jobs
test_case "赤が無ければ、無いと言う" t_nothing_red
test_case "調べられないときは「赤は無い」と言わない" t_unreadable

echo; echo "passed: $PASS  failed: $FAIL"
[[ $FAIL == 0 ]]
