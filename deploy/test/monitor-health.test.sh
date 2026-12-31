#!/usr/bin/env bash
# Tests for deploy/monitor/health.sh (Issue #135). No root, no docker, no nginx, no network: paths are rooted at a
# temp dir through env vars, and docker/systemctl/df/curl are stubs on PATH that record their arguments and answer
# from STUB_HANDLER.
#   bash deploy/test/monitor-health.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/../monitor/health.sh"
PASS=0; FAIL=0
ME=$(id -un)

TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT
BIN="$TMP/bin"; mkdir -p "$BIN"
for cmd in docker systemctl df curl; do
  cat > "$BIN/$cmd" <<STUB
#!/usr/bin/env bash
echo "$cmd \$*" >> "\$STUB_LOG"
if [ -n "\${STUB_HANDLER:-}" ]; then "\$STUB_HANDLER" "$cmd" "\$@"; fi
STUB
  chmod +x "$BIN/$cmd"
done

fail() { echo "    x $1"; CURRENT_FAILED=1; }
assert_eq() { [[ "$2" == "$1" ]] || fail "$3: expected [$1] got [$2]"; }
assert_exists() { [[ -e "$1" ]] || fail "$2: expected $1 to exist"; }
assert_missing() { [[ ! -e "$1" ]] || fail "$2: expected $1 to NOT exist"; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "$3: expected to contain [$2] in: $1"; }
assert_not_contains() { [[ "$1" != *"$2"* ]] || fail "$3: expected NOT to contain [$2] in: $1"; }

# Default handler: everything healthy. Individual tests override pieces through env vars read by the handler.
cat > "$TMP/handler" <<'H'
#!/usr/bin/env bash
cmd=$1; shift
case "$cmd" in
  docker)   # docker inspect -f {{.State.Health.Status}} <name>
    name=${*: -1}
    case "$name" in
      giinrecord-web-1)         echo "${H_WEB-healthy}" ;;
      giinrecord-web-staging-1) echo "${H_STAGING-healthy}" ;;
      *) echo "Error: No such object: $name" >&2; exit 1 ;;
    esac ;;
  systemctl) echo "${H_NGINX:-active}"; [ "${H_NGINX:-active}" = active ] ;;
  df) printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 100 %s 0 %s%% /\n' "${H_DISK:-40}" "${H_DISK:-40}" ;;
  curl)
    # record the body sent to the API (-d @file) and the URL; answer from H_API_* env
    url=${*: -1}
    body=""; out=/dev/stdout
    for ((i=1;i<=$#;i++)); do
      [[ "${!i}" == "-d" ]] && { j=$((i+1)); body=${!j}; }
      [[ "${!i}" == "-o" ]] && { j=$((i+1)); out=${!j}; }
    done
    [ -n "$body" ] && cat "${body#@}" >> "$STUB_LOG.api" && echo >> "$STUB_LOG.api"
    echo "$url" >> "$STUB_LOG.urls"
    if [[ "$url" == *"/issues?"* ]]; then echo "${H_API_LIST:-[]}" > "$out"; else echo "${H_API_RESP:-{\"number\": 42}}" > "$out"; fi
    printf '200' ;;
esac
H
chmod +x "$TMP/handler"

# fresh <name> → P (prefix), LOG, a site dir with a fresh meta.json, an empty state dir
fresh() {
  P="$TMP/$1"; mkdir -p "$P"; LOG="$P/stub.log"; : > "$LOG"; rm -f "$LOG.api" "$LOG.urls"
  mkdir -p "$P/site/data" "$P/staging/data" "$P/state" "$P/home"
  touch "$P/site/data/meta.json" "$P/staging/data/meta.json"
  export STUB_LOG="$LOG" STUB_HANDLER="$TMP/handler"
  export MONITOR_LOG="$P/monitor.log" MONITOR_STATE_DIR="$P/state" MONITOR_TOKEN_FILE="$P/token" \
    MONITOR_SITE_DIR="$P/site" MONITOR_STAGING_DIR="$P/staging" MONITOR_LATEST_DIR="$P/home/monitor" \
    MONITOR_REPO="example/repo" MONITOR_OWNER="$ME" MONITOR_CHECKOUT_DIR="$P/nonexistent-checkout" \
    MONITOR_ANALYTICS_DIR="$P/analytics"
  mkdir -p "$P/analytics"
  # 既定は「直近 MONITOR_ANALYTICS_DAYS 日ぶん、すべて pv>0」= 正常。
  analytics_days 1 1 1
  unset H_WEB H_STAGING H_NGINX H_DISK H_API_LIST H_API_RESP
}
run_health() { PATH="$BIN:$PATH" bash "$SCRIPT" > "$P/out" 2>&1; }
with_token() { echo "github_pat_TESTONLY" > "$P/token"; chmod 600 "$P/token"; }

test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name"; fi
}

t_syntax() { bash -n "$SCRIPT" || fail "bash -n"; }

t_all_ok() {
  fresh ok
  run_health || fail "exit $? $(cat "$P/out")"
  assert_contains "$(cat "$P/monitor.log")" " OK" "log line"
  assert_exists "$P/home/monitor/latest.json" "latest.json written"
  assert_eq "600" "$(stat -c %a "$P/home/monitor/latest.json")" "latest.json mode"
  assert_contains "$(cat "$P/home/monitor/latest.json")" '"ok": true' "latest.json ok"
  assert_contains "$(cat "$LOG")" "docker inspect" "containers checked"
  assert_contains "$(cat "$LOG")" "systemctl is-active nginx" "nginx checked"
  assert_not_contains "$(cat "$LOG")" "curl" "nothing reported when all is fine and no issue is open"
}

t_detects_each_failure() {
  fresh fails
  H_WEB=unhealthy H_NGINX=inactive H_DISK=91 run_health && fail "expected non-zero exit on failures"
  local log; log=$(cat "$P/monitor.log")
  assert_contains "$log" "container-web" "unhealthy web container"
  assert_contains "$log" "nginx" "nginx inactive"
  assert_contains "$log" "disk" "disk over threshold"
  assert_contains "$(cat "$P/home/monitor/latest.json")" '"ok": false' "latest.json not ok"
}

t_missing_container_is_a_failure() {
  fresh missing; rm -rf "$P/site"   # also: site dir missing
  H_STAGING="" run_health && fail "expected non-zero"
  assert_contains "$(cat "$P/monitor.log")" "container-web-staging" "missing staging container"
  assert_contains "$(cat "$P/monitor.log")" "site-production" "missing site dir"
}

t_stale_site_dir() {
  fresh stale
  touch -d "3 days ago" "$P/site/data/meta.json"
  run_health && fail "expected non-zero"
  assert_contains "$(cat "$P/monitor.log")" "site-production" "stale production data"
  assert_not_contains "$(cat "$P/monitor.log")" "site-staging" "staging still fresh"
}

t_no_token_fails_soft() {
  fresh notoken
  H_WEB=unhealthy run_health && fail "expected non-zero"
  assert_not_contains "$(cat "$LOG")" "curl" "no API call without token"
  assert_contains "$(cat "$P/out")$(cat "$P/monitor.log")" "token" "operator is told the token is absent"
}

t_reports_after_two_consecutive_failures_once() {
  fresh twice; with_token
  H_WEB=unhealthy run_health || true
  assert_not_contains "$(cat "$LOG")" "curl" "first failure: not reported yet"
  H_WEB=unhealthy run_health || true
  assert_contains "$(cat "$LOG.urls")" "/repos/example/repo/issues" "second failure: reported"
  local api; api=$(cat "$LOG.api")
  assert_contains "$api" '"title": "[monitor] vps: container-web"' "issue title"
  assert_contains "$api" '"labels": ["monitor"]' "label monitor"
  assert_not_contains "$api" "$P" "no local paths in the body"
  assert_exists "$P/state/issue.container-web" "issue number remembered"
  assert_eq "42" "$(cat "$P/state/issue.container-web")" "issue number"
  : > "$LOG"; rm -f "$LOG.urls" "$LOG.api"
  H_WEB=unhealthy run_health || true
  assert_not_contains "$(cat "$LOG")" "curl" "third failure: no duplicate issue"
}

t_dedups_by_title_when_state_lost() {
  fresh dedup; with_token
  H_WEB=unhealthy run_health || true
  H_API_LIST='[{"number": 7, "title": "[monitor] vps: container-web"}]' H_WEB=unhealthy run_health || true
  local urls; urls=$(cat "$LOG.urls")
  assert_contains "$urls" "/issues?" "open issues listed"
  assert_eq "1" "$(wc -l < "$LOG.urls" | tr -d ' ')" "no create call when an open issue with the same title exists"
  assert_eq "7" "$(cat "$P/state/issue.container-web")" "existing issue adopted"
}

t_closes_on_recovery() {
  fresh recover; with_token
  echo 42 > "$P/state/issue.container-web"; echo 2 > "$P/state/fails.container-web"
  run_health || fail "exit $? $(cat "$P/out")"
  local urls; urls=$(cat "$LOG.urls")
  assert_contains "$urls" "/repos/example/repo/issues/42/comments" "recovery comment"
  assert_contains "$urls" "/repos/example/repo/issues/42" "issue patched"
  assert_contains "$(cat "$LOG.api")" '"state": "closed"' "closed"
  assert_missing "$P/state/issue.container-web" "state cleared"
  assert_missing "$P/state/fails.container-web" "failure counter cleared"
}

t_curl_failure_does_not_abort() {
  fresh curlfail; with_token
  cat > "$P/badhandler" <<'H'
#!/usr/bin/env bash
case "$1" in docker) echo unhealthy ;; systemctl) echo active ;; df) printf 'x\n/ 1 1 1 10%% /\n' ;; curl) exit 7 ;; esac
H
  chmod +x "$P/badhandler"
  echo 1 > "$P/state/fails.container-web"
  STUB_HANDLER="$P/badhandler" run_health && fail "expected non-zero"
  assert_contains "$(cat "$P/monitor.log")" "container-web" "failure still logged"
  assert_missing "$P/state/issue.container-web" "no bogus issue number stored"
}

t_refuses_symlinked_latest_dir() {
  fresh symlink
  mkdir -p "$P/elsewhere"; ln -s "$P/elsewhere" "$P/home/monitor"
  run_health && fail "expected non-zero"
  assert_missing "$P/elsewhere/latest.json" "nothing written through the symlink"
}


# #333: allowlist の安全性は「checkout を giinops が書けない」前提の上に立つ。前提そのものを監視する。
t_checkout_owner_absent_is_ok() {
  fresh chkabsent
  run_health || fail "exit $? $(cat "$P/out")"
  assert_contains "$(cat "$P/monitor.log")" " OK" "checkout が無い構成では何も言わない"
}

# ALL_CHECKS から漏れたチェックは「ログには出るが Issue にならない」＝実質無いのと同じになる。
# 検出できるチェック名がすべて報告経路（ALL_CHECKS）に載っていることを、健康診断そのものに問う。
t_every_failable_check_is_reportable() {
  fresh reportable
  local declared detected
  declared=$(sed -n 's/^ALL_CHECKS=(\(.*\))$/\1/p' "$SCRIPT" | tr ' ' '\n' | sort -u)
  # failure "<name>" / failure <name> の第1引数を実装から拾う
  detected=$(grep -oE 'failure "?[a-z-]+' "$SCRIPT" | sed -e 's/failure "\?//' \
    | grep -v '^\$' | sort -u)
  local missing
  missing=$(comm -13 <(echo "$declared") <(echo "$detected"))
  [ -z "$missing" ] || fail "ALL_CHECKS に載っていない（=Issue にならない）チェックがある: $(echo "$missing" | tr '\n' ' ')"
}

t_checkout_owner_foreign_file_is_a_failure() {
  fresh chkforeign
  # テストは非 root なので「root 所有の checkout」は作れない。代わりに
  # 「自分が所有するファイルがある」= find ! -user root が非空、という同じ条件を作る。
  export MONITOR_CHECKOUT_DIR="$P/checkout"
  mkdir -p "$P/checkout/deploy"; echo x > "$P/checkout/deploy/docker-compose.yml"
  run_health && fail "expected non-zero when the checkout has non-root files"
  assert_contains "$(cat "$P/monitor.log")" "checkout-owner" "checkout-owner を異常として報告する"
}

# ------------------------------------------------------------------------------------------------------------
# #1184: PV の計器が 39 日間、無言で壊れていた。設置済み daily.sh が改名前のログ名を読み、
# 0 行の TSV を書いて exit 0 で成功報告していた。cron は毎日発火し TSV も毎日できていたので
# どの計器も赤くならなかった。**「0 件」と「測れなかった」が区別されていなかった**（#757 / #1158 と同じ型）。
#
# daily.sh 側は非 0 で落ちるようにしたが、その非 0 は cron ログに入るだけで誰も読まない。
# **連続 0 行を声にする**のがこの check の仕事。新しい入口は作らず health.sh に寄せる（#1110 の軸）。
#
# analytics_days <pv> <pv> ...  → 直近 N 日ぶんの TSV を作る（引数の順＝新しい日から過去へ）。
# 引数が "-" ならその日の TSV を作らない（= cron が走らなかった／daily.sh が exit 3 した日）。
analytics_days() {
  local i=0 pv
  rm -f "$P/analytics"/*.tsv
  for pv in "$@"; do
    local day; day=$(date -u -d "$i days ago" +%F)
    i=$((i + 1))
    [ "$pv" = "-" ] && continue
    {
      printf 'date\tpage\treferrer\tpv\n'
      printf '# %s\tpv=%s\tpages=1\tper-page=%s.00\n' "$day" "$pv" "$pv"
      if [ "$pv" -gt 0 ]; then printf '%s\t/\t-\t%s\n' "$day" "$pv"; fi
    } > "$P/analytics/$day.tsv"
  done
}

# health.sh の既定の日数を**その行から読む**。テストが 3 を別に持つと、#1192 の「同じ数が 5 か所」の 6 か所目になる。
analytics_days_default() {
  # shellcheck disable=SC2016  # ${…} は health.sh の行の綴りで、sed に逐語で渡す
  sed -n 's/^ANALYTICS_DAYS="\${MONITOR_ANALYTICS_DAYS:-\([0-9][0-9]*\)}"$/\1/p' "$SCRIPT"
}

# #1192: 「連続 N 日 0 で鳴る」の N を広げる変異（3 → 30）は、既存のテスト全部が緑のまま通った（PR #1188 のレビュアーが実測）。
# 広げると #1184 の 39 日の事故が再発しても 1 か月黙る。性質で釘を打つ: 7 日連続 0 ＋ 8 日前に 1 日だけ PV が在る形は**鳴らなければならない**。
# N を 8 以上に広げると 8 日前の 1 日が窓に入って黙る → このテストが赤になる。N そのものは書かない（上の helper からも読まない）。
t_analytics_widening_the_window_hides_the_39_day_outage() {
  fresh anwide
  analytics_days 0 0 0 0 0 0 0 9
  run_health && fail "7 日連続 0 を成功として扱っている（窓を広げすぎ。#1184 の 39 日なら 1 か月黙る）"
  assert_contains "$(cat "$P/monitor.log")" "0 page views in" "連続 0 を「0 件」として報告する"
}

# #1192: 同じ N が docs 2 か所（docs/ops/monitoring.md・docs/ops/analytics.md）にも書かれている。片方だけ動くと矛盾する。
# health.sh の値を正にして、docs がその数を言っていることを見る（docs の数は散文なので、ここで機械に突き合わせる）。
t_analytics_days_default_matches_the_docs() {
  local n; n=$(analytics_days_default)
  [ -n "$n" ] || fail "health.sh から ANALYTICS_DAYS の既定を読めない（行の形が変わった。helper の sed を直す）"
  grep -q "直近 $n 日（\`MONITOR_ANALYTICS_DAYS\`）" "$HERE/../../docs/ops/monitoring.md" || fail "docs/ops/monitoring.md の analytics の行が「直近 $n 日（MONITOR_ANALYTICS_DAYS）」と言っていない"
  grep -q "直近 $n 日の TSV がぜんぶ" "$HERE/../../docs/ops/analytics.md" || fail "docs/ops/analytics.md が「直近 $n 日の TSV がぜんぶ」と言っていない"
}

t_analytics_ok_when_recent_days_have_page_views() {
  fresh anok
  analytics_days 5 3 9
  run_health || fail "exit $? $(cat "$P/out")"
  assert_contains "$(cat "$P/monitor.log")" " OK" "pv>0 の日が在れば何も言わない"
}

t_analytics_consecutive_zero_is_a_failure() {
  fresh anzero
  analytics_days 0 0 0
  run_health && fail "連続 0 行を成功として扱ってはいけない（これが 39 日続いた）"
  local log; log=$(cat "$P/monitor.log")
  assert_contains "$log" "analytics" "analytics を異常として報告する"
  # こちらは「測れて 0 件」。上の「測れていない」と**別の理由**で落ちること。
  local n; n=$(analytics_days_default)
  assert_contains "$log" "0 page views in $n/$n" "測れた日数つきで「0 件」と言っていない"
  assert_not_contains "$log" "no TSV" "測れているのに「測れていない」と言ってはいけない"
  assert_contains "$(cat "$P/home/monitor/latest.json")" '"analytics"' "latest.json にも出る"
}

t_analytics_one_quiet_day_is_not_a_failure() {
  fresh anquiet
  # 小さなサイトの静かな 1 日は在りうる。1 日だけの 0 で Issue を開けば騒がしくなる。
  analytics_days 0 4 7
  run_health || fail "exit $? $(cat "$P/out")"
  assert_not_contains "$(cat "$P/monitor.log")" "analytics" "1 日だけの 0 は異常にしない"
}

t_analytics_missing_tsv_is_a_failure() {
  fresh anmissing
  # TSV が 1 つも無い = cron が走っていない／daily.sh が exit 3 している。
  # 「0 件」ではなく「測れていない」。これも黙らせない。
  analytics_days - - -
  run_health && fail "TSV が無いのを成功として扱ってはいけない"
  local log; log=$(cat "$P/monitor.log")
  assert_contains "$log" "analytics" "不在も analytics の異常"
  # **理由まで見る。** 「0 件」と「測れていない」を分けるのがこの PBI の軸なのに、
  # 「analytics という語が在る」だけを見ていると両者が同じに見える——実測（#1184 の変異）:
  # `if [ "$found" = 0 ]` を `if false` に潰しても $nonzero も 0 なので別のメッセージで落ち、
  # **変異が 1 件も検出されなかった**。理由の逐語で釘を打つ。
  assert_contains "$log" "no TSV" "「測れていない」として報告していない（「0 件」と区別する）"
  assert_not_contains "$log" "0 page views" "TSV が無いのを「0 件」と言ってはいけない"
}

# 「無い構成もある」と黙っていたので、設置が外れても緑だった。VPS は 1 台で、集計はそこに在るはずのもの
t_analytics_not_installed_is_a_failure() {
  fresh anabsent
  rm -rf "$P/analytics"
  run_health && fail "集計の置き場が無いのを成功として扱ってはいけない"
  assert_contains "$(cat "$P/monitor.log")" "analytics: not installed" "置き場が無い"
  fresh anempty
  rm -f "$P/analytics"/*.tsv
  run_health && fail "TSV が 1 度も作られていないのを成功として扱ってはいけない"
  assert_contains "$(cat "$P/monitor.log")" "analytics: not installed" "TSV が 1 つも無い"
}

published() { jq -r "$1" "$P/site/.well-known/giinrecord-monitor.json"; }

# 公開するのは check の名前と時刻だけ。2 回続くまで載せない（Issue と同じ基準）
t_publishes_names_only_after_two_failures() {
  fresh pub
  H_WEB=unhealthy H_DISK=91 run_health || true
  assert_eq "" "$(published '.failures|join(",")')" "1 回だけの失敗は載せない"
  H_WEB=unhealthy H_DISK=91 run_health || true
  assert_eq "container-web,disk" "$(published '.failures|join(",")')" "2 回目で載る"
  assert_eq "analytics,checkedAt,failures" "$(published 'keys|join(",")')" "ほかの項目を足さない"
  assert_not_contains "$(cat "$P/site/.well-known/giinrecord-monitor.json")" "91" "測った値を公開しない"
  assert_eq "644" "$(stat -c %a "$P/site/.well-known/giinrecord-monitor.json")" "web のコンテナが読める"
  run_health || fail "exit $? $(cat "$P/out")"
  assert_eq "" "$(published '.failures|join(",")')" "直ったら消える"
}

t_publishes_which_kind_of_analytics_stop() {
  fresh pubkind
  run_health || fail "exit $? $(cat "$P/out")"
  assert_eq ok "$(published .analytics)" "動いている"
  analytics_days 0 0 0; run_health || true
  assert_eq zero "$(published .analytics)" "動いたが 0 件"
  analytics_days - - - - 5; run_health || true
  assert_eq stale "$(published .analytics)" "昔の TSV だけ在る"
  rm -f "$P/analytics"/*.tsv; run_health || true
  assert_eq missing "$(published .analytics)" "1 つも無い"
}

# 改名前の daily.sh が書き続けている形（見出しの 1 行だけ。要約行が無い）
t_analytics_header_only_tsv_is_zero() {
  fresh anheader
  local i
  for i in 0 1 2; do printf 'date\tpage\treferrer\tpv\n' > "$P/analytics/$(date -u -d "$i days ago" +%F).tsv"; done
  run_health && fail "見出しだけの TSV を成功として扱ってはいけない"
  assert_eq zero "$(published .analytics)" "0 件として出る"
}

t_refuses_symlinked_well_known() {
  fresh pubsymlink
  mkdir -p "$P/elsewhere"; ln -s "$P/elsewhere" "$P/site/.well-known"
  run_health && fail "expected non-zero"
  assert_missing "$P/elsewhere/giinrecord-monitor.json" "リンクの先に書かない"
}

# **「開くはず」ではなく、実際に開いた証拠を出す。** 人工的に連続 0 行を作り、
# 2 回連続で POST /issues が飛び、本文と題が analytics であることを逐語で確かめる。
t_analytics_zero_actually_opens_an_issue() {
  fresh anissue; with_token
  analytics_days 0 0 0
  run_health || true
  assert_not_contains "$(cat "$LOG")" "curl" "1 回目はまだ開かない"
  run_health || true
  assert_contains "$(cat "$LOG.urls" 2>/dev/null || true)" "/repos/example/repo/issues" "2 回目で Issue API を叩く"
  # **`$(cat <無いファイル>)` は set -e でスイート全体を殺す。** 変異で API が呼ばれなくなると
  # $LOG.api が作られず、ここで**検出済みの失敗を報告する前に**スクリプトが死ぬ——
  # 実測（#1184 の変異テスト）: `check_analytics` の呼び出しを潰す変異で
  # 「x 2 回目で Issue API を叩く」は出るのに **FAIL 行が出ず、残り 2 本も走らなかった**。
  # **落ちたことが見えない失敗は、守っていないのと同じ。** 不在を空文字として読む。
  local api; api=$(cat "$LOG.api" 2>/dev/null || true)
  assert_contains "$api" '"title": "[monitor] vps: analytics"' "題は analytics"
  assert_contains "$api" '"labels": ["monitor"]' "label monitor"
  assert_not_contains "$api" "$P" "本文にローカルパスを出さない"
  assert_eq "42" "$(cat "$P/state/issue.analytics" 2>/dev/null || true)" "Issue 番号を覚える"
}

t_analytics_recovers_and_closes() {
  fresh anrecover; with_token
  echo 42 > "$P/state/issue.analytics"; echo 2 > "$P/state/fails.analytics"
  analytics_days 11 2 3
  run_health || fail "exit $? $(cat "$P/out")"
  assert_contains "$(cat "$LOG.api")" '"state": "closed"' "PV が戻れば close する"
  assert_missing "$P/state/issue.analytics" "状態を消す"
}

# 0 行の判定を「ファイルの行数」でやると、ヘッダ＋要約行の 2 行が在るので永遠に 0 にならない
# （これが 39 日の片方の原因そのもの）。pv の値を読んでいることを、行数が同じで pv が違う形で問う。
t_analytics_reads_pv_not_line_count() {
  fresh anpv
  analytics_days 0 0 0
  assert_eq "2" "$(wc -l < "$P/analytics/$(date -u +%F).tsv" | tr -d ' ')" "0 の日も 2 行は在る（前提の確認）"
  run_health && fail "2 行在ることを根拠に緑にしてはいけない"
  assert_contains "$(cat "$P/monitor.log")" "analytics" "pv の値を見ている"
}

test_case "health.sh: bash -n" t_syntax
test_case "正常: OK をログし latest.json（600）を書き、API は呼ばない" t_all_ok
test_case "異常: コンテナ unhealthy・nginx inactive・ディスク>85% をそれぞれ検出" t_detects_each_failure
test_case "異常: コンテナ不在・rsync 先不在も異常" t_missing_container_is_a_failure
test_case "異常: rsync 先の meta.json が 48 時間より古い" t_stale_site_dir
test_case "トークン無し: 通知せず fail soft（ログに記録）" t_no_token_fails_soft
test_case "通知: 2 回連続で初めて Issue 作成、3 回目は重複させない" t_reports_after_two_consecutive_failures_once
test_case "通知: 状態ファイルが無くても同名の open Issue があれば作らない" t_dedups_by_title_when_state_lost
test_case "復旧: コメントして close、状態を消す" t_closes_on_recovery
test_case "通知失敗: curl が失敗しても監視は続く" t_curl_failure_does_not_abort
test_case "latest.json: 置き場がシンボリックリンクなら書かない" t_refuses_symlinked_latest_dir
test_case "報告: 検出できるチェックはすべて ALL_CHECKS に載っている" t_every_failable_check_is_reportable
test_case "checkout: 無い構成では何も言わない" t_checkout_owner_absent_is_ok
test_case "checkout: root 以外が所有するファイルがあれば異常（#333 の前提）" t_checkout_owner_foreign_file_is_a_failure
test_case "analytics: 直近に pv>0 の日が在れば何も言わない" t_analytics_ok_when_recent_days_have_page_views
test_case "analytics: 連続 0 行は異常（#1184 の 39 日）" t_analytics_consecutive_zero_is_a_failure
test_case "analytics: 1 日だけの 0 は異常にしない（静かな日は在りうる）" t_analytics_one_quiet_day_is_not_a_failure
test_case "analytics: 窓を広げる変異（3 → 30）が黙る形を鳴らす（#1192。7 日連続 0 ＋ 8 日前だけ PV）" t_analytics_widening_the_window_hides_the_39_day_outage
test_case "analytics: 既定の日数は health.sh が正で、docs 2 か所が同じ数を言う（#1192）" t_analytics_days_default_matches_the_docs
test_case "analytics: TSV が 1 つも無い（cron が走っていない）も異常" t_analytics_missing_tsv_is_a_failure
test_case "analytics: 未設置（置き場が無い・TSV が 1 つも無い）は異常 (#1196)" t_analytics_not_installed_is_a_failure
test_case "analytics: 見出しだけの TSV は 0 件として異常 (#1196)" t_analytics_header_only_tsv_is_zero
test_case "公開: 2 回続いた check の名前だけを .well-known に出す (#1196)" t_publishes_names_only_after_two_failures
test_case "公開: 集計の未設置・古い・0 件を区別して出す (#1196)" t_publishes_which_kind_of_analytics_stop
test_case "公開: .well-known がシンボリックリンクなら書かない" t_refuses_symlinked_well_known
test_case "analytics: 連続 0 行で Issue が実際に開く（開いた証拠）" t_analytics_zero_actually_opens_an_issue
test_case "analytics: PV が戻れば Issue を close する" t_analytics_recovers_and_closes
test_case "analytics: 判定は pv の値。行数（ヘッダ＋要約で常に 2 行）ではない" t_analytics_reads_pv_not_line_count

echo; echo "passed: $PASS  failed: $FAIL"
[[ $FAIL == 0 ]]
