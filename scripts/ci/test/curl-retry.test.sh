#!/usr/bin/env bash
# Tests that every curl in .github/workflows/*.yml that downloads a tool from an external host
# retries (Issue #1475)。
#
# **何を測るか**: 「外からツールを落とす curl に再試行が付いていること」。
# **同じ型の 2 度目**である。1 度目は #1254（apt のミラー障害で playwright が無言で死んだ）。
# 2 度目が 2026-12-27 の run 52065185354、job `check`、step `actionlint (all workflows)`:
#
#   curl: (22) The requested URL returned error: 503
#   /home/runner/work/_temp/....sh: line 2: /tmp/actionlint: No such file or directory
#   ##[error]Process completed with exit code 127.
#
# raw.githubusercontent.com が 503 を返しただけで、lint 違反は 1 件も無かった。
# **実害は赤そのものではない**——この赤のせいで factory の rewrite run（#1439）が
# 「着手前の acceptance が赤い」で needs-operator に落ち、波が止まった。
# 2 度目なので散文ではなく検査にする（`encode-lessons-in-structure`）。
#
# **どう線を引いたか（これが設計の芯）**:
# ci.yml の curl は**論理行で 12 本**（実測。コメント行と行継続を畳んだ数）。
# **そのうち 10 本は自分のコンテナを叩く受け入れ検査**（X-Robots-Tag、リダイレクト、
# 404 本文、ステータスコードなど）。127.0.0.1 直書きが 7 本、`$BASE` 経由が 3 本で、
# **`$BASE` のような変数も値を見て localhost だと分かるようにしてある**（下の refs_local_var）。
# あれに再試行を足すのは**間違い**である:
#   - 相手は同じ job が起動した自分のコンテナで、一過性の 5xx という概念が無い
#   - 落ちたら**それが測りたかった欠陥**であって、待てば直るものではない
#   - `! curl ... || (echo ...)` のように**落ちることを期待している**行すらある
# だから対象は **(1) 外部ホスト ＋ (2) ダウンロード** の両方を満たす curl だけに絞る。
#   外部ホスト = URL のホストが localhost / 127.0.0.1 / ::1 のどれでもない
#   ダウンロード = `-o <file>` か `-O` か、`| bash` / `| sh` のように**取ってきた物を走らせる**形
# ヘッダだけ見る `-I` や、本文を変数に取る受け入れ検査は、たとえ外部ホストでも対象外とする
# （今日そういう行は無いが、線はここに引いてある）。
#
# **再試行とは何か**: `--retry <n>` が在ること。curl 自身が 5xx と 408/429 を再試行する
# （**実測**: 503 を返すサーバに `--retry 5` で 6 回当たった。`--retry-all-errors` は要らない）。
# シェルの for ループを自作した形は**通さない**——curl が持っている物を書き直す理由が無いし、
# 走査器が読めない形が増える。
#
# **`--retry-all-errors` を要求しない理由**: 404/403 まで再試行すると、版を打ち間違えた赤が
# 「30 秒待ってから赤」になる。あれは直すべき赤であって、待つべき赤ではない。
#
#   bash scripts/ci/test/curl-retry.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
PASS=0; FAIL=0; FAILED=()
# #1244: 掃除の終了コードがテスト結果を上書きしないように、trap では結果を変えない。
# #1251 が逐語で照合する形に揃える（scripts/ci/test/trap-cleanup.test.sh の SHAPE_HEAD/SHAPE_TAIL）。
TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT

fail() { echo "    x $1"; CURRENT_FAILED=1; }
assert_eq()           { [[ "$2" == "$1" ]] || fail "$3: expected [$1] got [$2]"; }
assert_contains()     { [[ "$1" == *"$2"* ]] || fail "$3: expected to contain [$2] in:
$1"; }
assert_not_contains() { [[ "$1" != *"$2"* ]] || fail "$3: expected NOT to contain [$2] in:
$1"; }
test_case() {
  local name=$1; shift; CURRENT_FAILED=0
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"
  else FAIL=$((FAIL+1)); FAILED+=("$name"); echo "FAIL $name"; fi
}

# ---- 走査器 ----------------------------------------------------------------------------------
# workflow_files → 走査する yml（母数。痩せたら下で落とす）
workflow_files() {
  ( cd "$ROOT" && printf '%s\n' .github/workflows/*.yml )
}

# scan <file> → curl を含む論理行を `<行番号><TAB><分類><TAB><本文>` で出す。
#   分類: external-download / local / other
#
# **heredoc の中は飛ばす**（既存の作法。`deploy/test/pipefail-sigpipe.test.sh` と同じ型）。
# 今日の workflow に heredoc は 1 件も無いが、`run: |` の中に `cat <<EOF` で curl の
# 例を書いた瞬間に、文字列が構文として読まれる。**線は先に引いておく。**
#
# **行継続（`\` 終わり）を繋いでから見る。** この PR 自身が curl を 3 行に割ったので、
# 繋がないと `--retry` が「次の行」に在って見つからない（**実測: 繋ぐ前の版は
# external-download を 0 件と数え、下の母数の床で落ちた**）。
#
# **コメント行は飛ばす。** ci.yml:370 は散文で `curl` と書いている（`X-Robots-Tag is keyed
# on the Host header, so it is checked with curl ...`）。拾うと永久に直せない違反になる。
scan() {
  # **シングルクォートは `-v SQ` で渡す。** awk のソースに生のシングルクォートを書くと、
  # それを `'\''` で綴るしかなく、shellcheck 0.11.0 が SC1078/SC1079/SC1083 を出す
  # （**実測。CI が使う版そのもので落ちた**）。正規表現を動的な文字列として組めば、
  # ソースにシングルクォートが 1 つも現れない。
  awk -v SQ="'" '
    # **ホストを先に見る。** ダウンロードかどうかを先に見ると、`-I` でヘッダだけ読む
    # localhost の行が `other` に落ちて **localhost の母数が 0 になる**（実測。最初の版が
    # そうで、「線の引き方が壊れている」の床が落とした）。`local` は**この走査器が
    # 127.0.0.1 を見分けられていること**の証拠なので、分類として残す必要がある。
    # is_local_url(u) → localhost を指していれば 1。
    function is_local_url(u) {
      return (u ~ /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:\/]|$)/)
    }
    # refs_local_var(line) → 行が参照している変数のどれかが、同じ run: の中で
    # localhost のリテラルを代入されていれば 1。
    #
    # **なぜ変数を解決するか**（レビューの実測で出た偽陽性）:
    # `BASE=http://127.0.0.1:8081` のあとの `curl -sS "$BASE/..." -o /tmp/body.html` は
    # **localhost しか叩いていないのに external-download と判定されていた**。
    # ホストがリテラルで行に無いので localhost の除外が働かず、`-o <file>` だけが当たる。
    # **`$BASE` という名前を特別扱いしない**——`$URL` に改名した瞬間に同じ穴が開く。
    # だから名前ではなく**代入された値**で見る。
    function refs_local_var(line,   v) {
      for (v in LOCALVAR) {
        if (line ~ ("\\$\\{?" v "([^A-Za-z0-9_]|$)")) return 1
      }
      return 0
    }
    function classify(line,   url) {
      if (match(line, "https?://[^ \t\"" SQ "|]+")) {
        url = substr(line, RSTART, RLENGTH)
        if (is_local_url(url)) return "local"
      } else if (refs_local_var(line)) {
        return "local"
      } else if (line !~ /\$\{?[A-Za-z_]/) {
        return "other"   # URL も変数も無い行（関数定義の骨だけ等）
      }
      # ここから先は外部ホスト（か、URL を変数で受ける形）。
      # **ダウンロードだけを対象にする。** 走らせる形（`| bash` / `| sh`）か、
      # ファイルに落とす形（`-o <file>` / `-O`）。
      # **-o /dev/null は捨てている**ので、ダウンロードではない。ci.yml の status 関数が
      # -o /dev/null -w でステータスコードだけを取る形で、あれは本番の受け入れ検査である
      # （実測: 最初の版はこれをダウンロードと読んで違反に挙げた）。
      if (line ~ /(^|[ \t])-o[ \t]+\/dev\/null([ \t]|$)/) return "other"
      if (line ~ /(^|[ \t])-o[ \t]+[^ \t]/ || line ~ /(^|[ \t])-O([ \t]|$)/ \
          || line ~ /\|[ \t]*(bash|sh)([ \t]|$)/) {
        # `"$url"` のように変数で渡す形も外部と見なす。ci.yml:171（shellcheck の tarball）が
        # これで、**値が実行時にしか決まらないので、ここは厳しい側に倒すしかない**。
        # localhost を指す変数は上の refs_local_var が先に `local` として返している。
        return "external-download"
      }
      return "other"
    }
    BEGIN { hd = ""; acc = ""; accline = 0 }
    # heredoc の中は丸ごと飛ばす
    hd != "" { if ($0 ~ ("^[ \t]*" hd "[ \t]*$")) hd = ""; next }
    {
      raw = $0
      # コメント行（YAML の # も、run: の中のシェルの # も、行頭から見れば同じ）
      if (raw ~ /^[ \t]*#/) next
      if (match(raw, "<<-?[ \t]*" SQ "?[A-Za-z_][A-Za-z0-9_]*" SQ "?")) {
        t = substr(raw, RSTART, RLENGTH)
        sub(/^<<-?[ \t]*/, "", t); gsub(SQ, "", t)
        hd = t
      }
      # `VAR=http://127.0.0.1:8081` のような代入を覚える（上の refs_local_var が読む）。
      # `run: |` ごとに消さずに貯める——**取り違えるなら「違反にしない」側に倒す**。
      # 逆向き（外部の URL を変数に入れて配る形）は下の external-download が拾うので、
      # ここで漏らしても #1475 の本体は守られる。
      if (match(raw, /^[ \t]*[A-Za-z_][A-Za-z0-9_]*=['"'"'"]?https?:\/\/[^ \t"'"'"']+/)) {
        avar = raw; sub(/^[ \t]*/, "", avar); sub(/=.*$/, "", avar)
        aval = raw; sub(/^[^=]*=/, "", aval); gsub(/^['"'"'"]|['"'"'"].*$/, "", aval)
        if (is_local_url(aval)) LOCALVAR[avar] = 1
      }
      # 行継続を繋ぐ（この PR の curl は 3 行に割れている）
      if (acc == "") accline = NR
      sub(/^[ \t]+/, "", raw)
      if (raw ~ /\\[ \t]*$/) { sub(/\\[ \t]*$/, " ", raw); acc = acc raw; next }
      acc = acc raw
      if (acc ~ /(^|[ \t;|&(])curl([ \t]|$)/) printf "%d\t%s\t%s\n", accline, classify(acc), acc
      acc = ""
    }
    END { if (acc != "" && acc ~ /(^|[ \t;|&(])curl([ \t]|$)/) printf "%d\t%s\t%s\n", accline, classify(acc), acc }
  ' "$1"
}

# has_retry <本文> → `--retry <n>` が在れば 0。
# **`--retry-connrefused` や `--retry-delay` だけでは通さない**（再試行の回数を決めるのは
# `--retry` であって、付帯フラグは単独では 1 回も再試行しない）。
has_retry() { [[ $1 =~ (^|[[:space:]])--retry[[:space:]]+[0-9]+([[:space:]]|$) ]]; }

# ---- 1. 判定そのものを両側から試す ------------------------------------------------------------
# **「全部が通る木」では、常に真の判定と正しい判定が同じ緑に見える**（trap-cleanup.test.sh の
# 変異 E で露出した穴と同じ）。だから合成の行を必ず食わせて、落とせることも毎回測る。
t_the_classifier_is_judged_on_both_sides() {
  local f="$TMP/probe.yml"
  cat > "$f" <<'PROBE'
      - name: probe
        run: |
          curl -sSfL https://example.invalid/tool.tar.xz -o tool.tar.xz
          curl -sSfL --retry 5 https://example.invalid/tool.tar.xz -o tool.tar.xz
          curl -sSfL https://example.invalid/i.bash | bash -s 1.0 /tmp
          curl -sSI -H 'Host: x.example' http://127.0.0.1:8083/ | grep -i x-robots-tag
          ! curl -sSI http://127.0.0.1:8081/ | grep -qi '^x-robots-tag' || (echo bad && exit 1)
          body=$(curl -sS "$BASE/this-does-not-exist/")
          status() { curl -sS -o /dev/null -w '%{http_code}' "$BASE$1"; }
          curl -sSfL --retry 5 --retry-connrefused \
            https://example.invalid/split.bash \
            -o /tmp/split.bash
          # curl is mentioned in prose here and must never be a finding
PROBE
  local out; out=$(scan "$f")

  # 外部からのダウンロードだけが external-download になる
  assert_contains "$out" "external-download" "外部からのダウンロードを拾えている（判定が常に偽になっていない）"
  local ext; ext=$(grep -c 'external-download' <<< "$out" || true)
  assert_eq 4 "$ext" "外部ダウンロードは 4 本（-o 2 本 + | bash 1 本 + 行継続 1 本）"

  # localhost を叩く受け入れ検査は違反にしない（**これを外すと ci.yml の 12 本が全部赤になる**）
  local loc; loc=$(grep -c "$(printf '\tlocal\t')" <<< "$out" || true)
  assert_eq 2 "$loc" "127.0.0.1 を直書きした 2 本は local（-I でヘッダを見るだけの行を外部扱いしない）"
  assert_not_contains "$(grep "$(printf '\tlocal\t')" <<< "$out")" "--retry" "local の行に再試行は要らない"

  # `status()` と `body=$(curl ...)` は -o も -O も | bash も無いので other
  assert_contains "$out" "$(printf '\tother\t')" "本文を変数に取る受け入れ検査は other（ダウンロードではない）"

  # 散文の中の curl を拾っていないこと
  assert_not_contains "$out" "mentioned in prose" "コメント行の curl を拾っていない（ci.yml:370 が永久違反になる）"

  # 再試行の判定の両側
  if ! has_retry 'curl --retry 5 https://x/y -o z';            then fail "has_retry: --retry 5 を見落とした（常に偽）"; fi
  if   has_retry 'curl https://x/y -o z';                       then fail "has_retry: 素の curl を通した（常に真）"; fi
  if   has_retry 'curl --retry-connrefused https://x/y -o z';   then fail "has_retry: --retry-connrefused だけの形を通した（1 回も再試行しない）"; fi
  if   has_retry 'curl --retry-delay 2 https://x/y -o z';       then fail "has_retry: --retry-delay だけの形を通した（1 回も再試行しない）"; fi
}

# **変数に入った localhost を解決できること**（レビューで出た偽陽性。実測で再現した）。
# `BASE=http://127.0.0.1:8081` のあとの `curl "$BASE/..." -o <file>` は localhost しか
# 叩いていないのに external-download と判定され、**正しい受け入れ検査が CI を赤にしていた**。
# **両側から試す**: 外部の URL を変数に入れた形は、今までどおり違反として拾えること。
# これを測らないと、偽陽性を消すついでに #1475 の本体を見逃す形になる。
t_localhost_held_in_a_variable_is_not_a_download() {
  local f="$TMP/var.yml"
  cat > "$f" <<'PROBE'
      - name: localhost acceptance check that saves the body to a file
        run: |
          BASE=http://127.0.0.1:8081
          curl -sS "$BASE/this-does-not-exist/" -o /tmp/404-body.html
      - name: a real external download whose URL is held in a variable
        run: |
          url=$(bash scripts/ci/shellcheck.sh --download-url)
          curl -sSfL "$url" -o shellcheck.tar.xz
PROBE
  local out; out=$(scan "$f")
  local body
  body=$(grep '404-body.html' <<< "$out")
  assert_contains "$body" "$(printf '\tlocal\t')" "変数に入った 127.0.0.1 を localhost と読む（正しい受け入れ検査を違反にしない）"
  # 片側だけでは駄目: 外部の URL を変数で受ける形は拾い続けること。
  local ext; ext=$(grep 'shellcheck.tar.xz' <<< "$out")
  assert_contains "$ext" "$(printf '\texternal-download\t')" "外部の URL を変数で受ける形は今までどおり対象（ci.yml:171 がこの形）"
  if has_retry "$ext"; then fail "この probe の curl には --retry が無いので、再試行ありと読んではいけない"; fi
}

# **heredoc を飛ばしていること**を、飛ばさなければ違反になる入力で測る。
t_heredoc_bodies_are_skipped() {
  local f="$TMP/hd.yml"
  cat > "$f" <<'PROBE'
      - name: writes a doc
        run: |
          cat > /tmp/readme <<DOC
          curl -sSfL https://example.invalid/tool -o tool
          DOC
          echo done
PROBE
  local out; out=$(scan "$f")
  assert_eq "" "$out" "heredoc の中の curl は構文ではない（拾うと直しようのない違反になる）"
}

# **行継続を繋いでいること**。繋がないと、この PR 自身の curl が「再試行なし」に見える。
t_line_continuations_are_joined() {
  local f="$TMP/cont.yml"
  cat > "$f" <<'PROBE'
      - name: split
        run: |
          curl -sSfL --retry 5 --retry-delay 2 \
            https://example.invalid/tool.bash \
            -o /tmp/tool.bash
PROBE
  local out; out=$(scan "$f")
  assert_contains "$out" "external-download" "割れた curl を 1 本として読めている"
  local line; line=$(cut -f3 <<< "$out")
  if ! has_retry "$line"; then fail "行継続を繋いでいないので --retry が見つからない（この PR 自身の形）"; fi
}

# ---- 2. 本番の関係式: 全 workflow で違反 0 件 --------------------------------------------------
t_every_external_download_retries() {
  local total=0 curls=0 ext=0 loc=0 bad=0 badlist="" f
  while IFS= read -r f; do
    [[ -n $f ]] || continue
    total=$((total+1))
    local line
    while IFS= read -r line; do
      [[ -n $line ]] || continue
      curls=$((curls+1))
      local kind body
      kind=$(cut -f2 <<< "$line"); body=$(cut -f3 <<< "$line")
      case $kind in
        local) loc=$((loc+1)); continue ;;
        other) continue ;;
      esac
      ext=$((ext+1))
      has_retry "$body" && continue
      bad=$((bad+1)); badlist+="    $f:$(cut -f1 <<< "$line"): $body"$'\n'
    done < <(scan "$ROOT/$f")
  done < <(workflow_files)
  # 母数（#757）: **「0 件違反」と「1 本も読めていない」を同じ緑にしない。**
  echo "    scanned $total workflow(s), $curls curl line(s): $ext external download(s), $loc localhost, $bad without --retry"
  # 以下の下限は **2026-12-27 にこの木で数えた値**（推測ではない）:
  #   workflow 16 本 / curl の論理行 12 本 / 外部ダウンロード 2 本 / localhost 10 本。
  #   （localhost の 10 本 = 127.0.0.1 直書き 7 本 ＋ `$BASE` 経由 3 本。`$BASE` を
  #    解決する前は 7 本で、残り 3 本は `other` に落ちていた。レビューの指摘で直した。）
  # **最初に書いた版は 14 と 9 を書いて落ちた**——`grep -c curl` がコメント行（ci.yml:370）と
  # 行継続で割れた行を重複して数えていた。**床は測った値から取る**（#720 の作法）。
  [[ $total -ge 16 ]] || fail "glob が痩せている: $total 本しか数えられなかった（実測 16 本）"
  # **curl を 1 本も読めていない緑**を拒む。
  [[ $curls -ge 12 ]] || fail "curl の行が $curls 本しか読めていない（実測 12 本）。走査器が痩せている"
  # **external-download を 1 本も読めていない緑**を拒む。実測 2 本（shellcheck の tarball と actionlint）。
  # **ここが本体**: 0 になったら、この検査は何も守っていない。
  [[ $ext -ge 2 ]] || fail "外部からのダウンロードが $ext 本しか読めていない（実測 2 本）。分類が広すぎるか走査器が痩せている"
  # **localhost を 1 本も読めていない緑**を拒む。ここが 0 になるのは、分類が
  # 「全部 external」に化けたときで、そのとき ci.yml の受け入れ検査が全部違反になる。
  [[ $loc -ge 10 ]] || fail "localhost を叩く curl が $loc 本しか読めていない（実測 10 本）。線の引き方が壊れている"
  [[ $bad == 0 ]] || fail "外部ホストからツールを落とすのに再試行が無い curl が $bad 件（一過性の 5xx で job ごと赤くなる。#1475）:
$badlist"
}

# ---- 3. #1475 の芯: `curl | bash` を残していないこと -------------------------------------------
# **パイプのままでは再試行が効かない**（実測、2026-12-27、この worktree で）:
#   - 本文の途中で切れた応答（Content-Length より短い body）で curl は**再試行しなかった**
#     （hits=1。stdout が seek できないので巻き戻せない）
#   - 切れる前に流れたバイトは **`bash` が既に実行し終えている**（`PREFIX-CHUNK` が出た）
# さらに GitHub 既定の `bash -e {0}` には **pipefail が無い**ので、curl の 22 はパイプの
# 終了コード（末尾の `bash -s` の 0）に消える。**それが run 52065185354 の exit 127 である。**
# だから「外から取ってきた物を直接 bash に食わせる形」そのものを違反にする。
t_no_download_is_piped_into_a_shell() {
  local bad=0 badlist="" f line
  while IFS= read -r f; do
    [[ -n $f ]] || continue
    while IFS= read -r line; do
      [[ -n $line ]] || continue
      [[ $(cut -f2 <<< "$line") == external-download ]] || continue
      local body; body=$(cut -f3 <<< "$line")
      [[ $body =~ \|[[:space:]]*(bash|sh)([[:space:]]|$) ]] || continue
      bad=$((bad+1)); badlist+="    $f:$(cut -f1 <<< "$line"): $body"$'\n'
    done < <(scan "$ROOT/$f")
  done < <(workflow_files)
  echo "    piped-to-shell downloads: $bad"
  [[ $bad == 0 ]] || fail "外から取ってきた物を直接シェルに食わせている箇所が $bad 件。\
再試行が効かず（stdout を巻き戻せない）、しかも途中まで実行されてから落ちる（#1475 の実測）:
$badlist"
}

# **この検査が空振りでないこと**: 旧形を食わせたら落ちること。
t_the_pipe_check_rejects_the_old_shape() {
  local f="$TMP/pipe.yml"
  cat > "$f" <<'PROBE'
      - name: actionlint
        run: |
          curl -sSfL https://raw.githubusercontent.com/x/y/scripts/download.bash | bash -s 1.7.7 /tmp >/dev/null
PROBE
  local out; out=$(scan "$f")
  assert_contains "$out" "external-download" "旧形を external-download と読める"
  local body; body=$(cut -f3 <<< "$out")
  if ! [[ $body =~ \|[[:space:]]*(bash|sh)([[:space:]]|$) ]]; then
    fail "パイプの判定が旧形を見落とした（判定が常に偽。run 52065185354 の形そのもの）"
  fi
}

# ---- 4. 直した 2 箇所が、網のせいだと言えること ------------------------------------------------
# **#1254 の学び**: 実害は赤ではなく、**無言で原因が残らないこと**だった。
# 再試行し切って諦めたときに「網/配信側の問題で、コードの赤ではない」と言えなければ、
# 次に 503 が来たときの読み手はまた lint 違反を探しに行く。
t_the_fixed_steps_say_it_was_the_network() {
  local ci="$ROOT/.github/workflows/ci.yml"
  local n; n=$(grep -c '網/配信側の問題で、コードの赤ではない' "$ci" || true)
  [[ $n -ge 3 ]] || fail "諦めたときに網のせいだと言う語が $n 件しかない（実測 3 件: tarball / 取得スクリプト / actionlint 本体）"
  # **コードの赤と呼び分けていること**（#1254 の受け入れ条件 4 と同じ片側）。
  assert_contains "$(cat "$ci")" "コードの赤ではない" "「コードの赤ではない」と呼び分ける"
}

test_case "分類と再試行の判定を両側から試す（localhost を違反にしない／素の curl を通さない）" t_the_classifier_is_judged_on_both_sides
test_case "変数に入った localhost は違反にしない（外部の URL を変数で受ける形は拾う）" t_localhost_held_in_a_variable_is_not_a_download
test_case "heredoc の中の curl は拾わない" t_heredoc_bodies_are_skipped
test_case "行継続を繋いでから読む（この PR 自身の curl が割れている）" t_line_continuations_are_joined
test_case "#1475 外部からツールを落とす curl には必ず --retry が付いている（本数は glob から数え直す）" t_every_external_download_retries
test_case "#1475 外から取ってきた物を直接シェルに食わせていない" t_no_download_is_piped_into_a_shell
test_case "パイプの判定が旧形（run 52065185354 の形）を落とす" t_the_pipe_check_rejects_the_old_shape
test_case "#1475 諦めたときに「網のせいで、コードの赤ではない」と言える" t_the_fixed_steps_say_it_was_the_network

echo "passed $PASS, failed $FAIL"
if [[ $FAIL -gt 0 ]]; then printf '  - %s\n' "${FAILED[@]}"; exit 1; fi
