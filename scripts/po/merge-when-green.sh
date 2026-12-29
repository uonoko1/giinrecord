#!/usr/bin/env bash
# merge-when-green.sh [--allow-nonrequired-red] [--no-review <理由>] <pr>
#   1. refuse unless the PR is OPEN and not a draft
#   1.5 refuse unless a reviewer's report is already on the PR (#1006, #1010) — a comment whose
#      FIRST LINE is `## レビュー: <verdict>` (verdict: マージしてよい / 直してから / 反対).
#      **That spelling is defined by .claude/agents/reviewer.md, not guessed here** (#1010: the
#      #1006 check required the word 「レビュー」 which reviewer.md never specified, so a
#      spec-compliant report was refused while the 6 characters `レビュー反対` merged).
#      Checked BEFORE polling, so a PR that was never reviewed is refused in seconds rather
#      than after 20 minutes of waiting.
#      --no-review <理由> skips it and logs the reason; the reason is not optional.
#   2. `gh pr update-branch` when it is BEHIND main
#      if that is refused because the gh OAuth token lacks the `workflow` scope (the PR touches
#      .github/workflows/*), fall back to merging origin/main into the PR head in a temporary
#      worktree and pushing over SSH (#200); a merge conflict aborts with nothing pushed
#   3. poll `commits/<head>/check-runs` (not `gh pr checks`: its bucket is derived from `status`,
#      which can still read in_progress after `conclusion` is already set — #561) until every
#      check is pass/neutral/skipped (a real conclusion of failure/cancelled/timed_out/
#      action_required/stale → abort). A red check that is NOT a required one only stops us
#      unless --allow-nonrequired-red is given, and it is always read out by name (#858)
#      main may move while we wait (another PR merged → BEHIND, strict status checks block the
#      merge): every poll re-checks mergeStateStatus and runs update-branch again (#89, like etl.yml)
#      while waiting on data/refresh only: approve `action_required` workflow runs
#   4. `gh pr merge --squash --delete-branch`
#      refused by the strict base-branch policy → update the branch and **wait for the checks to
#      re-run** before trying again (#392); a fixed sleep is not enough (docker-web takes 1-3 min)
#      a non-zero exit does NOT mean "not merged": re-read the PR state and finish successfully
#      when our verified head is already MERGED (#434)
# Before every merge attempt: re-read the PR head and refuse if it moved since we started (#392).
# Before touching anything: refuse if another open PR is based on this branch (#392) — merging
# deletes the head branch, which closes those PRs.
# Env: POLL_INTERVAL (s, default 20), POLL_MAX (default 60), PO_REPO (owner/name override).
# Flags: --allow-nonrequired-red — merge even though a non-required check is red (#858). Required
# checks being red still aborts, always. See REQUIRED_CHECKS below for what that means here.
#        --no-review <理由> — merge a PR that has no reviewer report (#1006). The reason is
# mandatory and is written to the log: that log line is the only record of why review was skipped.
# Destructive operations: the squash merge (+ head branch deletion) of the given PR, and — only
# in the workflow-scope fallback — a merge commit of origin/main pushed to the PR head branch.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

DATA_BRANCH="data/refresh"

# --- 必須 / 必須でない検査（#858）-----------------------------------------------------------
# **何が問題だったか**: `wait_for_green` は fail が 1 件でもあれば無条件に die していた。
# `docker-web` は GitHub の必須ステータスチェックではない（branch protection の contexts は
# check / gitleaks / forbidden-patterns / audit の 4 件。**実測 2026-09-21**）ので
# **GitHub はマージを許すのにこの道具だけが止めていた**。PO はその度に手で `gh pr merge` を
# 打って回避しており（この回だけで 3 回）、#389/#392/#414/#434/#446 で積み上げた守り
# （HEAD が動いていないか・上に PR が積まれていないか）が**そのたびに全部飛んでいた**。
#
# **母数**（実測 2026-09-21、直近 12 件のマージ済み PR は全部同じ）: 1 PR につき check-run は **7 件**
#   audit, check, docker-web, forbidden-patterns, gitleaks, pr-closes, stale-base
# このうち **必須 5 件** / **必須でない 2 件（stale-base, docker-web）**。
# **#1162 で `stale-base` job を 2 つに割ったので、いまは 1 PR につき **8 件**で
# **必須 6 件** / **必須でない 2 件（stale-base-net-deletions, docker-web）**
# （`check` を分けたぶん、必須はさらに 5 件増えた。一覧は下の配列。**この行の 7 件は #858 当時の実測であって、いまの値ではない**）。
#
# **なぜ `stale-base` が必須でない側なのか**——**これが #858 の本題である**。
# `stale-base` の 2 つ目の step（`--net-deletions`、#836）は、#846 の担当者自身が
# **「合図であって証拠ではありません（4 件中 2 件が本物）。意図した削除でも落ちるので
# 『PR 本文に理由を書く』運用に依存します」**と書いている。
# **つまり「赤いが通してよい」状態が正常に起こりうる検査**である（実地 5 件中 3 件がそれ）。
# それを「どれか赤なら止める」道具と組み合わせていたのが、PR #856 が詰まった原因だった。
# **「赤いが通してよい」が正常に起こる検査だけが、この抜け道に入る資格を持つ。**
#
# **なぜ `pr-closes` は必須のままなのか**: あれは「本文に `Closes #N`（または
# 『Closes なし（理由）』）を書いたか」を見るだけで、**赤いなら本文を直せば緑にできる**。
# **「赤いが通してよい」状態は起こらない**ので、抜け道に入れる理由が無い。
# （GitHub 側には登録できない——paths 限定・本文依存で「全 PR が永久に pending」になる。
# packages/etl/test/branch-protection-jobs.test.ts の EXEMPT_FROM_REQUIRED に理由がある。
# **だがこの道具は GitHub より厳しくてよい**ので、ここでは必須として扱う。
# 逆は許されない——GitHub が必須にしているものをここで外すと、この道具が保護を跨ぐことになる。）
#
# **知らない名前は必須として扱う**（fail-closed）。新しい job が増えたときに黙って
# 「必須でない」側に落ちると、この道具の守りが痩せる——そこで NONREQUIRED_CHECKS に
# **明示的に列挙された名前だけ**が「必須でない」になる。
#
# 期待値は**ハードコードする**（#499）。実行時に GitHub の protection API を読みに行かない:
# それは管理権限が要り（#540 で実測）、読めないときにこの分岐が黙って緩んでしまう。
#
# --- #1162: `stale-base` という 1 つの名前に、性質の違う検査が同居していた -------------------
#
# **上の #858 の論は「`--net-deletions` は赤いが通してよい」で正しい。** **間違っていたのは、
# その理由で `stale-base` という check-run 名を丸ごと必須外にしたことである。**
# **check-run 名は job 名なので、同じ job の step は全部まとめて必須外になる。**
#
#   既定モード（#536）        main が足した行が枝から消えている   → **通してはいけない**
#   --net-deletions（#836）   移動・整理で正常に赤くなる          → 読んだうえで通してよい
#   --data-freshness（#1156） `data/` が丸ごと巻き戻る           → **通してはいけない**
#
# **`--allow-nonrequired-red` を 1 回使うと、この 3 つが一緒に通る。**
#
# **実測（PO、2026-10-03）**: #1154 のマージでこのフラグを初めて使った。そのとき `ci.yml` の
# step は 2 つで、job の step 単位の結論は `step 3 success`（既定）/ `step 4 failure`
# （`--net-deletions`）だった。**通ったのは `--net-deletions` の赤 1 件だけ**だが、
# **それを確かめたのは人であって、この道具は区別していなかった。**
#
# **直し方**: `ci.yml` で job を割り、名前を分ける（#1162）。
#   `stale-base`                 既定（#1161 後は `--data-freshness` も）→ **必須。フラグでも通せない**
#   `stale-base-net-deletions`   `--net-deletions` のみ                 → **必須でない**
#
# **GitHub の branch protection は変わらない**（実測 2026-10-03:
# `required_status_checks.contexts` は `["check","gitleaks","forbidden-patterns","audit"]` の 4 件で、
# **`stale-base` はもともと入っていない**——`has_stale_base: false`）。
# **だから改名で「必須が 0 件になる窓」は開かない。** **GitHub は依然 `stale-base` の赤でも
# マージを許すので、止めるのはこの道具だけである**（`pr-closes` とまったく同じ位置づけ。
# **この道具は GitHub より厳しくてよい。逆は許されない**——上の #858 の但し書きのとおり）。
#
# **`stale-base-net-deletions` を足し忘れても安全側に倒れる**（下の `is_required_check` の
# fail-closed）。**実測**: どちらの配列にも載せずに赤くすると、`知らない検査があります` を
# 出したうえで**必須として止まる**（`scripts/po/test/merge-when-green.test.sh` の
# `t_1162_data_freshness_red_never_merges_even_with_flag` が、まさにその形を固定している）。
# `check` がまとめる 5 job もここに置く: 赤なら `check` を待たずに止まる。
REQUIRED_CHECKS=(check gitleaks forbidden-patterns audit pr-closes stale-base shell-tests lint test-etl test-web site-build)
NONREQUIRED_CHECKS=(stale-base-net-deletions docker-web)

# PR_GATED_CHECKS — **「この PR で走る対象ではなかった」検査の名前**（#1180）。**第 3 の箱である。**
#
# **何が問題だったか**: 門は**毎回・必ず**こう鳴っていた（実測 4 回。2026-10-03 に 2 回、
# 10-04 に 2 回。#1187 / #1161 / #1188 / #1163 のマージ時）:
#   note: 知らない検査があります（必須として扱います。…）: issue-secrets stale-base-net-deletions
# **毎回鳴る警告は読まれなくなる**ので、**本当に新しい job が増えたときの同じ文面が埋もれる。**
# **#1185（93 時間正しく鳴っていた監視を誰も見なかった）の前段階そのものである。**
#
# **なぜ `NONREQUIRED_CHECKS` ではないのか**——**これが #1180 の本題である。**
# **あの箱の意味は「赤いが、人がログを読んだうえで通してよい」**であり、
# **`--allow-nonrequired-red` の抜け道はその箱の大きさぶんだけ開く**（#858 / #1162）。
# **ここに入る名前はそうではない**: **PR では構造的に走らない**ので、
# **そもそも赤くなりようがない。** **赤くなったら前提が崩れたということで、
# 通してはいけない。** **性質の違うものを同じ箱に入れると、箱の意味が薄まる。**
#
#   REQUIRED_CHECKS      赤ければ絶対に止める
#   NONREQUIRED_CHECKS   赤くても --allow-nonrequired-red で通してよい（**抜け道**）
#   PR_GATED_CHECKS      **この PR では走らないことがある。走ったなら必須と同じ**（抜け道ではない）
#
# **`is_required_check` はこの配列を引かない**（下）。**つまりここに名前を足しても
# 「赤ければ止める」は 1 ミリも緩まない。** 変わるのは `is_known_check` だけ
# ——**「知らない」と言うのをやめるだけである。**
#
# ── 載せてよい条件（2 つ。どちらも「PR の内容と無関係に走らないことがある」）──────────
#   (a) **job 直下の `if:` が `github.event_name` で閉じている**（PR では必ず skipped）
#   (b) **`on: pull_request:` が `paths:` で絞られている**（触らない PR では check-run が出ない）
#
# **どちらも `packages/etl/test/branch-protection-jobs.test.ts` の `EXEMPT_FROM_REQUIRED` が
# 「必須にしてはいけない」と明記している job である**（必須にすると全 PR が永久に pending）。
# **そして `is_required_check` の fail-closed は、この一覧に無い名前を必須に数える**
# ——**つまり 2 つのファイルが逆のことを言っていた。** 同ファイルの #1180 の検査が、
# **この配列と `EXEMPT_FROM_REQUIRED` の job 名が一致することを機械で突き合わせる。**
#
# ── 実測（2026-10-04）────────────────────────────────────────────────
# **(a) の実測**: 直近 5 PR（#1187 #1161 #1188 #1163 #1179）の check-runs に
#   `issue-secrets skipped` が **5/5 で出た**。**毎回鳴っていたのはこれである。**
# **(b) の実測**: **`monitor`（当時の `scrum-monitor.yml`）が PR #1150 の HEAD（c0506cbe）に
#   `success` で出ていた**——その workflow の paths を触った PR だからである。
#   **直近 60 件のマージ済み PR のうち guard の paths を触ったのはこの 1 件だけ**なので
#   **毎回は鳴らないが、鳴るときは確実に鳴る**——**しかも fail-closed で必須に数えられるので、
#   赤いと `--allow-nonrequired-red` でも通せなくなっていた。**
#   **`monitor` は 2026-12-08 にこの配列から外した**（運営者の決定で Scrum monitor を止めた。
#   **`monitor.yml` には `on: pull_request:` が無く、job 名も `production` / `staging` なので、
#   `monitor` という check-run は PR に出ようがない**）。**(b) は `guard` が引き継いでいる**
#   （`branch-protection.yml` / `environment-protection.yml` / `security-alerts.yml` の 3 本とも
#   paths 限定）。
#
# **`guard` が 3 つの workflow に在るが、check-run 名は job 名なので 1 つ**
# （`branch-protection.yml` / `environment-protection.yml` / `security-alerts.yml` の
# job 名はどれも `guard`）。**名前で区別できないので、3 つまとめてこの 1 語が覆う。**
PR_GATED_CHECKS=(issue-secrets guard)

# SKIPPABLE_CHECKS — **`conclusion: skipped` を緑として数えてよい検査の名前**（#1069）。
#
# **問題**: `skipped` を一律 pass にしていたので、**必須 5 件が全部 `skipped` の PR が
# 「all 5 checks green」でマージされた**（再現済み。`scripts/po/test/` の
# `t_1069_all_required_skipped_is_red` がその形をそのまま固定している）。
# **#757 の「母数を検算に入れる」の check-runs 版**: `skipped` は「0 件（問題なし）」ではなく
# **「数えていない」**である。**数えていないものを緑と呼ばない。**
#
# **#1054 は「分けられない」と結論して `skipped` を pass のまま置いた。その根拠は
# 「check-runs API の `conclusion: skipped` には、`if:` が false だった場合と
# `concurrency` で消えた場合を区別する欄が無い」だった。これは API については正しい。**
# **だが区別に API は要らない——`name` は在る。**
# **「その job が PR で必ず skip されるか」は、workflow の `if:` を見れば分かる。**
# **判断の材料は check run の中ではなく、この repo の `.github/workflows/` の中に在る。**
#
# **ここに載せてよい条件（1 つだけ）**:
#   **job 直下の `if:` が `github.event_name` で閉じており、PR では必ず false になること。**
#   ＝**その job は PR で「走らなかった」のではなく「走る対象ではなかった」。**
#   この条件が本当に成り立っているかは
#   `packages/etl/test/branch-protection-jobs.test.ts` の `GATED_BY_EVENT`（#940）が
#   **workflow 側の `if:` を実際に読んで**固定している。**理由を書いた側と、理由が
#   成り立つ側を、別のレイヤで突き合わせてある。**
#
# **実測（2026-09-28、直近 60 PR の HEAD の check-runs 483 件）:**
#   conclusion 別   success 408 / skipped 63 / failure 12
#   skipped 63 件の名前は **2 つだけ**:  issue-secrets 60 PR / docker-web 3 PR
#   必須 5 件が skipped だった例  **0 件 / 295 件**（check 57+3 / gitleaks 60 /
#                                 forbidden-patterns 60 / audit 60 / pr-closes 58+5）
#
# **`issue-secrets` を載せる理由**: `security.yml` の `if:` が
# `github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'`。
# **PR では構造的に必ず skipped**（実測 60 PR / 60 PR）。載せないと**全 PR が永久に止まる。**
#
# **`docker-web` を載せない理由（測って決めた。当時は `needs: check`、いまは `needs: site-build` で同じ理屈）**:
# **`if:` を持たない**。**skipped になったのは「`check` が赤くて上流で落ちた」ときだけ**である。
#   **実測: `docker-web` が skipped の PR = {1084, 1092, 1103}**
#          **`check` が failure の PR   = {1084, 1092, 1103}**  ——**3/3 で完全に一致。**
# つまりこれは「走る必要が無かった」ではなく**「赤の巻き添えで走れなかった」**。
# **緑として数えてはいけない。** かつ**この 3 件はどれも必須の `check` が赤なので、
# この道具はもともと止まる**——載せなくても正常な PR は止まらない。
#
# **`stale-base` / `stale-base-net-deletions` / `pr-closes` / `deploy-data.yml:staging` を
# 載せない理由**: `stale-base` と `stale-base-net-deletions`（#1162 で割った）の `if:` は
# どちらも `github.event_name == 'pull_request'` で、**PR では真**（走る）。
# `pr-closes` は本文を直せば緑にできる（`skipped` で通す理由が無い）。
# `deploy-data.yml` は `pull_request` トリガーを持たないので PR の check-runs に出ない。
# **実測の 63 件にこれらは 1 件も出ていない。**
#
# **知らない名前は載っていない＝ `skipped` なら赤**（fail-closed）。
# 新しい job が `skipped` で現れたとき、黙って緑に数えられるより止まったほうがよい。
SKIPPABLE_CHECKS=(issue-secrets)

# is_skippable_check <name> → 0 なら「この名前の `skipped` は緑として数えてよい」
is_skippable_check() {
  local name=$1 n
  for n in "${SKIPPABLE_CHECKS[@]}"; do [[ "$n" == "$name" ]] && return 0; done
  return 1   # 知らない名前の skipped は赤（走っていない必須チェックを緑と呼ばない）
}

# is_required_check <name> → 0 なら「赤ければ絶対にマージしない」
#   REQUIRED_CHECKS にある        → 0（必須）
#   NONREQUIRED_CHECKS にある     → 1（必須でない。--allow-nonrequired-red で通せる）
#   どちらにも無い（知らない名前） → 0（**必須**。fail-closed）
# **REQUIRED_CHECKS を先に引く**のは意図である（変異 M8 で確かめた）: 両方に同じ名前が
# 載ってしまった場合、**必須として扱う側に倒れる**。抜け道が黙って広がるより良い。
#
# **注記（変異 M6、等価変異）**: REQUIRED_CHECKS の走査を丸ごと消しても、この関数の答えは
# 変わらない——2 つの配列が名前空間を分割しており、REQUIRED にある名前は
# NONREQUIRED に無いので、どのみち最後の `return 0`（必須）に落ちるからである。
# それでも配列を引いているのは、上の「両方に載った場合」の優先順位をここで決めているのと、
# **is_known_check が REQUIRED_CHECKS を必要とする**（空にすると本番の 7 件が
# 「知らない検査」になる。変異 M7 で 2 件落ちる）ため。
is_required_check() {
  local name=$1 n
  for n in "${REQUIRED_CHECKS[@]}"; do [[ "$n" == "$name" ]] && return 0; done
  for n in "${NONREQUIRED_CHECKS[@]}"; do [[ "$n" == "$name" ]] && return 1; done
  return 0   # 知らない名前は必須（新しい job が黙って抜け道に落ちない）
}

# is_pr_gated_check <name> → 0 なら「この PR で走る対象だったとは限らない」（#1180）。
# **`is_required_check` とは別の問いである**——あちらは**赤いときにどうするか**を決め、
# こちらは**「必須 N 件」として数えるかどうか**を決める。
#
# **なぜ分けるのか**: **`issue-secrets` は PR では必ず skipped になる**ので、
# **「必須 N 件は緑」の N に数えるのは事実と違う**（#757: `skipped` は「問題なし」ではなく
# **「数えていない」**）。**数えていないものを、数えた件数に混ぜない。**
# **実測**: #1069 がこれを測って「必須 6 件」と書き残している（5 件だと予想して外した）。
#
# **赤いときの扱いは 1 ミリも変えない**——`is_required_check` はこの配列を引かないので、
# **PR_GATED_CHECKS の名前が本当に failure になったら、従来どおり fail-closed で止まる**
# （`t_1180_pr_skipped_box_is_not_a_bypass` がその形を固定している）。
is_pr_gated_check() {
  local name=$1 n
  for n in "${PR_GATED_CHECKS[@]}"; do [[ "$n" == "$name" ]] && return 0; done
  return 1
}

# is_known_check <name> → 0 なら**3 つの配列のどれかに載っている**。
# 載っていない名前は必須として扱う（上）が、**扱いが正しいかは誰も確かめていない**ので、
# そのことを言う（#858）。ここが無いと REQUIRED_CHECKS は「知らない名前も必須」に
# 吸収されて**挙動に効かない飾り**になり、中身が痩せても誰も気づかない。
#
# **#1180: `PR_GATED_CHECKS` もここで引く。** **「知らない」の反対は「必須か必須でないか
# 決めてある」ではなく「見て判断してある」である。** paths や `if:` で絞られた job は
# **「この PR では走る対象ではなかった」と判断済み**なので、知らない名前ではない。
# **`is_required_check` はこの配列を引かない**ので、**ここに足しても「赤ければ止める」は
# 緩まない**——**鳴るのをやめるだけ**である。
is_known_check() {
  local name=$1 n
  for n in "${REQUIRED_CHECKS[@]}" "${NONREQUIRED_CHECKS[@]}" "${PR_GATED_CHECKS[@]}"; do
    [[ "$n" == "$name" ]] && return 0
  done
  return 1
}

# assert_denominator <手元の件数> <母数> <何を数えているか> <復旧のヒント> → 足りなければ die
#
# **なぜ 1 つの関数に寄せたか**（#1157）: **この道具は 2 か所でページングされた一覧を読む**
# ——**`commits/<sha>/check-runs`（#1093）と `pulls/<PR>/commits`（#1157）である。**
# **check-runs 側は 2026-09-28 に実際に 30 件で切れて必須 5 件が丸ごと消えた**（#1093 / #1116）。
# **同じファイルの中で、そちらは直り、commits 側は無検査のまま残っていた。**
# **判定を 2 か所に書くと、片方だけ直る形がまた起きる**ので、**比較はここにしか無い。**
#
# **「母数を知らない」と「取りこぼした」は別である**（#757）:
# **母数が `null` / 空 / 数字でないときは検算しない**——**無いだけで止めると、
# この道具が別の理由で動かなくなる。** **少ないときだけ落ちる。**
#
# **多いときは落とさない**: **check-runs は同じ名前の run が再実行で増えることがあり、
# `total_count` より手元が多いのは正常**（実測 #1093）。**取りこぼしの向きだけを見る。**
assert_denominator() {
  local got=$1 want=$2 what=$3 hint=$4
  [[ "$want" =~ ^[0-9]+$ ]] || return 0     # 母数を知らない → 検算しない（止めない）
  [[ "$got"  =~ ^[0-9]+$ ]] || return 0
  (( got < want )) || return 0
  die "$what を取りこぼしました: 手元 $got 件 / 母数 $want 件（PR #$PR）
       **取りこぼした分は「無い」ものとして扱われる**ので、確かめていないものを通したままマージしかねません。
       gh のページングが効いていない可能性があります: $hint"
}

USAGE='merge-when-green.sh [--allow-nonrequired-red] [--no-review <理由>] <pr-number>'
# `--no-review` の理由の最低文字数（空白を除く）。**実測で決めた**値で、理由は上の分岐にある。
REVIEW_REASON_MIN=7
ALLOW_NONREQUIRED_RED=0
NO_REVIEW_REASON=""
PR=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --allow-nonrequired-red) ALLOW_NONREQUIRED_RED=1 ;;
    # **理由は省略できない**（#1006）。`--no-review` だけで通せるなら、それは歯止めではない
    # （`pr-closes.sh` の「`Closes なし` だけでは通さない」と同じ）。
    # 次の引数が無い／別のフラグ／PR 番号だった場合は**理由が書かれていない**ので usage で落とす。
    --no-review)
      # 理由として通るのは、**空白を除いて REVIEW_REASON_MIN 文字以上**のとき。
      #
      # **なぜ「空でない」では足りないか（#1009 のレビューが実測で破った）**:
      # 最初は「空でなく・別のフラグでなく・PR 番号でもない」としていたが、
      # **5 通りで通り抜けられた**——`' '`（空白 1 個）/ `'.'` / `'12.5'`（is_int を小数で回避）/
      # `'-x'`（単ハイフンは `--*` に当たらない）/ 改行 1 個。**どれもマージが成功した。**
      # **`理由:  ` は記録ではない。**
      # とくに効くのは `--no-review . <pr>` で、**タイプ数が `--no-review <pr>` とほぼ変わらない**
      # ——**「1 コマンドでは通せない」という設計目標を、逃げ道の側が真っ先に破る。**
      #
      # **なぜ 7 文字なのか（実測。思いつきの数字ではない）**:
      # `pr-closes.sh` の `Closes なし（理由）` を先例にしたので、**あちらの理由の実物を数えた**
      # （`gh pr list --state all --limit 200` の本文から `Closes なし（…）` を取り出す）:
      #     出現 96 件。うち**説明文の引用**（`理由` / `…` / `a`）が 8 件。
      #     **本物の理由 88 件の最短は 7 文字**（`作業合意の更新`）、中央値 23 文字。
      # **7 文字にすると、この 88 件が 1 件も落ちない**まま、上の 5 通りが全部落ちる。
      # **`pr-closes.sh` の正規表現そのものには揃えなかった**——あちらは
      # 「空白でない文字が 1 つ以上」なので、**空白 1 個は落とすが `.` は通す**（実測）。
      # **`.` が通る時点で、この逃げ道では目的を果たさない。**
      #
      # **これは「良い理由か」の判定ではない**（機械には分からない。`pr-closes.sh` と同じ）。
      # **見ているのは「人が一度立ち止まって書いたか」だけ**で、長さはその代理でしかない。
      reason=${2:-}
      # 空白（改行・タブを含む）を除いた長さで測る。`' '` も `$'\n'` もこれで 0 になる。
      reason_bare=${reason//[[:space:]]/}
      if [[ $# -lt 2 || "$reason" == --* || ${#reason_bare} -lt $REVIEW_REASON_MIN ]]; then
        usage "$USAGE
       --no-review には理由が要ります（空白を除いて $REVIEW_REASON_MIN 文字以上）。
       例: --no-review 'レビュアーを立てられない障害中'
       **短すぎる理由は記録になりません。** ここに書いたものが、
       「なぜレビューを飛ばしたのか」が残る唯一の場所になります。"
      fi
      NO_REVIEW_REASON=$reason; shift ;;
    *) if [[ -z "$PR" ]] && is_int "$1"; then PR=$1; else usage "$USAGE"; fi ;;
  esac
  shift
done
[[ -n "$PR" ]] || usage "$USAGE"
REPO=$(po_repo)

# --- 1. state ---------------------------------------------------------------------------------
IFS=$'\t' read -r STATE DRAFT HEAD MERGE_STATE URL HEAD_OID < <(
  gh pr view "$PR" --json state,isDraft,headRefName,mergeStateStatus,url,headRefOid \
    -q '[.state, (.isDraft|tostring), .headRefName, .mergeStateStatus, .url, .headRefOid] | @tsv'
)
log "PR #$PR ($HEAD) state=$STATE draft=$DRAFT mergeState=$MERGE_STATE head=${HEAD_OID:0:7} $URL"
[[ "$STATE" == "OPEN" ]] || die "PR #$PR is $STATE, not OPEN"
[[ "$DRAFT" == "false" ]] || die "PR #$PR is a draft; mark it ready for review first"

# 別の open PR がこのブランチを base にしていないか（#392）。
# 我々は `--delete-branch` でマージするので、**その瞬間 GitHub は上に積まれた PR を CLOSED にする**。
# 実際に踏んだ: #390 をマージしたら、#390 を base にしていた #391 が閉じ、`gh pr reopen` も
# 「base が無い」で通らず、PR を出し直すことになった。作業が消えるわけではないが、
# 気づかなければ「レビュー中だったはずの PR」が黙って消える。
# 先に上の PR の base を切り替えてもらう（それだけで安全にマージできる）ので、ここでは中断する。
# **起動時とマージ直前の両方**で確かめる。起動時だけだと、CI を待っている数分の間に
# 誰かが上に PR を積んだ場合を取り逃がす（assert_head_unchanged はマージ直前に毎回
# 呼ぶのに、こちらだけ1回では非対称）。
assert_no_stacked_prs() {
  local stacked
  stacked=$(gh pr list --repo "$REPO" --base "$HEAD" --state open --json number -q '.[].number' | tr '\n' ' ')
  stacked=${stacked% }
  [[ -n "$stacked" ]] || return 0
  die "PR #$PR ($HEAD) を base にしている open PR があります: ${stacked// /, }
       このままマージするとブランチが消え、それらの PR は GitHub に CLOSED にされます（reopen できません）。
       先に  gh pr edit <番号> --base main  で base を切り替えてください。"
}
assert_no_stacked_prs

# --- 1.5 レビュー済みか（#1006）-----------------------------------------------------------------
# **何が起きたか**: 2026-09-23〜24 に **33 本の PR が 1 件もレビューされずにマージされた**
# （実測 `gh pr list --state merged` の `mergedAt`: **PO 31 本 / bot 2 本**。09-23 が 21 本、09-24 が 12 本）。
# `.claude/agents/README.md` の「PO がやってはいけないこと」には
# **「レビュー無しでマージする」が明記されていた**。手順に書いてあっても止まらなかった。
# そのあと PO は PR #1001 に「**道具に歯止めを置きました**」と書いたが、**事実に反していた**
# （レビュアーが発見し、PO も検算した）: `reviewed` ラベルは存在せず、この道具の検査は 0 件で、
# 歯止めは**セッションのスクラッチパッドにしか無かった**——そして 2026-09-25 に
# セッションが再起動して **exit 127 で消えた**。だからリポジトリの中に置く。
#
# ── なぜラベルではないのか（レビュアーの指摘）───────────────────────────────────────────
# **`reviewed` ラベルは PO が 1 コマンドで付けられる。** 33 本のときの PO は
# 「自分で検算したから十分だ」と判断していた。**同じ PO が「自分で検算したから
# `reviewed` を付ける」と判断できる。歯止めが自己申告なら歯止めではない。**
# **レビュアーの報告は、レビュアーを走らせないと生えない。** だから報告そのものを要求する。
#
# ── なぜ `--json reviews` ではなく issue comments なのか（実測 2026-09-25、直近 60 PR）──
#   `gh pr view --json reviews` が空でない PR   **2 件 / 60**
#       どちらも著者は `github-actions`（bot）で **body は空文字**。
#       **人間のレビューは GitHub の Review として 1 件も登録されていない**（母数 60 中 0）。
#       → **`reviews` を見る検査は、この運用では何も見ていないのと同じ**になる。
#   `gh pr view --json comments` が空でない PR  **14 件 / 60**
#       **14 件とも著者は `uonoko1`**。PO も開発者もレビュアーも**同じアカウント**で書くので、
#       **著者では見分けられない**（authorAssociation も 14 件とも OWNER）。
#       → **本文の形で見分けるしかない。**
#   14 件の 1 行目を読むと、**レビュアーの報告は 1 件だけ**（PR #1000
#   「## レビュー: **マージしてよい**（3 度目の敵対的レビュー）」）。
#   残る 13 件は「PO が測り直した」「PO が確かめた」等、**PO 自身の検算**か担当者の返答だった。
#   **つまり直近 60 本のうち、レビュアーの報告が付いているのは 1 本**である。
#
#   **`gh pr view --json comments` ではなく `gh api .../issues/<n>/comments` を叩く理由**は
#   中身ではなく、この道具のテストの都合である: 既存のハンドラ 30 個が
#   `"pr view 12 --json"*` を catch-all にしているので、`pr view --json comments` を足すと
#   **30 個のテストが state の JSON を返してしまい、検査が黙って素通りする**。
#   別の呼び出し方にして衝突させない（`gh api .../check-runs` と同じ形）。
#
# ── 何を「レビュアーの報告」とみなすか ─────────────────────────────────────────────────
# `.claude/agents/reviewer.md` の報告様式:
#     「**結論を先に**: マージしてよいか／直してから／反対か」
# **同じ 1 件のコメントの中に、「レビュー」という語と、結論の語が両方あること**を要求する。
# **良し悪しは判定しない**（`pr-closes.sh` と同じ考え方——機械が判断できないことを
# 機械に判断させない。機械が見るのは「レビュアーが走って報告を書いた」ことだけで、
# **報告の中身が正しいかはレビュアー自身とPOが見る**）。
#
# **「マージしてよい」だけを探さないのは意図である。** それだけだと
# **「直してから」「反対」と書かれた PR は「レビューが無い」と同じ扱い**になり、
# **担当者が直して再レビューを受けた PR と、一度もレビューされていない PR を区別できなくなる。**
# ここで見ているのは「レビュアーが走ったか」であって「レビュアーが許したか」ではない。
# **「直してから」のまま押すかどうかは、PO が報告を読んで決めること**であり、
# この道具はその判断を肩代わりしない（下の VERDICT を必ず読み上げるのはそのため）。
#
# **なぜ結論の語だけでは足りないか（実測。ここを測らずに出していたら穴だった）**:
# **`反対` はこの専案の「データの語」である**——採決の記録そのものが賛成／反対でできている。
# 結論の語だけを本文のどこかから探す形で直近 60 PR に当てたところ、**4 件が通った**が、
# **そのうち 3 件は誤検出**だった（PO 自身の検算コメントが票数の話で `反対` を書いていた）:
#     #947 「PDF が刷っている賛成数・反対数と、読み取ったセルが 8 行すべて一致」
#     #945 「請願第38号は反対 32 人を 0 人と公表することになる」
#     #942 「`h261002giketu.pdf` の請願第38号は反対 32 人を 0 人と公表することに…」
# **どれもレビューではない。** この 3 件を通す検査は、**歯止めが黙って開く**形である。
# 「レビュー」の語も同じコメントに要る、としたところ **60 件中 1 件**（#1000、本物の
# レビュー報告）だけが通った。**直近 60 PR では誤検出 0 件。**
#
# ── #1010: **検査が読む綴りは `reviewer.md` が決める**（道具が推測しない）──────────────
# **#1009 の時点で、この検査は「レビュー」という語を必須にしていたが、
# `reviewer.md` はその語を 1 度も規定していなかった**（実測
# `grep -c 'レビュー[^ア]' .claude/agents/reviewer.md` → **0 件**。「レビュ**アー**」は
# 役割の説明で、報告の書き方ではない）。**仕様が何も決めず、道具が語を推測していた。**
# その結果、**仕様どおりに書いた報告が弾かれ、意味の無い 6 文字が通った**（実測、#1010）:
#     `## 結論: マージしてよい。変異 3 件を当て直して全部落ちた。` → **status=1 止まる**
#     `結論を先に: マージしてよい。指摘は 0 件。`                  → **status=1 止まる**
#     `レビュー反対`（6 文字）                                      → **status=0 マージ**
# **判定が「レビューしたか」ではなく「たまたまその 4 文字を打ったか」になっていた。**
#
# **#1010 で `reviewer.md` に綴りを規定した**（「報告の 1 行目は `## レビュー: <結論>`」）。
# **この検査はその 1 行目だけを読む。**
#
# ── **#1009 が書いた数字のうち 2 つは誤りだった（この PR で数え直した）** ────────────
# 母数: **PR 634 本・コメント 218 件**（2026-09-25。#1009 の 217 件との差 1 は、
# **#1009 自身に貼られたレビュー報告**である）。
#   **誤り 1**: #1009 は「**本物 6 件 / 誤検出 3 件（#224 #457 #566）**」と書いたが、
#   **#224 には本物のレビュー報告が在る**（`## レビュー: PR #224 収録範囲ページ /coverage/`
#   で始まり「敵対的にレビューした。… REQUEST_CHANGES とする。」）。
#   **正しくは 本物 8 件 / 誤検出 2 件**（#457・#566。#1009 自身を数えて本物 8 件）。
#   **誤り 2**: #1009 は「**本物の 6 件のうち #496 は見出しが無い**」と書いたが、
#   **#496 には見出しが 2 本ある**（`## レビューが確かめたこと` / `## レビューが見つけた補強材料`）。
#   `^##\s*(敵対的)?レビュー` の一致行数の実測: 223→1 224→1 226→1 259→1 429→1
#   **496→2** 1000→1 457→1 **566→0**。
#   **1 行目が見出しでないのは本当だが、本文には在る。**
#
# ── **なぜ「結論の語をどこかに含む」をやめたのか（実測。ここが #1010 の核心）** ────────
# **本物 8 件のうち 4 件（#223 #224 #226 #259）は、3 つの結論の語をどれも書いていない。**
# `REQUEST_CHANGES` / `APPROVE` と書いていた。**その 4 件が通っていたのは、
# 採決データの語「反対」がたまたま同じコメントに在ったからである**（実測の出現文脈）:
#     #223 「投票総数　215　　　賛成票　199　　　反対票　16」
#     #226 「列34「成相安信」は請願第30号で唯一の反対者（●）」
#     #259 （本文中の採決の説明）
#     #224 （**本物の報告の側には結論の語が 1 つも無く**、担当者の返答の側の
#           「賛成会派／**反対**会派」で通っていた——**別のコメントで通っていた**）
# **つまり `REVIEW_VERDICTS` から `反対` を外すと、本物 8 件のうち 4 件が落ちる。**
# **検査は採決データの語に支えられていた。** これは歯止めではなく偶然である。
#
# ── **なぜ方向 2（`結論` も許す allowlist）を採らなかったか（実測）** ──────────────────
# Issue が挙げたもう 1 つの案は `REVIEW_CONTEXT` を `レビュー|結論` にすることだった。
# **全履歴に当てて測ったところ、通る PR が 10 件 → 12 件に増え、増えた 2 件は両方とも誤検出**
# だった（**#622**「## PO: 追試しました」/ **#945**「## PO が確かめた」——どちらも PO 自身の検算）。
# **本物のレビュー 8 件は 8 件とも既に「レビュー」を含むので、得るものが 0 件で、
# 誤検出だけが 2 → 4 件に増える。** **方向 2 は測ると厳密に悪くなる。**
#
# ── **何を読むか** ────────────────────────────────────────────────────────────────────
# **コメントの 1 行目が `## レビュー: <結論>` であること**（`<結論>` は `REVIEW_VERDICTS`）。
# 全角コロン `：` も通す（日本語で書くので実際に起こる）。
# **`敵対的レビュー` も通す**（`reviewer.md` の役割名がそれなので、実際に書かれる）。
#
# **なぜ 1 行目なのか（実測）**: **担当者の返答と見分けるため。**
# `^##\s*(敵対的)?レビュー` を全履歴に当てると **36 件**当たるが、**そのうち 6 件は
# 担当者の返答**である: `## レビュー対応`（#17 #21 #32）/ `## レビュー指摘を反映しました`
# （#262）/ `## レビュー3点に対応しました`（#457）/ `## レビューへのお礼`（#466）。
# **「レビュー」の語だけでは、レビューと「レビューへの返答」が区別できない。**
# **「レビュー」の直後に結論の語が来ること**が、その区別になる——
# **返答は「レビュー対応」「レビュー指摘」と続き、結論の語では続かない。**
#
# ── **この形の代償を、測った数字でそのまま書く（隠さない）** ─────────────────────────
# **新しい規則を全履歴（PR 634 本・コメント 218 件）に当てると、通るのは 2 件だけ**
# （**#1000 と #1009**。**誤検出 0 件**）。
# **本物 8 件のうち 6 件（#223 #224 #226 #259 #429 #496）は通らない。** 1 行目の実測:
#     #223 `## 敵対的レビュー: PR #223（docs/research/backfill-142-199.md）`  ← 結論でなく件名
#     #224 `## レビュー: PR #224 収録範囲ページ /coverage/`                   ← 結論でなく件名
#     #226 `## レビュー（敵対的検証）`                                        ← コロンが無い
#     #259 `## レビュー結果: REQUEST_CHANGES`                                 ← 結論の語でない
#     #429 `## レビュー結果: **1点直してからマージ**`                          ← 「レビュー結果」
#     #496 `**承認します。マージします。**…`                                  ← 1 行目が見出しでない
#
# **これは「過去の 6 件が悪い」という意味ではない。** **綴りを決める仕様が無かった**ので、
# **6 人が 6 通りに書いた。それが #1010 そのものである。**
#
# **過去の報告に道具を合わせない。** **合わせると、上で見たとおり
# 「採決データの語『反対』に支えられた検査」に戻る**——本物 8 件のうち 4 件は
# その語でしか通っていなかった。**母数 8 件から綴りを推定するより、綴りを規定するほうが確実。**
# **6 件は既にマージ済みで、これから書かれる報告は `reviewer.md` の規定に従う。**
#
# **ただし言い換えれば、この検査は「2026-09-25 より前の書き方」を受け付けない。**
# **古い形で報告が貼られたら、この道具は止まる。**
# そのとき PO がやることは 2 つ: **レビュアーに規定の形で貼り直してもらう**か、
# **`--no-review <理由>` で理由を残して通す**（どちらも記録が残る）。
# **黙って通る道は無い。**
#
# **良し悪しは判定しない**（`pr-closes.sh` と同じ考え方——機械が判断できないことを
# 機械に判断させない）。機械が見るのは「レビュアーが走って報告を書いた」ことだけで、
# **報告の中身が正しいかはレビュアー自身と PO が見る**。
#
# **「マージしてよい」だけを探さないのは意図である。** それだけだと
# **「直してから」「反対」と書かれた PR は「レビューが無い」と同じ扱い**になり、
# **担当者が直して再レビューを受けた PR と、一度もレビューされていない PR を区別できない。**
# ここで見ているのは「レビュアーが走ったか」であって「レビュアーが許したか」ではない
# （だから下で当たった結論を必ず読み上げる——**「直してから」のまま押していないか、PO が読む**）。
#
# **denylist ではなく allowlist**（#858 と同じ向き）: どれも無ければ止める。
# 綴りが増えたら**まず `reviewer.md` を直し、それからここに足す**——順番が逆になると、
# また「道具だけが綴りを知っている」状態に戻る。
REVIEW_VERDICTS=(マージしてよい 直してから 反対)
# **通す結論はこれだけ**（#1021）。`REVIEW_VERDICTS` は「レビューの結論として認める語」の
# allowlist で、**そのうちマージを許すのは 1 つだけ**である。**2 つを混ぜないこと。**
REVIEW_APPROVE=マージしてよい
# 報告の 1 行目の形（`.claude/agents/reviewer.md` の「報告（日本語）」が規定）。
# **PO に見せる文字列としても使う**——止まったときに「何と書けばよいか」が分からないと、
# #1010 がそのまま再発する。
REVIEW_HEADING_FORM='## レビュー: <結論>'
# 1 行目に当てる正規表現。`<結論>` は下で埋める。
# `##` の後の空白は任意、`レビュー`/`敵対的レビュー`、コロンは半角・全角どちらも、
# その後の装飾（`**` など）と空白は読み飛ばす。
review_heading_re() {
  # **一覧が空なら、黙って通す側に落ちない**（#1010 の変異 M7 が実測で示した）。
  # **空のまま `(%s)` を組み立てると `()` という空の group になり、何にでも当たる**
  # ——つまり **`## レビュー: ` とだけ書けば通る**。allowlist が痩せたときに
  # **厳しくなるのではなく、黙って開く**。それは歯止めではない。
  # **die する**: 一覧が空なのは編集の事故であって、この PR の性質ではない。
  #
  # **この形は 2026-09-25 の 1 日で 3 度目である**（PO の指摘。#1002 の denylist /
  # #1008 の正規表現 / これ）。**「一覧が空になったとき何を主張するか」を決めていない検査は、
  # 空になった瞬間に黙る。** 一覧を足すときは、**空のときに何が起きるかを必ず書く。**
  # **この行だけを消す変異は等価**（一覧が空でない限り発火しないので、14 件とも緑）。
  # **一覧を空にする変異と組み合わせると 3 件落ちる**（実測）——
  # 「`## レビュー: ` だけでは通さない」テストが、そこを留めている。
  [[ ${#REVIEW_VERDICTS[@]} -gt 0 ]] || die "REVIEW_VERDICTS が空です（この道具の不具合）。マージしません。

       結論の語が 1 つも無いと、検査は「## レビュー: 」だけで通ってしまいます。
       .claude/agents/reviewer.md が規定している結論の語を REVIEW_VERDICTS に入れてください。"
  local verdicts; verdicts=$(IFS='|'; echo "${REVIEW_VERDICTS[*]}")
  printf '^##[[:space:]]*(敵対的)?レビュー[[:space:]]*[:：][[:space:]*_]*(%s)' "$verdicts"
}

# review_comment_first_lines — この PR のコメントの **1 行目**を 1 行 1 件で出す。
# 「1 コメント = 1 行」でないと母数が数えられなくなるので、行は必ず 1 本にする。
# **API が失敗したときは「コメント 0 件」と区別する**（#757。#1009 のレビューの指摘）。
# `|| true` で黙って空を返すと、**API が落ちたのか本当に 0 件なのかが読む人に分からない**
# ——どちらも「コメント 0 件を見ました」と出てしまう。**止まること自体は安全側**（レビューが
# 無いものとして die する）だが、**PO に「レビューを貼れ」と言う**のと
# **「API が落ちている」と言う**のでは、**次にやることが違う。**
# **失敗は返り値で伝える**（変数では伝わらない）。`x=$(review_comment_first_lines)` は
# **コマンド置換＝サブシェル**なので、**中で立てたフラグは呼び出し側に戻らない**
# （実際にそう書いて、テストが「コメント 0 件を見ました」を出して落ちた）。
#
# **#1010 から、出すのは「本文全部」ではなく「1 行目」である。**
# **見るのが 1 行目だけになったので、2 行目以降を渡す理由が無い。**
# **渡すと害がある**: 本文を平らにすると 2 行目以降が 1 行目の後ろに繋がり、
# **`## レビュー対応` の本文に「レビュー: マージしてよい」と引用が在るだけで通ってしまう。**
# `split("\n")[0]` で 1 行目を取り、`\r` を落とす（CRLF のコメントが来ても 1 行目が壊れない）。
review_comment_first_lines() {
  # shellcheck disable=SC2016  # jq の式。シェルに展開させない
  gh api "repos/$REPO/issues/$PR/comments" --paginate \
    -q '.[] | ((.body // "") | split("\n")[0] | gsub("\r"; ""))' 2>/dev/null
}

# assert_reviewed — レビュアーの報告が 1 件も無ければ die する。
# **検査を待つ前に呼ぶ**: レビューが無いと分かっているのに 20 分ポーリングさせない。
assert_reviewed() {
  local first_lines re total=0 verdict found="" hit=0 fetch_rc=0 line
  # `set -e` の下でも止まらないよう、返り値は `||` で受ける（0 件と失敗をここで分ける）
  first_lines=$(review_comment_first_lines) || fetch_rc=$?
  if [[ "${fetch_rc:-0}" != 0 ]]; then
    die "PR #$PR のコメントを読めませんでした（gh api が失敗）。マージしません。

       **これは「レビューが無い」ではありません。** レビューが在るかどうかを
       **確かめられなかった**ので止めています（#757: 母数 0 を「きれい」と報告しない）。
       gh の認証と通信を確かめてから、もう一度流してください:
         gh api repos/$REPO/issues/$PR/comments
       $URL"
  fi
  # **母数は「行数」で数える。`grep -c .` では数えない。**
  # 1 行目が空のコメント（本文が改行で始まる）は `grep -c .` だと数えられず、
  # **母数だけが黙って減る**——#757 が禁じている形そのものである。
  [[ -n "$first_lines" ]] && total=$(wc -l <<<"$first_lines")
  re=$(review_heading_re)
  # **1 行目が `## レビュー: <結論>` の形をしているコメントを探す**（1 行 1 コメント）。
  # **結論の語は、見出しの中でしか探さない。** 本文のどこかから探すと、
  # **採決データの語「反対」を拾う**（#1009 の実測: PO 自身の検算が 3 件すり抜けた）。
  while IFS= read -r line; do
    [[ "$line" =~ $re ]] || continue
    hit=1
    # **どの結論で当たったかは、当たった見出しから取り直す**（`BASH_REMATCH` に頼らない
    # ——正規表現を書き換えたときに group 番号がずれると、黙って空を読み上げる）。
    for verdict in "${REVIEW_VERDICTS[@]}"; do
      if [[ "$line" == *"$verdict"* && "$found" != *"$verdict"* ]]; then found+="$verdict "; fi
    done
  done <<<"$first_lines"
  found=${found% }
  if [[ "$hit" == 1 ]]; then
    # **母数を必ず出す**（#757）: 何件のコメントを見て、どの結論で当たったのか。
    log "レビューの報告を確認しました（コメント $total 件中、結論: $found）"
    # **#1021 の穴（PO 自身のレビューで実測 2026-09-27）**: `REVIEW_APPROVE` が空だと
    # `"$found" != *""*` は**常に偽**になり、**この検査が黙って全部通す**。
    # 実測: 空にして判定「直してから」の PR #1026 に当てると、**レビュー検査を素通りして CI の待ちに進んだ**。
    # **`REVIEW_VERDICTS` には #1014 が同じ守りを入れているのに、こちらには無かった。**
    # **allowlist を痩せさせたら黙って開く**——#858 と同じ向きの失敗である。
    [[ -n "$REVIEW_APPROVE" ]] || die "REVIEW_APPROVE が空です（この道具の不具合）。マージしません。

       空だと「どの結論でも通す」になります（\$found != *\"\"* は常に偽）。
       .claude/agents/reviewer.md が規定している「通す結論」を REVIEW_APPROVE に入れてください。"
    # **#1021: 通すのは `マージしてよい` だけ。**
    # **この検査が答えるべきなのは「レビューされたか」ではなく「レビューが通したか」である。**
    # それまでこの道具は 3 つの結論を区別せず、どれか当たれば通していた。実測（2026-09-24）:
    #   #1014 21:52:16Z / #1020 22:33:05Z / #1013 23:00:07Z
    #   **穴が開いてからマージされた 4 件のうち 3 件が「マージしてよい」以外で通った。**
    # #1013 はレビューが**素通りした変異を 4 件**指摘し、担当者が対応中だった。
    if [[ "$found" != *"$REVIEW_APPROVE"* ]]; then
      die "PR #$PR のレビューの結論は「$found」です（コメント $total 件を見ました）。マージしません。

       **この道具が通すのは「$REVIEW_APPROVE」だけです。**

       やること:
         - 指摘を直す → もう一度レビュアーを立てる → 新しい結論を貼る → この道具を流す
         - 指摘が誤っている、または別 PBI にすると判断したなら、**その判断を PR に書いてから**
           レビュアーに再判定してもらう。**PO が代わりに結論を書き換えないこと。**

       **レビュアーが「直してから」と書いたものを PO の判断で押すのは、レビューを無効にします。**
       $URL"
    fi
    return 0
  fi
  die "PR #$PR にレビュアーの報告がありません（コメント $total 件を見ました）。マージしません。

       **PO の検算はレビューではありません**（#1001）。2026-09-23〜24 に 33 本の PR が
       1 件もレビューされずにマージされ、そのとき PO は「自分で検算したから十分だ」と
       判断していました。**.claude/agents/README.md は「レビュー無しでマージする」を
       禁じていましたが、手順に書いてあっても止まりませんでした。**

       この道具が探しているのは、**PR のコメントの 1 行目がこの形をしていること**です
       （.claude/agents/reviewer.md の「報告（日本語）」が規定している綴り）:

         $REVIEW_HEADING_FORM

       <結論> は次のどれか 1 つ:  ${REVIEW_VERDICTS[*]}

       例:
         ## レビュー: **マージしてよい**（2 度目の敵対的レビュー）
         ## レビュー: 直してから
         ## レビュー: 反対

       **「レビュー」と書いてあるだけでは通りません**（#1010）。
       **「## レビュー対応」「## レビュー3点に対応しました」のような担当者の返答と
       見分けるため**に、1 行目で結論まで書くことを求めています。

       やること:
         1. reviewer サブエージェント（.claude/agents/reviewer.md）を立てる
         2. その報告を  gh pr comment $PR --body-file <報告>  で PR に貼る
         3. もう一度 この道具を流す

       **レビューできない事情がある場合**（例: レビュアーが立てられない障害時）は、
       **理由を PR のコメントに書いてから**通してください:
         gh pr comment $PR --body 'レビューなし（理由）'
         scripts/po/merge-when-green.sh --no-review '理由' $PR
       $URL"
}
if [[ -n "$NO_REVIEW_REASON" ]]; then
  # **逃げ道は「黙って開く」形にしない。** `pr-closes.sh` の `Closes なし（理由）` と同じ考え方:
  # **理由は省略できない**（引数が空なら下の引数解析が usage で落とす）。
  # **中身の良し悪しは判定しない**——機械には分からない。機械が見るのは
  # 「人が一度立ち止まって書いた」ことだけである。
  # **理由はログに必ず残す**: ここが「なぜレビュー無しで押したのか」が残る唯一の場所になる。
  log "**レビュー無しでマージします**（--no-review）。理由: $NO_REVIEW_REASON"
  log "  この行が、レビューを飛ばした記録です。PR のコメントにも同じ理由を残してください。"
else
  assert_reviewed
fi

# --- 1.6 枝のコミットの身元（#1101）------------------------------------------------------------
# **何が起きたか**: 2026-09-28、**#1064 の枝の 3 コミットが
# `219112946+seiji-kiroku-dev@users.noreply.github.com` で author されていた。**
# **`219112946` は `github.com/MLehnus`（無関係の実在の個人）の ID である**
# （正しい番号は `120390190` = `uonoko1`）。**担当者エージェントが数字を作った。**
# **squash merge が author から `Co-authored-by` を合成し、`a72611ee` として main に刻まれ、
# `_sidebar` の Contributors が 5 人 → 6 人になって `MLehnus` が出た。**
#
# **PO はマージ前に枝の author を見ていなかった。** **trailer だけ数えて author を見ない**のは
# 作業合意の「代理と実体」そのもので、**起点は author、trailer はその結果である。**
#
# **なぜ CI だけに任せないか**（`packages/etl/test/commit-identity-allowlist.test.ts` が在る）:
#   - **枝が削除されると、その author は `git log --all` から消える。**
#     **実測: #1064 の枝は削除済みで、`git log --all | grep 219112946` は 0 件。**
#     **残っているのは合成された trailer だけ**——**起点は GitHub の API にしか残っていない。**
#     **マージする瞬間が、起点を読める最後の機会である。**
#   - **CI は「その時 push されていた HEAD」で走る。** この道具は**マージ直前の実物**を読む。
#
# **測った費用**: **`gh api .../pulls/<PR>/commits` は 0.5 秒**（2026-09-28、#1064 の 9 コミット実測）。
# **逐語 allowlist は上のテストと同じ 2 形**（本人確認済み。`gh api user/<id>` で逆引き）。
# **2 か所に同じ綴りが在るのは重複だが、片方は TypeScript・片方は bash で、共有できない。**
#
# **初版はここに「綴りがずれたら、このスクリプトのテストが落ちる」と書いていた。誤りだった**
# ——**当時の検査は `assert_contains` だけで「この 2 つを含むか」（部分集合）しか見ておらず、
# 片方にだけアドレスを足すと素通りした。** **レビューが実測した:**
#
# ```
# 尤もらしい ID を bash 側だけに足す   → shell 56 passed / 0 failed  （素通り）
# 同じものを TypeScript 側だけに足す   → TS   4 pass / 0 fail        （素通り）
# ```
#
# **「片方に足す」は、まさに誤帰属が入る形である。**
# **いまは両方向の一致（集合として同じ）を要求している**
# （`merge-when-green.test.sh` の「2 か所で完全に一致する」）。
# **上の 2 つの変異は、どちらも `passed 56 / failed 1` で落ちる**（実測し直した）。
ALLOWED_IDENTITIES=(
  "120390190+uonoko1@users.noreply.github.com"
  "41898282+github-actions[bot]@users.noreply.github.com"
  "366123946+uonoko-factory[bot]@users.noreply.github.com"
)

assert_branch_identity() {
  local raw emails rc=0 bad="" e total=0 seen want
  # **読めなかったことを「きれい」と読まない**（#757）。`|| rc=$?` で失敗を分ける。
  #
  # **生 JSON を受ける（`--jq` を付けない）**（#1157）。**理由は 2 つある:**
  #   1. **`--paginate` はページごとに 1 個の JSON ドキュメントを吐く**ので、
  #      **`--jq` を付けると jq がドキュメントごとに走り、畳み込みがページ境界をまたげない**
  #      （check-runs 側の docblock に同じ実測が在る）。
  #   2. **コミットの件数を数えるには配列の長さが要る**（アドレスの行数では数えられない
  #      ——**1 コミットが 2 行出すし、マージコミットは 0 行になる**）。
  raw=$(gh api "repos/$REPO/pulls/$PR/commits" --paginate) || rc=$?
  if [[ "$rc" != 0 ]]; then
    die "PR #$PR のコミットを読めませんでした（gh api が失敗）。マージしません。

       **これは「身元がきれい」ではありません。** 確かめられなかったので止めています（#757）。
         gh api repos/$REPO/pulls/$PR/commits
       $URL"
  fi
  # **手元に何コミット在るか**（**ページをまたいで畳む**ので `jq -s`）。
  # **壊れた JSON / 空は 0 件として扱う**——下の母数の門が落とす。
  seen=$(jq -s '[.[][]] | length' <<<"$raw" 2>/dev/null) || seen=0
  [[ "$seen" =~ ^[0-9]+$ ]] || seen=0

  # --- ページングの検算（#1157。**check-runs 側の #1093 と同じ型**）---------------------------
  # **何が壊れていたか**: **`--paginate` を落としても 143 本すべてが緑だった。**
  # **`gh api` は `per_page` を指定しないと 30 件で切る**ので、
  # **31 件以上のコミットを持つ枝では 31 件目以降の author / committer が読まれない。**
  # **しかも当時の母数はアドレスの行数だった**ので、**30 件ぶんの 60 行が数えられて門も通った**
  # ——**「母数が在る」ことが「取りこぼしていない」の証明になっていなかった。**
  #
  # **だから母数は、ページングされる一覧の外から取る。**
  # **`repos/<repo>/pulls/<PR>` の `.commits` は整数のカウンタ**なので、
  # **定義上ページで切られない**（実測 2026-09-30: PR #1144 で `.commits` = 3、
  # `pulls/1144/commits` の配列長も 3。費用は 0.58 秒。型は `number`）。
  # **`--jq` ではなく `-q` を使う**（単一オブジェクト応答なのでページの畳み込みは要らない）。
  #
  # **`.commits` はマージコミットも含む**（実測 2026-09-30。**初版はここを測れていなかった**
  # ——**`#1144` はマージコミット 0 件だったので、ずれるかどうかを確かめられていなかった**）:
  #
  # ```
  # PR #1150   .commits=7   --paginate の実取得=7   うちマージコミット=1
  # PR #1147   .commits=7   --paginate の実取得=7   うちマージコミット=2
  # ```
  #
  # **`seen` は非マージも含めた全件を数える**ので、**この 2 つは同じ母数を指している。**
  # **`.commits` のほうが「非マージだけ」を数えていたら、
  # マージコミットを持つ枝で毎回 `seen > want` になっていた**——**それは
  # `assert_denominator` が落とさない向き**（取りこぼしの向きだけを見る）**なので黙って通る。**
  # **つまり偽陽性ではなく「検算が効かなくなる」形だった。だから測る必要があった。**
  #
  # **身元を見るのは非マージだけ（下の `select`）だが、母数はここで全件を突き合わせる。**
  # **理由**: **取りこぼしは「どのコミットが消えたか」を選べない**
  # ——**ページの切れ目は親の数を見ないので、非マージだけ数えると
  # 「マージコミットが消えた」と「非マージが消えた」を区別できない。**
  #
  # **読めなかったら検算しない**（`assert_denominator` が数字でない母数を素通りさせる）。
  # **「母数を知らない」で止めると、この道具が別の理由で動かなくなる**（#757）。
  want=$(gh api "repos/$REPO/pulls/$PR" -q '.commits' 2>/dev/null) || want=""
  local commits_hint="gh api \"repos/$REPO/pulls/$PR/commits\" --paginate | jq -s '[.[][]] | length'"
  assert_denominator "$seen" "$want" "PR #$PR の枝のコミット" "$commits_hint"

  # **身元を見るのは非マージコミットだけ**（`select((.parents | length) < 2)`。理由は #1075）。
  emails=$(jq -rs '.[][] | select((.parents | length) < 2) | .commit.author.email, .commit.committer.email' \
    <<<"$raw" 2>/dev/null) || emails=""
  # **母数**: 1 件も読めていないのに緑にしない。**PR には必ずコミットが 1 つ以上在る。**
  [[ -n "$emails" ]] && total=$(wc -l <<<"$emails")
  if (( total == 0 )); then
    die "PR #$PR のコミットが 1 件も読めませんでした（母数 0）。マージしません。
       $URL"
  fi
  while IFS= read -r e; do
    [[ -n "$e" ]] || continue
    local ok=0 a
    for a in "${ALLOWED_IDENTITIES[@]}"; do [[ "$e" == "$a" ]] && ok=1 && break; done
    (( ok )) || { [[ "$bad" == *"$e"* ]] || bad+="$e "; }
  done <<<"$emails"
  if [[ -n "$bad" ]]; then
    die "PR #$PR の枝に、本人確認していない identity でコミットされたものがあります。マージしません（#1101）。

       見つかった: ${bad% }
       許すのは:   ${ALLOWED_IDENTITIES[*]}

       **squash merge は author から Co-authored-by を合成します。**
       **このままマージすると、そのアドレスの持ち主が Contributors に出ます**
       （2026-09-28 に実際に起きました: 219112946 → github.com/MLehnus）。

       担当者にコミットし直してもらってください:
         git -c user.email=${ALLOWED_IDENTITIES[0]} rebase --exec \\
           'git commit --amend --reset-author --no-edit' origin/main
       $URL"
  fi
  # **母数を出す**（#757 / #1157）: **「何件見たか」だけでは「全部見たか」が分からない。**
  # **読んだコミット数 / PR が言うコミット数**を並べる——**合っていないことが目で見える。**
  # **母数を読めなかったときは `?` と書く**（**「読めなかった」を「一致した」と書かない**）。
  log "枝のコミットの身元を確かめました（コミット $seen 件 / PR が言う ${want:-?} 件、アドレス $total 件すべて本人確認済み）"
}
assert_branch_identity

# --- 2. bring up to date ----------------------------------------------------------------------
# merge_main_locally — fallback for `gh pr update-branch` being refused because the gh OAuth
# token lacks the `workflow` scope (the PR touches .github/workflows/*, #200). Merges
# origin/main into the PR head in a temporary worktree and pushes it over SSH (SSH keys are not
# limited by OAuth scopes). A merge conflict aborts cleanly: nothing is pushed, the worktree is
# removed, and the script exits with a message; other failures are logged, not fatal.
merge_main_locally() {
  local root tmp wt
  root=$(git rev-parse --show-toplevel 2>/dev/null) \
    || { log "not inside a git checkout; update PR #$PR manually"; return 1; }
  log "update-branch refused (workflow scope) → merging origin/main locally and pushing via SSH"
  git -C "$root" fetch origin \
      "+refs/heads/main:refs/remotes/origin/main" "+refs/heads/$HEAD:refs/remotes/origin/$HEAD" \
    || { log "git fetch failed; update PR #$PR manually"; return 1; }
  tmp=$(mktemp -d)
  wt="$tmp/wt"
  if ! git -C "$root" worktree add --detach "$wt" "origin/$HEAD"; then
    rm -rf "$tmp"
    log "could not create a temporary worktree; update PR #$PR manually"
    return 1
  fi
  if ! git -C "$wt" merge --no-edit origin/main; then
    git -C "$wt" merge --abort || true
    git -C "$root" worktree remove --force "$wt" || true
    rm -rf "$tmp"
    die "origin/main conflicts with $HEAD — resolve the conflict manually (nothing was pushed)"
  fi
  # push できたかを**返り値で伝える**（#392 のレビュー指摘）。呼び出し側はこれを見て
  # repin するかを決める。失敗したのに repin すると、その窓の他人の push を飲み込む。
  local pushed=0
  git -C "$wt" push "git@github.com:$REPO.git" "HEAD:refs/heads/$HEAD" \
    || { pushed=1; log "SSH push of the merged $HEAD failed — push it manually"; }
  git -C "$root" worktree remove --force "$wt" || true
  rm -rf "$tmp"
  return "$pushed"
}

# repin_head — 我々自身がブランチを進めた後（update-branch / ローカルマージ）に基準を取り直す。
# これをしないと、自分で動かした HEAD を「他人が push した」と誤検出して毎回中断してしまう。
#
# **既知の限界（塞げていない窓）**: `gh pr update-branch` は新しい oid を返さないので、
# ここは「今の HEAD」を読み直すしかない。**update-branch が成功してから、この API 読みが
# 返るまで**の1リクエスト分（サブ秒）に人が push すると、それを自分の更新として飲み込む。
# 完全に塞ぐには「新しい HEAD の親に旧 HEAD_OID が含まれるか」まで見る必要がある。
# 窓が極めて狭いのと、docs/WORKING_AGREEMENT.md の「マージ処理を走らせたらそのブランチには
# 触らない」が一次防御になっているので、いまは受け入れている。**「成功時だけ repin すれば
# 完全に安全」ではない**ことを、次に読む人のために書いておく。
# **実地で踏んだ**（PR #396 のマージ時）: `gh pr update-branch` が返った直後に読むと、
# GitHub 側にまだ新しい commit が見えておらず**古い oid が返る**。そのまま基準にすると、
# 次の assert_head_unchanged が「自分で作ったマージコミット」を他人の push と誤検出して中断した。
#
# 「変わったら採用」では**自分の更新と他人の push を区別できない**（レビューが指摘した窓）。
# `update-branch` が作るのは**旧 HEAD を親に持つマージコミット**なので、**親を見て確かめる**:
# 新しい HEAD の親に旧 HEAD_OID が含まれていれば、それは我々が作らせたもの。
# 含まれなければ（＝人が直接 push した）**基準を動かさず**、assert_head_unchanged に判断を委ねる。
# is_our_merge_commit <new-oid> <old-oid> → 0 なら「main を取り込んだだけ」
# `update-branch`（および GitHub の "Update branch"）が作るのは
# **旧 HEAD を親に持つマージコミット**。それだけを我々の更新とみなす。
#
# **親に旧 HEAD がある = 安全、ではない**（#414）: 誰かが旧 HEAD の上に普通のコミットを
# 積んだ場合も親には旧 HEAD が入る。その追加分は検査を通っていないのでマージしてはいけない。
# 区別のため**親が2つ以上あること**も要求する（マージコミットかどうか）。
is_our_merge_commit() {
  local oid=$1 before=$2 parents n
  parents=$(gh api "repos/$REPO/commits/$oid" -q '.parents[].sha' 2>/dev/null || true)
  n=$(grep -c . <<<"$parents" || true)
  [[ "$n" -ge 2 ]] || return 1                                   # 普通のコミットは受け入れない
  [[ $'\n'"$parents"$'\n' == *$'\n'"$before"$'\n'* ]]          # 旧 HEAD を親に持つか
}

repin_head() {
  local oid before=$HEAD_OID attempt
  for attempt in 1 2 3; do
    oid=$(gh pr view "$PR" --json headRefOid -q .headRefOid 2>/dev/null || true)
    if [[ -n "$oid" && "$oid" != "$before" ]]; then
      if is_our_merge_commit "$oid" "$before"; then
        HEAD_OID=$oid   # 旧 HEAD を親に持つマージコミット = 取り込んだだけ
        return 0
      fi
      log "note: $oid is not a merge of $before — not ours; leaving the guard to decide"
      return 0
    fi
    sleep 2   # API にまだ見えていないだけかもしれないので、数回だけ待つ
  done
  log "note: the branch head still reads $before after the update; not re-pinning"
  return 0
}

# assert_head_unchanged — マージ直前に呼ぶ。起動時（またはこちらが更新した時点）の HEAD と
# 今の HEAD がずれていたら**中断する**（#392）。
# PR #389 で踏んだ: マージ処理を起動した後に同じブランチへ push したところ、スクリプトが
# **古い方をマージしてブランチを削除**した。commit は手元に残っていたので cherry-pick で
# 復旧できたが、気づかなければ失われていた。
# 新しい方を勝手にマージしないこと：**検査は古い HEAD に対して走っている**ので、
# 追加分は誰にも検査されないままマージされる。人がやり直すのが正しい。
assert_head_unchanged() {
  local now
  now=$(gh pr view "$PR" --json headRefOid -q .headRefOid)
  [[ "$now" == "$HEAD_OID" ]] && return 0
  # **自分で動かしていない取り込み**（GitHub の "Update branch"、auto-update）でも HEAD は動く。
  # `update_if_behind` は BEHIND のときしか走らないので、BLOCKED（CI 待ち）の間に
  # 取り込まれると repin されず、ここで毎回止まっていた（#414。PR #409 で2回踏んだ）。
  # **旧 HEAD を親に持つマージコミット**なら取り込んだだけなので、基準を進めて続行する。
  if is_our_merge_commit "$now" "$HEAD_OID"; then
    log "branch was updated with main elsewhere ($HEAD_OID → $now); continuing"
    HEAD_OID=$now
    return 0
  fi
  die "PR #$PR ($HEAD) の HEAD がこの処理の開始後に動きました（${HEAD_OID:0:7} → ${now:0:7}）。
       追加されたコミットは検査を通っていないので、マージしません。
       新しい HEAD で流し直してください: scripts/po/merge-when-green.sh $PR"
}

# update_if_behind [state] → 0 when an update was attempted (checks will re-run), 1 otherwise.
# A failed update is logged, not fatal: the merge step then surfaces the real blocker. The one
# exception is the workflow-scope refusal, which is handled by merge_main_locally (see above).
update_if_behind() {
  local state=${1:-} err
  [[ -n "$state" ]] || state=$(gh pr view "$PR" --json mergeStateStatus -q .mergeStateStatus)
  [[ "$state" == "BEHIND" ]] || return 1
  log "branch is behind main → gh pr update-branch"
  # **成功したときだけ** repin する（#392 のレビュー指摘）。
  # 無条件に repin すると、更新が失敗した場合も「今の HEAD」を読み直してしまい、
  # **その窓で人が push したコミットを自分の更新として飲み込む**。
  # assert_head_unchanged が守るはずの #389 が、そのまま戻ってくる経路だった。
  # 特に起きやすいのは、ポーリング中に main が動いて BEHIND になる普通の筋。
  if err=$(gh pr update-branch "$PR" 2>&1); then
    repin_head   # 自分で進めた分は「他人の push」ではない
  else
    [[ -n "$err" ]] && printf '%s\n' "$err" >&2
    if [[ "$err" == *workflow*scope* ]]; then
      # ローカルマージ + SSH push。**push が成功したときだけ** repin する
      if merge_main_locally; then repin_head; fi
    else
      log "could not update branch (conflicts? update it manually)"
    fi
  fi
  return 0
}
update_if_behind "$MERGE_STATE" || true

# --- 3. poll checks ---------------------------------------------------------------------------
approve_pending_runs() {
  local run
  # `gh api -q` prints nothing for an empty list; each approval is best-effort (permissions).
  for run in $(gh api "repos/$REPO/actions/runs?branch=$DATA_BRANCH&status=action_required" -q '.workflow_runs[].id'); do
    log "approving action_required run $run"
    gh api -X POST "repos/$REPO/actions/runs/$run/approve" >/dev/null || log "could not approve run $run (approve it in the Actions UI)"
  done
}

# fetch_checks — `commits/<sha>/check-runs` を読み、各チェック名を pass/pending/fail に分類する
# （`\(bucket)\t\(name)` 形式。`gh pr checks` の --json name,bucket と同じ形にして、以降の awk を
# そのまま使い回す）。
#
# **`gh pr checks` を使わない理由（#561）**: `gh pr checks` の bucket は `status` から作られる。
# GitHub 側の不整合で `status: in_progress` のまま `conclusion` が既に付くことがあり
# （実際に PR #534 の forbidden-patterns で observed: completed_at も入っていた）、
# その場合 bucket は "pending" のままになる。**`conclusion` が付いていれば、`status` に関わらず
# 結論が出ている**ので、`conclusion` を最優先で読む。
#
# 判定:
#   conclusion が null                              → pending（まだ実行中で結論なし）
#   conclusion が success / neutral / skipped        → pass
#   conclusion がそれ以外（failure/cancelled/timed_out/action_required/stale 等） → fail
#
# 出力は `<bucket>\t<name>\t<conclusion>\t<details_url>` の4列（#858 で 3・4 列目を足した）。
# **赤いときに「何で赤いのか」を、押す人がその場で読めるようにするため**:
#   - `conclusion`  `failure` と `cancelled` と `timed_out` は読む人にとって別の話で、
#                   「押してよいか」の判断がそこで変わる
#   - `details_url` **その job のログの URL**。`--net-deletions` が鳴ったときに
#                   「どのファイルの何行が減っているか」が書いてあるのは**そのログの中だけ**で、
#                   PR の画面にも `gh pr checks` の一覧にも出てこない（#858 で PO が指摘）。
#                   **数字をここで作り直さない**——検査が既に数えたものを指すだけにする。
#                   作り直すと二重の実装になり、片方が古くなったときに嘘をつく。
# pending は conclusion が null なので3列目は空になる。既存の awk は $1/$2 しか見ないので
# 列を足しても読み方は変わらない。
#
# 同名のチェックが複数回現れることがある。**そのとき「最新の1件」を見てはいけない**（#1054）:
# `map(max_by(.started_at))` だと、**`failure`(10:00) と `skipped`(10:05) が並んだときに
# `skipped` が勝って `pass` に分類され、REQUIRED_RED が空になってマージされる。**
# **#1021 で 4 回起きた誤マージと同じ構造**（歯止めが在るつもりで無い）。
#
# **同名グループは「最も悪い 1 件」に畳む**: fail > pending > pass。
#   - fail が 1 件でもあれば fail。**赤が新しい緑に塗り替えられない**
#   - fail が無く pending があれば pending（まだ結論が出ていない）
#   - 全部 pass 系なら pass
# **重複そのものを赤にはしない**（2 本とも緑なら緑）。**件数は 1 件として数える**
# （`required_total` を二重に数えると、ログの「必須 N 件」が嘘になる）。
#
# **実測（2026-09-27、直近 60 PR の HEAD）**: `conclusion: skipped` の check run は **60 件**、
# **その 60 件すべてが `issue-secrets`** で、**60 PR すべてに 1 件ずつ出ている（60/60 PR）**。
# **`if:` で止めた job は「走らない」のではなく `skipped` の check run が作られる**
# （job レベルの `if:` はワークフロー全体で 6 件）。
# **この数字は 1 回測り直している**（#1064 の 2 度目のレビュー指摘）: 最初に
# 「直近 200 PR で 30 件」と書いたが、**同じソースに「`issue-secrets` は 61 PR に出る常連」とも
# 書いてしまい、自分自身と桁が合っていなかった。** 60 PR で既に 60 件なので、前者が誤り
# （古い PR には `security.yml` の当該 job がまだ無く、母数の取り方が揃っていなかった）。
# **結論は弱まるどころか強まる——`skipped` は例外ではなく全 PR に出る。**
#
# **同名重複は「起きうる」ではなく、`main` で今まさに起きている**
# （#1064 のレビューで PO が発見、担当者が追試。2026-09-27）:
#
#   $ gh api repos/<repo>/commits/7aeede2a/check-runs     ← 当時の main の HEAD
#     production  skipped  2026-09-27T08:00:32Z    ← 1 番目（新しい）
#     production  failure  2026-09-27T07:03:25Z    ← 2 番目（古い）
#
#   $ jq 'group_by(.name)|map(max_by(.started_at))|.[]|select(.name=="production")'
#     production  skipped     ← **pass 扱い。failure が隠れる**
#
# **原因は `monitor.yml` の `production` / `staging`**（job レベルの `if:` 付き）で、
# **スケジュール実行が同じ commit に何度も走り、`failure` のあとに `skipped` が乗る**。
# **実測: main の直近 30 コミットに同名重複 7 グループ、うち 3 つが「fail + pass」の形**
# （`7aeede2a` の `production` / `177a06ac` の `production` / `2f98748a` の `guard`）。
#
# **`production` / `staging` / `guard` はどちらの一覧にも無い＝必須扱い**（fail-closed）なので、
# **`--allow-nonrequired-red` では通せない。黙って通るしかなかった。**
#
# **PR 側の経路でも、もう起きている**（#1050 はマージ済み。「生きる」ではなく「生きている」）:
#   - `#1050` の前: 同名が同じ commit に 2 本並んだ例は **0 件 / 200 PR**（同じ workflow が
#     同じ commit で 2 回走った例も **0 件 / 60 PR**）。**「0 件」であって「数えていない」ではない。**
#   - `#1050` の後: `pr-body.yml` が `types: [..., edited]` で走るので**同じ head_sha に複数 run**が
#     できる。**実測（直近 60 PR の HEAD、2026-09-27）: `pr-closes` の n=2 が 5 PR**
#     （#1032 / #1043 / #1062 / #1064 / #1068。**#1064 はこの変更自身の PR である**）。
#     run 単位でも `fed085e2` に **5 run**、`04b15d9b` に **2 run** を実測した。
#   - **`cancelled` と `success` が並ぶ形も実測した**（#1216。**かつてここには「推論であって
#     実測ではない」と書いてあった**。測り直したので書き換える）。
#     **実測 2026-10-07、`pr-body.yml` の run 380 件**（`actions/workflows/<id>/runs --paginate`
#     の全件。母数は 380 で、以前の 25 件ではない）: `success` 354 / `failure` 23 / `cancelled` 3。
#     **`cancelled` は 0 件ではなく 3 件だった。**
#     **その 3 件は 3/3 で、同じ head_sha に `success` の run が並んでいる**
#     （`50f25493` / `db622d9b` / `1b87ea85`）。
#
#     **check-runs の層でも並ぶ**（**この道具が読むのはこちらである**）:
#       50f25493  pr-closes  success    2026-10-04T10:14:00Z
#       50f25493  pr-closes  cancelled  2026-10-04T10:13:48Z
#       db622d9b  pr-closes  success    2026-09-28T05:37:32Z
#       db622d9b  pr-closes  cancelled  2026-09-28T05:37:29Z
#       7b46a050  pr-closes  cancelled  2026-10-05T04:21:22Z   ← 起票時の実測（#1216 本文）
#       7b46a050  pr-closes  success    2026-10-05T04:21:27Z   （5 秒差）
#
#     **run の層と check-runs の層は一致しない。** `1b87ea85` は **run が `cancelled` なのに
#     check-runs は `success` が 2 本**で、**この道具からは `cancelled` が見えない**。
#     **run を数えて「この道具が何を見るか」を言ってはいけない**——層が違う。
#
#     **発火条件（再現の手順）**: **`git push --force-with-lease`**。
#     `pr-body.yml` は `concurrency: {group: pr-body-${github.ref}, cancel-in-progress: true}`
#     なので、**1 本目が走っている間に同じ ref を差し替えると 1 本目が取り消される**。
#     1. PR を立てる（`pr-closes` が走り出す）
#     2. **数秒以内に force-push する**（`git rebase origin/main` の押し直しなど）
#     3. 1 本目が `cancelled`、2 本目が `success` で、同じ head_sha に並ぶ
#     **「速すぎて発火しない」と書いていたのは本文の `edited` 経路の話**で、
#     **`edited` は head_sha を変えないので取り消しても同じ sha の中の話になる**。
#     **force-push 経路では発火する。**
#
#     **`gh run rerun` では緑にならない**（#1216 の筋道。**実測で 3/3**）:
#     **`cancelled` を持った 3 つの sha は、2026-10-07 の時点でも 3/3 がその sha で赤いまま**
#     （`50f25493` と `db622d9b` は `cancelled` のまま、`7b46a050` は rerun して `failure`）。
#     **1 件も緑になっていない。** rerun は check run の conclusion を置き換えはするが、
#     **置き換えた先が緑とは限らない**——`7b46a050` の rerun は**古い本文を replay して
#     `failure`** を返した（`gh run rerun` は attempt 1 の payload を使う）。
#     **3 件が実際に解決したのは、どれも「新しい commit を push して head_sha を変えた」**
#     （`7b46a050`→`7f474626` は空コミット、`50f25493`→`da04dee8`、`db622d9b`→`2178f885`）。
#     **だからこの道具は「再実行で解消できる」と案内しない**（#1216 やること 2 は見送った。
#     **実測 3/3 で解消していないので、言えば嘘になる**）。**案内するなら「押し直す」である。**
#     **ここは緩めない**: `cancelled` を無視すると**本当に取り消された検査が緑に見える**。
#   - **`pr-closes` は GitHub の必須チェックではない**（実測:
#     `branches/main/protection` の `required_status_checks.contexts` は
#     `["check","gitleaks","forbidden-patterns","audit"]` の 4 件で、`pr-closes` は入っていない）。
#     **この道具の REQUIRED_CHECKS には入っているので、止まるのはこの道具だけ**
#     ——つまり **GitHub は許すので、この道具が唯一の歯止めだった。**
#
# **`skipped` は pass のまま置く**（#1054 やること 3）。**check-runs API では
# 「走っていない」と「走らせる必要がなかった」を分けられない**: `conclusion: skipped` には
# job の `if:` が false だった場合も、`concurrency` で消えた場合も同じ値が入り、
# 区別する欄が無い。**分けられないので、`skipped` を赤にする（選択肢 B）は採らなかった**
# ——`issue-secrets` は**実測で直近 60 PR の 60 件すべてに出る**（上の数字と同じ測定）。
# かつ REQUIRED/NONREQUIRED のどちらの一覧にも無い＝**必須扱い**なので、
# 赤にすると**全 PR が永久に止まる。**
#
# **変異で確かめた（#1064 の 3 度目のレビュー後に全部測り直した。母数は po のテスト 178 件）:**
#   M1  `max_by(severity)` → `max_by(.started_at)` に戻す       → 9 件落ちた
#   M2  `skipped` を pass の一覧から外す（選択肢 B）             → 6 件落ちた
#   M3  `severity` を全部 0 にする（= `map(last)` と等価）       → 4 件落ちた
#   M4  `severity` を反転（pass 2 / fail 0）                     → 11 件落ちた
#   M5  `group_by(.name) | map(max_by(severity))` を丸ごと消す   → 4 件落ちた
#   M6  `pending` の重みを `fail` より高くする                   → 1 件落ちた
#   X7  `map(first)`                                            → 10 件落ちた
#   X8  `map(last)`                                             → 4 件落ちた
#   X9  `.[1]`（単独グループを壊さない形）                       → 2 件（**1 本目のレビュー時は 0 件＝素通り**）
#   X10 `.[2]`（同）                                            → 11 件落ちた
#   X11 `.[-2]`（同）                                           → 9 件落ちた
#   X12 `map(min_by(severity))`                                 → 11 件落ちた
#   T1  `.[0:2] | max_by(severity)`（範囲を切る）                → 1 件（**追加前は 0 件＝素通り**）
#   T2  `.[0:3] | max_by(severity)`（同）                        → 1 件（**追加前は 0 件＝素通り**）
#   U2  `sort_by(.started_at)|reverse|.[0:2]|max_by(severity)`   → 1 件（**追加前は 0 件＝素通り**）
#   Z1  `// 2` → `// 0`                                         → **0 件（等価変異。上に理由）**
#   Z2  `// 2` を削除                                           → **0 件（等価変異。上に理由）**
#
# **#1064 の 4 度目・5 度目のレビューで足した変異（母数は po のテスト 180 件）。
# 6 件すべてが 178 件全部緑で素通りしていた**——**自分で当て直して再現し、直してから測った**:
#   T3  `.[0:4] | max_by(severity)`                             → 0 件 → **1 件**（fixture C が殺す）
#   T4  `.[0:5] | max_by(severity)`                             → 0 件 → **1 件**（同）
#   H3  `.[-4:] | max_by(severity)`                             → 0 件 → **1 件**（fixture D が殺す）
#   R5  `.[-5:] | max_by(severity)`                             → 0 件 → **1 件**（同）
#   R6  `sort_by(.started_at) | .[-4:] | max_by(severity)`       → 0 件 → **1 件**（fixture C が殺す）
#   N1d `if length > 6 then max_by(.started_at) else …`          → 0 件 → **2 件**（C と D の両方）
#   T5  `.[0:6] | max_by(severity)`                             → **0 件のまま（下に理由。個別には殺せる）**
#
# **母数の守り（#757）も変異で確かめた——この PR で壊していない**:
#   `if [[ -z "$pending" && "$total" -gt 0 ]]` → `if [[ -z "$pending" ]]`  → **2 件落ちた**
#     FAIL `858: 母数が 0 のときは緑にしない（--allow-nonrequired-red があっても）`
#     FAIL `merge: data/refresh → approves action_required runs while waiting`
#
# **偽陽性も測り直した——0/20 から動いていない**: マージ済み PR 20 件で
# 旧実装（`max_by(.started_at)`）と新実装（`max_by(severity)`）の赤い名前の集合を突き合わせ、
# **差があった PR は 0 / 20。** **この変更で新たに止まる PR は 1 件も無い。**
#
# **変異は `map(max_by(severity))` の「実物の jq 1 行」にだけ当てた。**
# **罠がある**（5 度目のレビュアーが踏み、担当者も一度踏んだ）: **同じ文字列が上の M5 の行の
# コメントにも出るので、ファイル全体への最初の 1 置換ではコメントだけが変わり、
# 「全部素通り」に見える。** **行を固定してから測ること。**
#
# **X7 / X8 / M3 は #1064 のレビューで足した変異で、最初は素通りしていた**（重要な反省）:
# **X7 は 173 件中 172 件緑で通った。** 原因は**実装ではなく fixture の並び順**で、
# **赤をいつも配列の先頭に置いていたので「重み最大を採る」と「先頭を採る」が区別できていなかった。**
# 並びを本物の API と同じ「新しい順」に直したら 9 件落ちるようになった。
# **さらに `max_by` は同値のとき最後の要素を返す**（実測: `[a,b,c] | max_by(0)` → `c`）ので、
# **赤を末尾に置くだけでは M3 / X8 が素通りする**（実測: 並べ替え直後の M3 は 174 件全部緑だった）。
#
# **「先頭・末尾・真ん中に置け」という指針は誤りだった**（#1064 の 2 度目のレビューで判明）:
# **3 要素では「真ん中」＝ index 1 なので、`map(.[1])` は赤を返して生き残る。**
# 実測: `map(if length>1 then .[1] else .[0] end)`（単独グループを壊さない形の `.[1]`）が
# **176 件全部緑で素通りした。** 当時の fixture 12 件は、重複グループの最悪の run が
# **例外なく index 1** に置かれていた。
#
# **「4 本並べて赤を index 0 だけに置けば足りる」という次の指針も誤りだった**
# （#1064 の 3 度目のレビュー）。**index 0 の fixture は「位置で選ぶ実装」を全部殺すが、
# 「見る範囲を切る」実装は殺さない**——**赤が先頭にあると、先頭だけを見る窓は赤を掴む。**
# 実測（当時の 177 件）: **どちらも 177 件全部緑で素通りした**
#   T1 `map(.[0:2] | max_by(severity))`
#   U2 `map(sort_by(.started_at) | reverse | .[0:2] | max_by(severity))`
# **U2 がとくに怖い**: 「再実行は直近の試行だけ見ればいい」は **M1 を直すときに人が書きそうな
# 中間形**で、`severity` も `group_by` も `// 2` も正しく残るので**目視では違和感が無い。**
#
# **いま fixture は 4 本立てで守っている**（自分で検算した）:
#   A `t_1054_red_at_index_zero_only_of_four`   赤 index 0（4 本）
#     → `first` 以外の**位置で選ぶ実装**が全部落ちる（`first` は赤が先頭の別 fixture が殺す）
#   B `t_1054_red_far_from_both_ends`           赤 index 3（6 本）
#     → `.[0:2]` / `.[0:3]` / `.[1:]` / `.[-2:]` など**狭い範囲を切る実装**が落ちる
#   C `t_1054_red_at_index_five_of_eight`       赤 index 5（8 本）
#     → `.[0:4]` / `.[0:5]` と**長さで分岐する実装**（`length > 6`）が落ちる
#   D `t_1054_red_early_with_all_pass_tail`     赤 index 2・末尾 5 件全 pass（8 本）
#     → `.[-4:]` / `.[-5:]` など**末尾側の窓**が落ちる
#
# **【訂正】ここに「`.[0:4]` は構造的に殺せない／fixture を伸ばしても消えない」と書いていたが、
# それは誤りだった**（#1064 の 4 度目・5 度目のレビューで名指しの訂正を受けた。**測ったら消えた**）。
# **C を 1 本足したら `.[0:4]` は落ちた**（実測 0 件 → 1 件）。
#
# **正しい命題**（**誤りの形は、正しい全称命題から誤った個別命題を導いたこと**）:
#   - **正しい**: `.[0:n]` は `n >= 配列の長さ` のとき配列全体を見るので本番実装と同じ答えを返す。
#     **どんな有限の fixture にも「それより広い窓」がある。**
#   - **正しい**: **どの特定の `n` も、長さ > n・赤を index >= n に置いた fixture 1 本で必ず殺せる。**
#   - **誤り**: 「だから `.[0:4]` は殺せない」。**殺せないのは「全ての `n` を有限本で同時に」であって、
#     個別の `n` は殺せる。**
#
# **「構造的に不可能」と書く前に測る**（#1067 で直した規則。ここで同じ型をまた踏んだ）。
#
# **#1064 では「これで全部」が 3 回続けて外れ、その後「構造的に殺せない」も外れた**
# ——1 回目「3 位置を揃える」、2 回目「index 0 だけで十分」、3 回目「`.[0:n]` は構造的」、
# 4 回目「末尾側の窓 `.[-n:]` を 1 本も見ていなかった」。**だから「全部」とは書かない。**
# **5 回連続で穴は「境界のすぐ外側」だった**ので、いま塞げているのも
# **C / D が届く n までである**（先頭側 `.[0:5]` まで、末尾側 `.[-5:]` まで）。
# **より広い窓（`.[0:6]` / `.[-6:]`）は生き残る。個別には殺せるが、この 4 本では殺していない。**
#
# **M5 が 4 件しか落ちないのは検査の穴ではない**: 畳まなければ**同名の赤い行がそのまま残る**ので、
# REQUIRED_RED には入る（＝マージは止まる）。落ちるのは件数を見ている 4 件だけで、
# これは**件数のログが嘘になる**という別の害である。その 4 件を消すと、
# 畳む処理が挙動に効かない飾りになる。
#
# 作業合意「CI の状態は commit を固定して読む」（2026-09-05）:
# branch protection が読むのも `commits/<PR の HEAD>/check-runs` なので、これに合わせる。
#
# **【#1093 で直した】`--paginate` が無く、実データで 30 件で切れていた**
# （#1064 の 4 度目・5 度目のレビューの指摘。**#1093 の担当者も自分で測り直した**）:
#
#   $ gh api "repos/<repo>/commits/42f9c225/check-runs"              → returned 30 / total_count 53
#   $ gh api "repos/<repo>/commits/42f9c225/check-runs" --paginate   → returned 53 / total_count 53
#
#   30 件で消えていた名前（8 件）:
#     audit / check / docker-web / forbidden-patterns / gitleaks / issue-secrets /
#     pr-closes / stale-base
#
# **消えていたのは branch protection の必須 4 件**（`check` / `gitleaks` / `forbidden-patterns` /
# `audit`）**＋この道具の必須 `pr-closes` の、全部である。**
# **消えたチェックは「無い」ものとして扱われる**ので、赤がそこに居れば黙って緑になる。
#
# **`--paginate` だけでは足りない**（#1093 で測った。gh 2.89.0）:
#
#   $ gh api ".../check-runs?per_page=5" --paginate | jq -s length   → **11**
#
# **`--paginate` はオブジェクト応答を 1 個の JSON に畳まない**——**ページごとに 1 個の JSON
# ドキュメントを並べて吐く。** `-q` を付けると **jq はドキュメントごとに走る**ので、
# **`group_by` の畳み込みがページ境界をまたげない**（同名の run が別ページに分かれると
# 畳まれずに 2 行出て、「検査 N 件」のログが嘘になる）。実測で `.check_runs|length` は
# **`5` が 10 行**返った（1 行ではない）。
#
# **だから `-q` をやめ、生 JSON を受けて `jq -s` で束ねてから 1 回だけ畳む。**
# `--paginate` は付ける: **gh は per_page を指定しないと `--paginate` 時に 100 を補う**ので
# 100 件までは 1 ページで足りるが、**100 件を超えたら本当に複数ページになる**（束ねる側が要る）。
#
# **母数の検算**（#757 の「0 件と数えていないを区別する」の check-runs 版）:
# **`total_count` より少ない run しか手元に無いなら、取りこぼしている。**
# **黙って「全部緑」にせず落ちる。** 30/53 はまさにこの形だった。
# `total_count` が**無い**応答では検算しない——「母数を知らない」と「取りこぼした」は別で、
# 無いだけで止めるとこの道具が別の理由で動かなくなる。
fetch_checks() {
  local raw
  # **生 JSON を受ける（`-q` を付けない）。** `--paginate` は**ページごとに 1 個の JSON
  # ドキュメント**を吐くので、`-q` を付けると jq がドキュメントごとに走って
  # **畳み込みがページ境界をまたげない**（上の docblock の実測）。
  #
  # **`|| return 1` で応答を捨ててはいけない**（#1116 のレビューで見つかった。**PO も再現した**）。
  # **gh は「赤いチェックを含む応答を出しきってから非ゼロで終わる」ことがある**ので、
  # 捨てると**赤を読まずにタイムアウトへ倒れる**。**マージはしない（どちらも die）ので
  # fail-open では無い**が、**止まる理由が「赤い」から「読めなかった」に変わる**——
  # **ログが「何が起きたか」を伝えなくなる。**
  #
  # **対照実験**（`a failed check aborts without merging` の assert を
  # `"checks failed on PR #12"` に締めて両方で流す）:
  #   origin/main → passed: 199 failed: 0   ← 赤を読んでいる
  #   捨てる版    → passed: 205 failed: 1   ← 赤を読んでいない
  #
  # **だから終了コードで捨てず、中身で決める。** 取りこぼしは下の母数の検算が捕まえるので、
  # **「短い応答を黙って通す」道は開かない**（そちらは die する）。
  raw=$(gh api "repos/$REPO/commits/$HEAD_OID/check-runs" --paginate) || true

  # **母数の検算**（#757）: `total_count` が言う件数だけ手元にあるか。
  # **どのページの `total_count` も同じ値**を返す（実測: per_page=5 の 11 ページ全部が 53）ので、
  # **最初の 1 つ**を母数とする。**少なければ取りこぼしている**ので、黙って緑にせず落ちる。
  # `total_count` が無い応答では検算しない（`null` を出して呼び出し側で読み飛ばす）。
  #
  # **読めなかった応答（空・壊れた JSON）は「検査 0 件」として返す**——
  # **呼び出し側の `-gt 0`（#757）が pending 扱いで待ち続ける**ので、
  # **「読めなかった」が「全部緑」になることはない。**
  #
  # **比較そのものは `assert_denominator` にしか無い**（#1157）。
  # **ここと `assert_branch_identity` の 2 か所が同じ型の穴を持っていて、
  # check-runs 側だけが直っていた**——**判定を 2 か所に書くと、また片方だけ直る。**
  local got want
  got=$(jq -s '[.[].check_runs[]] | length' <<<"$raw" 2>/dev/null) || return 0
  want=$(jq -rs 'map(.total_count) | map(select(. != null)) | if length == 0 then "null" else .[0] end' <<<"$raw" 2>/dev/null) || return 0
  local checks_hint="gh api \"repos/$REPO/commits/$HEAD_OID/check-runs\" --paginate | jq -s '[.[].check_runs[]] | length'"
  assert_denominator "$got" "$want" "check-runs（$HEAD_OID）" "$checks_hint"

  # shellcheck disable=SC2016  # $r/$bucket は jq の変数。シェルに展開させないためのシングルクォート
  # **#1069 との統合**（#1116 のレビューで手順を書き直した）。
  # `skipped` を緑と数えてよい名前を jq に渡す。**`--argjson` を使う**——
  # **`gh api` には無いが、素の `jq` には在る**（実測: `gh api --help` の `--argjson` は 0 件）。
  # **#1093 で `gh api -q` をやめて `jq` を直接呼ぶようにしたので、
  # 一覧をプログラム本文に文字列で埋め込む必要が無くなった**（引用の心配も消える）。
  # #1069 が `jq -R . | jq -sc .` で引用を jq にやらせていた意図は、そのまま保たれる。
  local skippable_json
  skippable_json=$(printf '%s\n' "${SKIPPABLE_CHECKS[@]}" | jq -R . | jq -sc .)
  jq -rs --argjson skippable "$skippable_json" '
    def bucket_of:
      if .conclusion == null then "pending"
      elif (.conclusion == "success" or .conclusion == "neutral") then "pass"
      elif .conclusion == "skipped" then
        (if (.name as $n | $skippable | index($n)) then "pass" else "fail" end)
      else "fail" end;
    # 悪い順の重み。**同名グループからこれが最大の 1 件を採る**（fail が緑に塗り替えられない）。
    # **`// 2` は fail-closed**（#1064 のレビュー指摘 5）: `{...}[key]` は**知らないキーで null を
    # 返し、`max_by` は null を最小として扱う**ので、この表が痩せたり綴りを間違えたりすると
    # **その bucket が「いちばん軽い」ことになって消える**。**分からないものは fail の重み**に倒す。
    #
    # **これは「単独では変異で殺せない防御」である**（#1064 の 2 度目のレビュー。**測った**):
    #   `// 2` → `// 0` にする  → 177 件全部緑（0 件落ちた）
    #   `// 2` を削除する        → 177 件全部緑（0 件落ちた）
    # **上の表が正しい限り `bucket_of` は 3 語しか返さないので、`// 2` は到達不能**（等価変異）。
    # **効くことは jq で直接確かめた**が、**テストは有無を区別できない**——
    # つまり**これは測って裏づけた防御ではなく、表が痩せた将来に備えた保険**である。
    # そう明記しておく（**測っていないものを、測ったものと並べない**）。
    def severity: ({"pass": 0, "pending": 1, "fail": 2}[bucket_of]) // 2;
    # **`-s` で全ページを 1 本の配列に束ねてから畳む**（`[.[].check_runs[]]`）。
    # ページごとに畳むと、同名の run が別ページに分かれたとき 2 件に数えられる。
    [.[].check_runs[] | {name, status, conclusion, started_at, details_url}]
    | group_by(.name)
    | map(max_by(severity))
    | .[]
    | . as $r
    | ($r | bucket_of) as $bucket
    | "\($bucket)\t\($r.name)\t\($r.conclusion // "")\t\($r.details_url // "")"
  ' <<<"$raw"
}

# classify_failures — fail の行を「必須」と「必須でない」に振り分け、シェル変数に置く。
# REQUIRED_RED / NONREQUIRED_RED は名前だけ（空白区切り）、NONREQUIRED_RED_DETAIL は
# `name (conclusion)` 形式——**黙って押さない**ための読み上げ用（#858）。
classify_failures() {
  local name concl url
  REQUIRED_RED=""; NONREQUIRED_RED=""; NONREQUIRED_RED_DETAIL=""; NONREQUIRED_RED_LOGS=""
  while IFS=$'\t' read -r _ name concl url; do
    [[ -n "$name" ]] || continue
    if is_required_check "$name"; then
      REQUIRED_RED+="$name "
    else
      NONREQUIRED_RED+="$name "
      NONREQUIRED_RED_DETAIL+="$name (${concl:-unknown}) "
      # **押す人が読むための行**。URL が無ければそう言う（黙って行を落とさない）
      NONREQUIRED_RED_LOGS+="         $name (${concl:-unknown}): ${url:-（ログの URL が取れませんでした）}"$'\n'
    fi
  done < <(awk -F'\t' '$1=="fail"' <<<"$1")
  REQUIRED_RED=${REQUIRED_RED% }; NONREQUIRED_RED=${NONREQUIRED_RED% }
  NONREQUIRED_RED_DETAIL=${NONREQUIRED_RED_DETAIL% }
  NONREQUIRED_RED_LOGS=${NONREQUIRED_RED_LOGS%$'\n'}
}

# wait_for_green — チェックが全部 pass/skipping になるまで待つ。POLL_MAX を通算で使い切る
# （マージ拒否のたびに待ち直すので、上限をリセットすると無限に粘れてしまう）。
i=0
wait_for_green() {
  while true; do
    i=$((i + 1))
    checks=$(fetch_checks || true)
    # fetch_checks は pending/pass/fail の3種類しか返さない（cancelled 等の失敗系は fail に含む）
    failed=$(awk -F'\t' '$1=="fail"{print $2}' <<<"$checks")
    pending=$(awk -F'\t' '$1=="pending"{print $2}' <<<"$checks")
    total=$(grep -c . <<<"$checks" || true)
    required_total=0; unknown_checks=""
    # **毎 poll で捨てる**。前の poll で赤かったものが今は緑かもしれない
    # （`gh run rerun` や、update-branch で走り直した場合）。持ち越すと
    # 「緑なのに赤いまま通した」と嘘のログを残す。
    PROCEEDED_OVER_RED=""
    while IFS=$'\t' read -r bucket n _; do
      [[ -n "$n" ]] || continue
      # **#1180: PR で走る対象でなかった検査は「必須 N 件」に数えない。**
      # **ただし赤いものは数える**——`is_required_check` は `PR_GATED_CHECKS` を引かないので
      # **赤ければ必須として止まる**。**止める対象を母数から落とすと、「必須 N 件は緑」が嘘になる**
      # （#757: 母数と判定は同じものを数える）。**`bucket` は fetch_checks の 1 列目**で、
      # pass / pending / fail の 3 語しか来ない。
      if is_required_check "$n" && ! { is_pr_gated_check "$n" && [[ "$bucket" != "fail" ]]; }; then
        required_total=$((required_total + 1))
      fi
      if ! is_known_check "$n"; then unknown_checks+="$n "; fi
    done <<<"$checks"
    unknown_checks=${unknown_checks% }
    # **知らない名前が出たら必ず言う**（必須として扱ってはいるが、そう決めた人はいない）。
    # **同じ顔ぶれでは 1 回だけ**言う: wait_for_green は最大 60 回まわるので、毎回出すと
    # 「毎回鳴る警告」になって読まれなくなる。顔ぶれが変わったら（新しい job が増えたら）また言う。
    if [[ -n "$unknown_checks" && "$unknown_checks" != "${unknown_announced:-}" ]]; then
      log "note: 知らない検査があります（必須として扱います。REQUIRED_CHECKS / NONREQUIRED_CHECKS / PR_GATED_CHECKS に足してください）: $unknown_checks"
      unknown_announced=$unknown_checks
    fi
    if [[ -n "$failed" ]]; then
      # #858: 赤を「必須」と「必須でない」に分ける。**母数を必ず出す**（#757）——
      # 何件の検査を見て、そのうち何件が必須で、何件が赤いのか。
      classify_failures "$checks"
      local red_total; red_total=$(grep -c . <<<"$failed" || true)
      log "検査 $total 件 / 必須 $required_total 件 / 赤 $red_total 件（必須の赤: ${REQUIRED_RED:-なし} / 必須でない赤: ${NONREQUIRED_RED_DETAIL:-なし}）"
      # **必須が 1 件でも赤ければ絶対にマージしない**（--allow-nonrequired-red があっても）。
      if [[ -n "$REQUIRED_RED" ]]; then
        die "checks failed on PR #$PR: $REQUIRED_RED${NONREQUIRED_RED:+ (必須でない赤: $NONREQUIRED_RED)}
       必須の検査が赤いので、マージしません。--allow-nonrequired-red では通せません。"
      fi
      # ここから先は「必須でないものだけが赤」。**黙って押さない**: 何がどう赤いかを必ず言い、
      # **その理由が書いてある場所（job のログ）を指す**。
      # `--net-deletions` が鳴ったとき、「どのファイルの何行が減っているか」は
      # **その job のログの中にしかない**——PR の画面にも `gh pr checks` にも出てこない。
      # 指さなければ「押す人は何も読めないまま押す」ことになる（#858 で PO が指摘）。
      if [[ "$ALLOW_NONREQUIRED_RED" != 1 ]]; then
        die "checks failed on PR #$PR: $NONREQUIRED_RED_DETAIL
       これは必須の検査ではありません（必須 $required_total 件は全部緑）。GitHub はマージを許します。
       **なぜ赤いのかを読んでから**判断してください。赤い検査のログ:
$NONREQUIRED_RED_LOGS
       手元で読むなら:
         gh pr checks $PR
         gh run view --log-failed --job <上の URL 末尾の数字>
       読んだうえで通すなら:
         scripts/po/merge-when-green.sh --allow-nonrequired-red $PR"
      fi
      # 押す直前に、押すと言う。**ログの URL も一緒に出す**——あとから
      # 「何を見て押したのか」を追えるようにするため（ここが記録として残る唯一の場所）。
      log "必須でない検査が赤いまま進みます（--allow-nonrequired-red）: $NONREQUIRED_RED_DETAIL"
      log "赤い検査のログ:
$NONREQUIRED_RED_LOGS"
      # **「全部緑」と言わせない**（下の break の直前の行）。赤いまま進んだのだから、
      # `all N checks green` は嘘である。**ログは後から「何が起きたか」を読む唯一の記録**なので、
      # そこに嘘が混ざると、次に事故を調べる人が誤った前提から出発する。
      PROCEEDED_OVER_RED=$NONREQUIRED_RED_DETAIL
    fi
    # `check` は 5 job が終わってから作られる。その隙間の「全部緑」は、まだ `check` を見ていない。
    if [[ -z "$pending" ]] && grep -q $'\tshell-tests\t' <<<"$checks" && ! grep -q $'\tcheck\t' <<<"$checks"; then
      pending=check
    fi
    if [[ -z "$pending" && "$total" -gt 0 ]]; then
      if update_if_behind; then
        log "[$i/$POLL_MAX] checks were green on an old base; waiting for them to re-run"
      else
        # **必須の母数の下限**（#1093）。**母数 0 件は #757 で塞いである**（上の `-gt 0`）が、
        # **必須の母数 0 件は塞がれていなかった**（実測: `grep -cE 'required_total (-lt|<|-ne|!=)'`
        # が main で **0 件**）。**必須が 1 件も見えていないなら、それは「全部緑」ではなく
        # 「数えていない」である。** `--paginate` の欠落（30/53）と噛み合うと
        # **「必須 0 件・赤 0 件」を「all N checks green」と書いてマージしうる**形だった。
        # **REQUIRED_CHECKS は 5 件あり、どれも PR に必ず走る**ので、0 件は異常である。
        # **`--allow-nonrequired-red` でも通さない**（このフラグは「必須は緑」を前提にした逃げ道で、
        # 必須が数えられていない状態はその前提そのものが崩れている）。
        if [[ "$required_total" -eq 0 ]]; then
          die "必須の検査が 1 件も見つかりません（検査 $total 件 / 必須 0 件・PR #$PR / $HEAD_OID）
       これは「全部緑」ではなく「数えていない」です。必須として数える名前: ${REQUIRED_CHECKS[*]}
       手元で数えるなら:
         gh api \"repos/$REPO/commits/$HEAD_OID/check-runs\" --paginate | jq -rs '[.[].check_runs[].name] | unique'"
        fi
        if [[ -n "${PROCEEDED_OVER_RED:-}" ]]; then
          log "必須 $required_total 件は緑。$PROCEEDED_OVER_RED を赤いまま通してマージします"
        else
          log "all $total checks green"
        fi
        break
      fi
    else
      if [[ "$total" -eq 0 ]]; then log "[$i/$POLL_MAX] no checks reported yet"; else log "[$i/$POLL_MAX] pending: $(tr '\n' ' ' <<<"$pending")"; fi
      update_if_behind || true
      if [[ "$HEAD" == "$DATA_BRANCH" ]]; then approve_pending_runs; fi
    fi
    if [[ "$i" -ge "$POLL_MAX" ]]; then
      die "timed out after $POLL_MAX polls waiting for checks on PR #$PR"
    fi
    sleep "$POLL_INTERVAL"
  done
}
wait_for_green

# --- 4. merge ---------------------------------------------------------------------------------
# 保護は `strict: true`（main に追いついていることが必須）なので、**チェックが緑になってから
# マージするまでの間に別の PR が main に入るとその瞬間だけ古くなり**、GitHub は
# "the base branch policy prohibits the merge" で拒む（mergeStateStatus は CLEAN のまま）。
# 実際に踏んだ（#384）。1 回で諦めず、取り込み直して数回試す。
# 取り込み直した後は **チェックが再実行される** ので、待たずに再試行すると BLOCKED で拒まれる。
# 実際に踏んだ（#392、PR #390）: update-branch の直後に固定 sleep で3回試して全部失敗し、
# `mergeStateStatus` は UNSTABLE、`docker-web` が pending のままだった。
# POLL_INTERVAL×3 ≒ 1分しか待たないのに、docker-web は 1〜3 分かかる。
# **時間で決め打ちせず、状態が緑に戻るまで待つ**（上限は通算の POLL_MAX）。
# `gh pr merge` の**非ゼロを「マージされなかった」と読んではいけない**（#434）。
# 実地で1日に5回踏んだ（PR #428/#429/#430/#432/#437）: `mergeStateStatus` が UNKNOWN
# （GitHub がマージ可能性を計算中）の間に叩くと、**実際にはマージされるのに非ゼロで返る**。
# 10 秒×6 回待っても UNKNOWN のままだったので「待てば解決」ではない。**結果を読む**。
# もう1つの経路: マージ自体は成功したが `--delete-branch` の**ローカル**ブランチ削除が
# 「used by worktree at ...」で失敗した場合も非ゼロになる。これも成功である。
#
# assert_merged_by_us — マージ後の PR を読み、**我々の成功として報告してよいか**を返す。
#   0: 我々が検査した HEAD がマージされた（成功として終わってよい）
#   1: まだ OPEN（本当に拒まれた。従来どおり再試行 → die）
#   die: MERGED だが別の commit / CLOSED（どちらも再試行してはいけない）
#
# **なぜ state=MERGED だけでは足りないか**（「成功として扱う」が緩すぎないかの線引き）:
# MERGED は「誰かがマージした」しか意味しない。他人が新しいコミットを push してから
# マージしていた場合も MERGED になり、そのとき main に入ったのは**我々が緑を確認していない
# commit** である。#392/#414 で守ってきた「検査を通った HEAD だけがマージされる」という
# 不変条件を、ここで黙って崩すことになる。
# そこで **マージ後も読める headRefOid が、直前に assert_head_unchanged で確かめた
# $HEAD_OID と一致すること**まで確かめる。一致すれば、たとえ手を下したのが他人でも
# **main に入った中身は我々が検査したものと同一**なので、成功と報告してよい
# （squash マージなので main 側の SHA は変わるが、入る差分は head の内容そのもの）。
# 一致しなければ「マージはされたが我々の成功ではない」と伝えて止める——PO に
# 「何がマージされたのか」を必ず見に行かせるためで、黙って 0 で終わるより安全。
#
# **state を読めなかった場合**（#446）: `gh pr view` が API エラー等で失敗すると、`read` は
# 何も読めずに `state` が空のまま返る（この関数は `if` の中で呼ばれるので `set -e` は効かない）。
# 空を catch-all に落とすと「PR #12 はマージ中に  になりました」と**空白**が出て、
# PO に何が起きたのか伝わらなかった。止まること自体は安全（成功と誤報しない）なので、
# **動作は変えず、言葉だけを直す**。allowlist 構造（OPEN / MERGED / 空 / それ以外は die）は
# そのまま: 空を足しても、**未知の state は catch-all で die** に倒れる。
#
# **空 oid を一致とみなさない**（#446）: `[[ "$oid" == "$HEAD_OID" ]]` は両方空だと真になる。
# レビューでは実際に到達する経路を見つけられなかった（起動時に空 oid が返るなら
# assert_head_unchanged 等が先に壊れるはず）が、偽の一致は「**検査を通っていない HEAD を
# 成功と報告する**」という、このスクリプトで一番出してはいけない結果になる。
# `-n` の1つで塞げるので塞ぐ——「到達しないから直さない」ではなく「安いから塞ぐ」。
assert_merged_by_us() {
  local state oid merge_err=${1:-}
  IFS=$'\t' read -r state oid < <(
    gh pr view "$PR" --json state,headRefOid -q '[.state, .headRefOid] | @tsv'
  )
  case "$state" in
    OPEN) return 1 ;;   # 本当に拒まれた
    MERGED)
      # 空 oid 同士を一致とみなさない（$HEAD_OID も空なら "" == "" が真になってしまう）
      if [[ -n "$oid" && "$oid" == "$HEAD_OID" ]]; then
        log "gh pr merge は非ゼロで返りましたが PR #$PR は MERGED です（検査した HEAD ${HEAD_OID:0:7} のまま）。成功として扱います"
        # ローカルブランチの残存は、**削除が失敗したときだけ**言う（#446）。
        # UNKNOWN 由来の非ゼロでは削除は成功しているので、毎回出すと余計な確認をさせる。
        if [[ "$merge_err" == *"delete local branch"* ]]; then
          log "（ローカルブランチ $HEAD の削除に失敗しています: worktree が使っている可能性があります。手で消してください）"
        fi
        return 0
      fi
      die "PR #$PR は MERGED ですが、マージされたのは別の commit です（検査した ${HEAD_OID:0:7} → ${oid:0:7}）。
       我々が緑を確認していない変更が main に入っている可能性があります。$URL を確認してください。" ;;
    "")
      die "PR #$PR の state を読めませんでした（gh pr view が失敗: API エラー？）。
       マージされたかどうかを確認できないので、ここで止めます。$URL を確認してください。" ;;
    *)
      die "PR #$PR はマージ中に $state になりました（マージされていません）。$URL を確認してください。" ;;
  esac
}

log "squash-merging PR #$PR and deleting $HEAD"
for attempt in 1 2 3; do
  assert_head_unchanged     # 待っている間に push されたコミットを取り残さない（#392）
  assert_no_stacked_prs     # 待っている間に上へ積まれた PR を巻き添えにしない（#392）
  # 非ゼロだったときに「なぜ非ゼロなのか」を assert_merged_by_us に渡せるよう、
  # gh の出力を控えておく（ローカルブランチ削除の失敗かどうかの判定に使う。#446）。
  # `set -e` があるので rc は `|| merge_rc=$?` で受ける（代入と同じ行に書くと rc が消える）
  merge_rc=0
  merge_err=$(gh pr merge "$PR" --squash --delete-branch 2>&1) || merge_rc=$?
  # gh が言ったことは**成功・失敗どちらでも**そのまま見せる（stderr へ。stdout は結果の一行だけ）。
  # 控えるのは判定に使うためで、隠すためではない
  if [[ -n "$merge_err" ]]; then printf '%s\n' "$merge_err" >&2; fi
  if [[ "$merge_rc" -eq 0 ]]; then
    echo "merged PR #$PR ($HEAD) $URL"
    exit 0
  fi
  # 非ゼロ。**再試行する前に、本当にマージされていないかを確かめる**（#434）
  if assert_merged_by_us "$merge_err"; then
    echo "merged PR #$PR ($HEAD) $URL"
    exit 0
  fi
  [[ "$attempt" == 3 ]] && die "merge refused 3 times for PR #$PR (see the message above)"
  log "merge refused (attempt $attempt/3); updating the branch and waiting for the checks to re-run"
  if gh pr update-branch "$PR" >/dev/null 2>&1; then repin_head; fi
  # **必ず1回は待つ**（#392 のレビュー指摘）。GitHub がチェックを pending に落とすまでには
  # 数秒〜十数秒あり、その間は「前回の緑」がまだ見える。wait_for_green は緑を見た瞬間に
  # break するので、**待ち直しが 0 回で素通りする**（実測: 3回のマージ試行が 0 秒で終わった）。
  # 直す前の固定 sleep より短くなっていた——#390 の再現条件そのもの。
  i=$((i + 1))
  [[ "$i" -ge "$POLL_MAX" ]] && die "timed out after $POLL_MAX polls waiting for checks on PR #$PR"
  sleep "$POLL_INTERVAL"
  wait_for_green
done
