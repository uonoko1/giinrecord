#!/usr/bin/env bash
# Tests for scripts/ci/etl-auto-merge-gate.sh (Issue #1227).
# 本物の git リポジトリを 2 つ（bare な「リモート」と作業ツリー）作って、
# **日次 ETL が data/ を書いて枝を切った**状況を再現する。
#   bash scripts/ci/test/etl-auto-merge-gate.test.sh
#
# **両側を見る**（作業合意）: 止めるべき形で止まることと、止めるべきでない形で止まらないこと。
# 片側だけだと「何も armed にしない門」も緑になる（それは退行である）。
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$HERE/../etl-auto-merge-gate.sh"
PASS=0; FAIL=0
TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT

fail() { echo "    x $1"; CURRENT_FAILED=1; }
assert_eq() { [[ "$2" == "$1" ]] || fail "$3: expected [$1] got [$2]"; }
assert_contains() { [[ "$1" == *"$2"* ]] || fail "$3: expected to contain [$2] in:
$1"; }
assert_not_contains() { [[ "$1" != *"$2"* ]] || fail "$3: expected NOT to contain [$2] in:
$1"; }
test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name"; fi
}

git_q() { git -c user.email=etl@test -c user.name=etl "$@"; }

# 本番と同じ形: bare なリモート（origin）＋ ETL が checkout した作業ツリー。
# data/unmatched/ を 3 回次ぶん置く（#1229 が消したのと同じ形のファイル）。
setup() {
  rm -rf "$TMP/remote" "$TMP/work" "$TMP/seed"
  git init -q --bare -b main "$TMP/remote"
  git init -q -b main "$TMP/seed"
  (
    cd "$TMP/seed"
    mkdir -p data/unmatched data/bills
    printf '{"v":1}\n' > data/meta.json
    printf '[{"id":"a"}]\n' > data/bills/index.json
    for s in 202 203 221; do printf '[{"row":%s}]\n' "$s" > "data/unmatched/$s.json"; done
    git add -A
    git_q commit -qm base
    git_q remote add origin "$TMP/remote"
    git_q push -q origin main
  )
  git clone -q "$TMP/remote" "$TMP/work"
  WORK=$TMP/work
}

# ETL が data/ を書いて枝を切る（本番の etl.yml と同じ手順）。
branch_with() {
  (
    cd "$WORK"
    git switch -q -c data/refresh 2>/dev/null || git switch -q data/refresh
    "$@"
    git add -A data
    git_q commit -qm "data: refresh test"
  )
}

run_gate() { (cd "$WORK" && "$SCRIPT" data/refresh 2>&1); }

# ---- 止めるべきでない形では止まらない（退行の検査） -------------------------

t_clean_refresh_arms() {
  setup
  branch_with bash -c 'printf "[{\"row\":221},{\"row\":222}]\n" > data/unmatched/221.json'
  local out rc=0
  out=$(run_gate) || rc=$?
  assert_eq 0 "$rc" "ふつうの refresh（行が増えただけ）は exit 0 で armed になる"
  assert_contains "$out" "auto-merge を付ける" "判定が出ている"
  assert_contains "$out" "消えたファイルも 0 件" "母数つきで 0 件と言っている"
}

t_new_file_arms() {
  setup
  branch_with bash -c 'printf "[{\"row\":205}]\n" > data/unmatched/205.json'
  local out rc=0
  out=$(run_gate) || rc=$?
  assert_eq 0 "$rc" "回次別ファイルが増えた refresh も armed になる（増えるのは喪失ではない）"
}

t_no_diff_arms_but_says_zero_is_measured() {
  setup
  (cd "$WORK" && git switch -q -c data/refresh)
  local out rc=0
  out=$(run_gate) || rc=$?
  assert_eq 0 "$rc" "差分が無ければ armed になる"
  # #757: 「0 件だった」と「数えていない」が出力で区別できること。
  assert_contains "$out" "母数 0" "母数 0 を明示している（数えていないのではない）"
}

# ---- 止めるべき形で止まる ---------------------------------------------------

t_deleted_file_withholds() {
  setup
  branch_with bash -c 'rm data/unmatched/202.json'
  local out rc=0
  out=$(run_gate) || rc=$?
  assert_eq 10 "$rc" "data/ からファイルが消えたら exit 10（armed にしない）"
  assert_contains "$out" "auto-merge を付けない" "判定が出ている"
  assert_contains "$out" "data/unmatched/202.json" "消えたファイルを名指ししている"
  assert_contains "$out" "うち消えた（D） | 1" "件数を母数と並べて出している"
}

t_many_deleted_files_withholds_and_lists_all() {
  # #1229 と同じ形（回次別ファイルが複数まとめて消える）。
  setup
  branch_with bash -c 'rm data/unmatched/202.json data/unmatched/203.json'
  local out rc=0
  out=$(run_gate) || rc=$?
  assert_eq 10 "$rc" "複数消えても exit 10"
  assert_contains "$out" "data/unmatched/202.json" "1 本目を名指ししている"
  assert_contains "$out" "data/unmatched/203.json" "2 本目も名指ししている（1 件だけ出して満足しない）"
}

t_hold_file_withholds_and_prints_reason() {
  setup
  branch_with bash -c 'printf "なぜ止めているか: #1229 の 493 行\n" > data/.refresh-hold'
  local out rc=0
  out=$(run_gate) || rc=$?
  assert_eq 10 "$rc" "停止ファイルが在れば exit 10（消えたファイルが 0 件でも）"
  assert_contains "$out" "停止ファイルが在る" "停止ファイルを名指ししている"
  assert_contains "$out" "#1229 の 493 行" "**書かれた理由を本文ごと出している**（人が読める。#1056）"
}

t_hold_file_on_main_withholds() {
  # 置いたのが main 側でも効く（枝は data/ を書き換えるだけなので引き継がれる）。
  setup
  (
    cd "$TMP/seed"
    printf "main 側に置いた理由\n" > data/.refresh-hold
    git add -A; git_q commit -qm hold; git_q push -q origin main
  )
  (cd "$WORK" && git_q pull -q --ff-only origin main)
  branch_with bash -c 'printf "[{\"row\":221},{\"row\":9}]\n" > data/unmatched/221.json'
  local out rc=0
  out=$(run_gate) || rc=$?
  assert_eq 10 "$rc" "main に置いた停止ファイルも効く"
  assert_contains "$out" "main 側に置いた理由" "理由が出ている"
}

t_removing_hold_file_arms_again() {
  # 受け入れ条件 3「停止を解除したら、いままでどおり auto-merge が付く」。
  setup
  (
    cd "$TMP/seed"
    printf "とりあえず止める\n" > data/.refresh-hold
    git add -A; git_q commit -qm hold; git_q push -q origin main
  )
  (cd "$WORK" && git_q pull -q --ff-only origin main)
  # **消したこと自体は「消えたファイル」に数えない**——
  # 停止ファイルは記録ではないので、解除が永久に自分を止めてはならない。
  branch_with bash -c 'rm data/.refresh-hold'
  local out rc=0
  out=$(run_gate) || rc=$?
  assert_eq 0 "$rc" "停止ファイルを消したら armed に戻る（解除が自分を止めない）"
  assert_contains "$out" "auto-merge を付ける" "判定が出ている"
}

# ---- ファイルの中で減った記録 -----------------------------------------------

# 甲は「会派の態度」が 2 件と、提出者になった議案が 1 件。乙は発言が 2 件。丙は県議で、6月と9月の会期に採決が 1 件ずつ。
setup_records() {
  setup
  (
    cd "$TMP/seed"
    mkdir -p data/members/h_2 data/bills/221 data/districts
    cat > data/members/h_1.json <<'J'
{"id":"h_1","name":"甲野 一","timeline":[
{"kind":"stance","session":221,"billId":"221-閣法-1"},
{"kind":"stance","session":221,"billId":"221-閣法-2"},
{"kind":"bill","session":221,"billId":"221-衆法-3"},
{"kind":"question","session":221,"answerDate":"2026-05-01"},
{"kind":"cabinetRole","role":"大臣","cabinet":105}]}
J
    cat > data/members/p_1.json <<'J'
{"id":"p_1","name":"丙野 三","timeline":[
{"kind":"localVote","sessionLabel":"6月定例会","rollCallId":"pref-39-06-20260630-第1号"},
{"kind":"localVote","sessionLabel":"9月定例会","rollCallId":"pref-39-09-20260930-第1号"}]}
J
    mkdir -p data/assemblies/pref-39/rollcalls/06 data/rollcalls/221
    cat > data/assemblies/pref-39/rollcalls/06/r6.json <<'J'
{"title":"予算","result":"可決","resultRaw":"〃","counts":{"yes":1,"no":1},"votes":[
{"memberId":"p_1","nameText":"丙野","value":{"raw":"○","legend":"賛成","mapped":"賛成"}},
{"memberId":"","nameText":"丁野","value":{"raw":"×","legend":"反対","mapped":"反対"}}]}
J
    echo '{"title":"条例","countsRaw":"賛成者数「36」"}' > data/assemblies/pref-39/rollcalls/06/r7.json
    echo '{"groups":[{"group":"A","yes":1,"no":0}],"votes":[{"memberId":"m_1","value":"賛成"}]}' > data/rollcalls/221/221-1.json
    echo '{"id":"h_2","name":"乙野 二","timeline":[]}' > data/members/h_2.json
    echo '{"id":"h_2","speeches":[{"kind":"speech","session":221},{"kind":"speech","session":221}]}' > data/members/h_2/speeches.json
    echo '{"shugiinGroupStance":{"date":"2026-04-01"}}' > data/bills/221/221-閣法-1.json
    echo '{"shugiinGroupStance":{"date":"2026-06-01"}}' > data/bills/221/221-閣法-2.json
    echo '{"submitterNames":["甲野一","丙野三"],"supporterNames":["己野"],"submitters":["h_1"],"supporters":["h_9"],"submitterGroups":["A"],"result":{"shugiin":"閉会中審査","sangiin":"可決"},"referral":{"sangiin":{"committee":"内閣"},"shugiin":{"unknownText":"読めない","noteText":"審査省略"}}}' > data/bills/221/221-衆法-3.json
    echo '[]' > data/unmatched-groups.json
    echo '{"0010000":{},"0010010":{}}' > data/districts/by-zip.json
    echo '[{"code":"01101"},{"code":"01102"}]' > data/districts/municipalities.json
    git add -A; git_q commit -qm records; git_q push -q origin main
  )
  (cd "$WORK" && git_q pull -q --ff-only origin main)
}

# $1 の JSON を、$2 の式（j を書き換える）で直す。
edit() {
  node -e 'const fs=require("fs");const [f,e]=process.argv.slice(1);const j=JSON.parse(fs.readFileSync(f,"utf8"));new Function("j",e)(j);fs.writeFileSync(f,JSON.stringify(j))' "$WORK/$1" "$2"
}
drop_stance() { edit data/members/h_1.json "j.timeline=j.timeline.filter(e=>e.kind!=='stance'||e.billId!=='$1')"; }
MOVED='j.groupChanges=[{from:"A",to:"B",lastSeen:"2026-05-01",firstSeen:"2026-07-01"}]'

# $1 期待する終了コード、$2 出力に在るはずの文。枝の変更は、呼ぶ側が先に作業ツリーに書く。
expect_gate() {
  local want=$1 text=$2 out rc=0
  branch_with true
  out=$(run_gate) || rc=$?
  assert_eq "$want" "$rc" "終了コード"
  assert_contains "$out" "$text" "出力"
}

t_stance_loss_withholds() {
  setup_records
  drop_stance 221-閣法-1
  drop_stance 221-閣法-2
  expect_gate 10 "- 減った: 会派の態度（推定） 第221回 2 件（甲野 一 2 → 0）"
}
t_loss_hidden_by_others_gain_withholds() {
  setup_records
  edit data/members/h_2/speeches.json 'j.speeches.pop()'
  edit data/members/h_1.json 'j.timeline.push({kind:"speech",session:221},{kind:"speech",session:221})'
  expect_gate 10 "減った: 発言 第221回 1 件（乙野 二 2 → 1）"
}
t_loss_hidden_by_other_session_withholds() {
  setup_records
  edit data/members/h_2/speeches.json 'j.speeches.forEach(e=>{e.session=222})'
  expect_gate 10 "減った: 発言 第221回 2 件（乙野 二 2 → 0）"
}
t_cabinet_role_loss_withholds() {
  setup_records
  edit data/members/h_1.json 'j.timeline.pop()'
  expect_gate 10 "減った: 内閣の役職 第105代内閣 1 件（甲野 一 1 → 0）"
}
t_cabinet_role_loss_hidden_by_next_cabinet_withholds() {
  setup_records
  edit data/members/h_1.json 'j.timeline.at(-1).cabinet=106'
  expect_gate 10 "減った: 内閣の役職 第105代内閣 1 件（甲野 一 1 → 0）"
}
t_local_loss_hidden_by_new_session_withholds() {
  setup_records
  edit data/members/p_1.json 'j.timeline[0].rollCallId="pref-39-12-20261224-第1号"'
  expect_gate 10 "減った: 地方議会の採決 pref-39-06 1 件（丙野 三 1 → 0）"
}
# $1 を $2 で直すと、$3 の減りとして止まる。
expect_value_loss() {
  setup_records
  edit "$1" "$2"
  expect_gate 10 "- 減った: $3"
}
LOCAL=data/assemblies/pref-39/rollcalls/06/r6.json
BILL=data/bills/221/221-衆法-3.json
t_local_value_turned_unknown_withholds() {
  expect_value_loss $LOCAL 'j.votes[0].value={raw:"不明",legend:"抽出不能"}' "assemblies/pref-39/rollcalls/06 の votes[].value.raw 1 件（r6 2 → 1）"
}
t_local_unmatched_cell_loss_withholds() { expect_value_loss $LOCAL 'j.votes.pop()' "assemblies/pref-39/rollcalls/06 の votes[].nameText 1 件（r6 2 → 1）"; }
t_local_counts_loss_withholds() { expect_value_loss $LOCAL 'delete j.counts' "assemblies/pref-39/rollcalls/06 の counts.yes 1 件（r6 1 → 0）"; }
t_local_result_blanked_withholds() { expect_value_loss $LOCAL 'j.result="";j.resultAbsent=true' "assemblies/pref-39/rollcalls/06 の result 1 件（r6 1 → 0）"; }
t_diet_tally_loss_withholds() { expect_value_loss data/rollcalls/221/221-1.json 'j.groups=[]' "rollcalls/221 の groups[].group 1 件（221-1 1 → 0）"; }
t_bill_one_house_loss_withholds() { expect_value_loss $BILL 'delete j.result.sangiin' "bills/221 の result.sangiin 1 件（221-衆法-3 1 → 0）"; }
t_local_raw_counts_loss_withholds() { expect_value_loss data/assemblies/pref-39/rollcalls/06/r7.json 'delete j.countsRaw' "assemblies/pref-39/rollcalls/06 の countsRaw 1 件（r7 1 → 0）"; }
t_bill_note_loss_withholds() { expect_value_loss $BILL 'delete j.referral.shugiin' "bills/221 の referral.shugiin.noteText 1 件（221-衆法-3 1 → 0）"; }
t_file_replaced_by_similar_one_withholds() {
  setup_records
  mv "$WORK/$LOCAL" "$WORK/data/assemblies/pref-39/rollcalls/06/r8.json"
  expect_gate 10 "- \`$LOCAL\`（消えた）"
}
t_values_filled_in_arm() {
  setup_records
  edit $LOCAL 'j.result="承認";j.counts.yes=2;j.votes[1].memberId="p_2";delete j.resultRaw;delete j.votes[0].memberId;j.votes.push({memberId:"p_3",nameText:"戊野",value:{raw:"○",legend:"賛成",mapped:"賛成"}})'
  edit $BILL 'delete j.result.shugiin;j.referral.shugiin={committee:"総務"};for(const k of ["submitterNames","supporterNames","submitters","supporters","submitterGroups"])j[k].pop()'
  edit data/assemblies/pref-39/rollcalls/06/r7.json 'delete j.countsRaw;j.counts={yes:36,no:0}'
  edit data/members/p_1.json 'j.timeline.push({kind:"localVote",sessionLabel:"12月定例会",rollCallId:"pref-39-12-20261224-第1号"});j.timeline[0].sessionLabel="第1回定例会"'
  expect_gate 0 "減った記録は 0 件"
}
t_answer_loss_withholds() {
  setup_records
  edit data/members/h_1.json 'delete j.timeline.find(e=>e.kind==="question").answerDate'
  expect_gate 10 "減った: 質問主意書の答弁 第221回 1 件（甲野 一 1 → 0）"
}
t_zip_loss_withholds() {
  setup_records
  edit data/districts/by-zip.json 'delete j["0010010"]'
  expect_gate 10 "減った: 選挙区の表 data/districts/by-zip.json 1 件（2 → 1）"
}
t_municipality_loss_withholds() {
  setup_records
  edit data/districts/municipalities.json 'j.pop()'
  expect_gate 10 "減った: 選挙区の表 data/districts/municipalities.json 1 件（2 → 1）"
}
t_gain_arms() {
  setup_records
  edit data/members/h_1.json 'j.timeline.push({kind:"stance",session:222,billId:"222-閣法-1"})'
  edit data/districts/by-zip.json 'j["0010020"]={}'
  expect_gate 0 "減った記録は 0 件"
}
t_move_arms() {
  setup_records
  drop_stance 221-閣法-2
  edit data/members/h_1.json "$MOVED"
  expect_gate 0 "止めない: 甲野 一 の会派の態度（推定） 第221回 1 件（会派を移ったと分かった）"
}
t_move_with_undated_bill_arms() {
  setup_records
  (cd "$WORK" && edit data/bills/221/221-閣法-1.json 'delete j.shugiinGroupStance.date' && git add -A data && git_q commit -qm undated && git_q push -q origin HEAD:main)
  drop_stance 221-閣法-1
  edit data/members/h_1.json "$MOVED"
  expect_gate 0 "止めない: 甲野 一 の会派の態度（推定） 第221回 1 件"
}
t_move_with_lost_bill_withholds() {
  setup_records
  drop_stance 221-閣法-2
  edit data/bills/221/221-閣法-2.json 'delete j.shugiinGroupStance'
  edit data/members/h_1.json "$MOVED"
  expect_gate 10 "減った: 会派の態度（推定） 第221回 1 件"
}
t_loss_before_move_withholds() {
  setup_records
  drop_stance 221-閣法-1
  edit data/members/h_1.json "$MOVED"
  expect_gate 10 "減った: 会派の態度（推定） 第221回 1 件（甲野 一 2 → 1）"
}
t_move_to_unknown_group_withholds() {
  setup_records
  drop_stance 221-閣法-2
  edit data/members/h_1.json "$MOVED"
  echo '[{"group":"B","memberIds":["h_1"]}]' > "$WORK/data/unmatched-groups.json"
  expect_gate 10 "減った: 会派の態度（推定） 第221回 1 件"
}
t_loss_after_known_move_withholds() {
  setup_records
  (cd "$WORK" && edit data/members/h_1.json "$MOVED" && git add -A data && git_q commit -qm moved && git_q push -q origin HEAD:main)
  branch_with drop_stance 221-閣法-2
  local rc=0
  run_gate >/dev/null || rc=$?
  assert_eq 10 "$rc" "前から分かっていた移籍は、今回の減りの理由にならない"
}
t_withdrawn_name_arms() {
  setup_records
  edit data/members/h_1.json 'j.timeline=j.timeline.filter(e=>e.kind!=="bill")'
  edit data/bills/221/221-衆法-3.json 'j.submitterNames.shift()'
  expect_gate 0 "止めない: 甲野 一 の議案 第221回 1 件（一次資料の提出者・賛成者から氏名が消えた）"
}
t_bill_loss_with_name_withholds() {
  setup_records
  edit data/members/h_1.json 'j.timeline=j.timeline.filter(e=>e.kind!=="bill")'
  expect_gate 10 "減った: 議案 第221回 1 件（甲野 一 1 → 0）"
}
t_reason_tells_how_to_pass() {
  setup_records
  branch_with drop_stance 221-閣法-1
  local out
  out=$(run_gate) || true
  out=${out#*"### 判定"}
  assert_contains "$out" "減った: 会派の態度（推定） 第221回 1 件（甲野 一 2 → 1）" "判定に、何が何件減ったかが在る"
  assert_contains "$out" "gh pr merge <番号> --squash" "判定に、正しい減少だったときの通し方が在る"
}
t_uncountable_fails_closed() {
  setup_records
  echo '{' > "$WORK/data/members/h_1.json"
  expect_gate 1 "減った記録を数えられなかった"
}

# ---- 検査が成立しなかったときは armed にしない（#757 / #943） ---------------

t_unresolvable_base_fails_closed() {
  setup
  branch_with bash -c 'printf "[{\"row\":1}]\n" > data/unmatched/221.json'
  local out rc=0
  out=$(cd "$WORK" && DEFAULT_BRANCH=no-such-branch "$SCRIPT" data/refresh 2>&1) || rc=$?
  assert_eq 1 "$rc" "土台が解決できなければ exit 1（0 件を見て armed にしない）"
  assert_contains "$out" "解決できない" "理由を言っている"
  assert_not_contains "$out" "auto-merge を付ける" "**armed の判定を出していない**"
}

t_usage() {
  local rc=0
  out=$("$SCRIPT" 2>&1) || rc=$?
  assert_eq 2 "$rc" "引数が無ければ exit 2"
}

# ---- 出力は人が読める場所に出る（#1056） -----------------------------------

t_writes_step_summary() {
  setup
  branch_with bash -c 'rm data/unmatched/202.json'
  local sum="$TMP/summary.md" rc=0
  (cd "$WORK" && GITHUB_STEP_SUMMARY="$sum" "$SCRIPT" data/refresh >/dev/null 2>&1) || rc=$?
  assert_eq 10 "$rc" "止めた"
  local body; body=$(cat "$sum")
  assert_contains "$body" "auto-merge を付けない" "GITHUB_STEP_SUMMARY に判定が書かれている"
  assert_contains "$body" "data/unmatched/202.json" "GITHUB_STEP_SUMMARY に消えたファイルが書かれている"
}

test_case "ふつうの refresh は armed になる（退行していない）" t_clean_refresh_arms
test_case "ファイルが増えた refresh も armed になる" t_new_file_arms
test_case "差分 0 件は母数 0 と明示して armed になる" t_no_diff_arms_but_says_zero_is_measured
test_case "data/ からファイルが消えたら armed にしない" t_deleted_file_withholds
test_case "複数消えたら全件名指しして armed にしない" t_many_deleted_files_withholds_and_lists_all
test_case "停止ファイルが在れば理由ごと出して armed にしない" t_hold_file_withholds_and_prints_reason
test_case "main に置いた停止ファイルも効く" t_hold_file_on_main_withholds
test_case "停止ファイルを消したら armed に戻る" t_removing_hold_file_arms_again
test_case "1 人の「会派の態度」が減ったら armed にしない" t_stance_loss_withholds
test_case "1 人の発言の減りを、ほかの人の増加が隠さない" t_loss_hidden_by_others_gain_withholds
test_case "ある回次の減りを、別の回次の増加が隠さない" t_loss_hidden_by_other_session_withholds
test_case "回次の無い内閣の役職が減っても armed にしない" t_cabinet_role_loss_withholds
test_case "前の内閣の役職の減りを、次の内閣の役職が隠さない" t_cabinet_role_loss_hidden_by_next_cabinet_withholds
test_case "県議の採決の減りを、新しい会期の採決が隠さない" t_local_loss_hidden_by_new_session_withholds
test_case "県議の賛否が「不明」に変わったら armed にしない" t_local_value_turned_unknown_withholds
test_case "名簿と結びつかない人の票が消えたら armed にしない" t_local_unmatched_cell_loss_withholds
test_case "県の公表した人数が消えたら armed にしない" t_local_counts_loss_withholds
test_case "議決結果が空になったら armed にしない" t_local_result_blanked_withholds
test_case "国会の採決の会派別の票数が消えたら armed にしない" t_diet_tally_loss_withholds
test_case "議案の片方の院の結果だけが消えたら armed にしない" t_bill_one_house_loss_withholds
test_case "読めなかった人数の原文が、値に替わらず消えたら armed にしない" t_local_raw_counts_loss_withholds
test_case "付託の「審査省略」が消えたら armed にしない" t_bill_note_loss_withholds
test_case "採決が 1 件消え、よく似た 1 件が増えたら armed にしない" t_file_replaced_by_similar_one_withholds
test_case "読めなかった欄が埋まり、会期の名前が変わり、行が増え、閉会中審査が終わっただけなら armed になる" t_values_filled_in_arm
test_case "質問は残ったまま答弁が消えたら armed にしない" t_answer_loss_withholds
test_case "郵便番号が減ったら armed にしない" t_zip_loss_withholds
test_case "市区町村が減ったら armed にしない" t_municipality_loss_withholds
test_case "記録が増えただけなら armed になる" t_gain_arms
test_case "会派を移ったと分かった日の態度の減りでは止まらない" t_move_arms
test_case "議決の日の無い議案も、移った人では止まらない" t_move_with_undated_bill_arms
test_case "移った人でも、議案の側の態度ごと消えたら armed にしない" t_move_with_lost_bill_withholds
test_case "移る前の日の態度が減ったら armed にしない" t_loss_before_move_withholds
test_case "対応表に無い会派へ移ったときの減りでは armed にしない" t_move_to_unknown_group_withholds
test_case "前から分かっていた移籍では、減りを見逃さない" t_loss_after_known_move_withholds
test_case "一次資料から氏名が消えた議案では止まらない" t_withdrawn_name_arms
test_case "氏名が在るのに消えた議案では armed にしない" t_bill_loss_with_name_withholds
test_case "判定に、減った内容と通し方が在る" t_reason_tells_how_to_pass
test_case "数えられなければ armed にせず失敗する" t_uncountable_fails_closed
test_case "土台が解決できなければ armed にせず失敗する" t_unresolvable_base_fails_closed
test_case "引数が無ければ使い方を出して exit 2" t_usage
test_case "判定と内訳を GITHUB_STEP_SUMMARY に書く" t_writes_step_summary

echo
echo "$PASS passed, $FAIL failed"
[[ $FAIL == 0 ]]
