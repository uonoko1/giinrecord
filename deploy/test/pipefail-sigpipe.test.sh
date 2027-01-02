#!/usr/bin/env bash
# Issue #527: `set -o pipefail` と「早期終了する読み手」を組み合わせたパイプは、確率的に偽になる。
#
# 何が起きるか（#527 で実測）:
#   printf '%s' "$OUT" | grep -q '危険'
# `grep -q` は一致した瞬間に exit 0 で終わる。一致が**先頭のほう**にあると、
# `printf` はまだ残りを書いている最中で、パイプの読み手が消えて **SIGPIPE(141)** で死ぬ。
# `pipefail` はパイプラインの終了ステータスを「最後に 0 以外を返したもの」にするので、
# **grep が 0 を返しているのに、パイプライン全体は 141 = 偽**になる。
#
# 一致が最終行にあるときは grep が EOF まで読むので printf が先に書き終わり、決して落ちない。
# だから #527 は「同じ $OUT で `grep -q '危険'`(1行目) は外れるのに
# `grep -q 'deluser'`(最終行) は通る」という奇妙な形で現れた。
#
# 実測（deploy/test/ops-user-setup.test.sh の該当行、各 2000 回。#527 の PR 本文に測り方あり）:
#   pipefail on  … 危険=90/2000  env_reset=94/2000  !setenv=92/2000 が偽になる
#   pipefail off … 0/2000
#   後続データを 200KB にすると 200/200（100% 再現）
#
# **なぜ検査するか**: これはセキュリティ検査（#333/#336）を確率的に赤くする。
# 「落ちるはずのものが落ちなかった」と区別が付かない赤は、赤の意味を薄める。
# しかも**「一致を期待する」側だけが壊れる**ので、
# 「一致しないことを期待する」検査（NOPASSWD:ALL が無いこと等）は静かに通り続ける。
#
# なお shellcheck はこの形を報告しない（#527 で実測、rc=0）。だからここで検査する。
#   bash deploy/test/pipefail-sigpipe.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  ok   - $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL - $1"; }

TMP=$(mktemp -d); cleanup() { local __rc=$?; rm -rf "$TMP" || echo "warn: cleanup left $TMP behind (not a test failure)" >&2; exit "$__rc"; }; trap cleanup EXIT

# 検査対象は scripts/ci/shellcheck.sh に列挙させる（対象の決め方を自分で発明しない）。
# 「全部数えた」と言うために、対象集合は 1 か所からしか来ないようにする。
# `pipefail` と書いてあるファイルだけに絞らない: scripts/po/test/*.test.sh は自分では書かず、
# pipefail の run.sh に source されて走る。
mapfile -t FILES < <(cd "$ROOT" && bash scripts/ci/shellcheck.sh --list)
# ワークフローの `run:` も同じ bash で、pipefail を自分で効かせている段がある。
FILES+=("$ROOT"/.github/workflows/*.yml); FILES=("${FILES[@]#"$ROOT"/}")

# scan <file> → 見つかった行を "行番号<TAB>本文" で標準出力に出す。何を数えるかは pipe-sinks.awk の冒頭。
# 走査が途中で死んだら 0 件ではなく 1 件として出す。
scan() {
  LC_ALL=C awk -f "$HERE/pipe-sinks.awk" "$ROOT/$1" || printf '0\t（走査が失敗した）\n'
}

# collect_offenders <file> → "<file>:<行>\t<本文>" を 0 行以上出す。
# **本番の走査も、検査器自身のテストも、必ずこの関数を通る。**
# 片方だけが通る形にすると、こちらを空にする変異が自己テストに映らない（#527 で実測 24/0）。
collect_offenders() {
  local f=$1 n line
  # **自分が実際に走査したファイルを、検出と同じ関数の中で記録する。**
  # 記録を呼び出し側に置くと、ループの手前で `continue` するだけの変異（#500 の Z2 型）が
  # 記録に映らず、検査だけが静かに縮む（#527 で実測 24/0 で素通り）。
  [ -z "${SCANNED_LOG:-}" ] || echo "$f" >> "$SCANNED_LOG"
  while IFS=$'\t' read -r n line; do
    [ -n "$n" ] || continue
    printf '%s:%s\t%s\n' "$f" "$n" "$line"
  done < <(scan "$f")
}

# ---------------------------------------------------------------------------
# 0. 検査器自身のテスト。落とすべき形／通すべき形を並べて固定する。
#    「違反を書けば落ちる」だけでは、緩めたときに気づけない（#484）。
# ---------------------------------------------------------------------------
echo "== 検査器自身が、落とす形と通す形を正しく分ける =="
SELF="$TMP/self"; mkdir -p "$SELF"
selfcheck() {  # selfcheck <落とすべき=bad|通すべき=good> <名前> <本文>
  local want=$1 name=$2 body=$3 f="$SELF/case.sh" got
  { echo '#!/usr/bin/env bash'; echo 'set -euo pipefail'; printf '%s\n' "$body"; } > "$f"
  # scan は $ROOT からの相対パスを取るので、一時的に ROOT を差し替える
  # **本番の走査と同じ collect_offenders を通す。**
  # 自己テストが scan() を直に呼ぶと、collect_offenders のループを空にする変異
  # （BODY_TO_NOP）が自己テストに映らず、検査だけが静かに死ぬ（#527 で実測 24/0 で素通り）。
  local saved=$ROOT; ROOT=$SELF
  got=$(SCANNED_LOG='' collect_offenders "case.sh" | grep -c . || true)
  ROOT=$saved
  if [ "$want" = bad ] && [ "$got" -ge 1 ]; then ok "検査器: $name を検出する"
  elif [ "$want" = good ] && [ "$got" = 0 ]; then ok "検査器: $name を誤検出しない"
  else bad "検査器: $name は $want のはずだが検出数 $got"; fi
}

# 見本の本文は `|` を変数 P から組み立てる。**この検査ファイル自身が走査対象に入る**ので、
# 見本をそのままリテラルで書くと、検査器が自分の見本を違反として数えてしまう（実際に 1 件出た）。
P='|'

# --- 落とすべき形（早期終了する読み手がパイプの右側）---
selfcheck bad  "printf ${P} grep -q"          "if printf '%s' \"\$X\" $P grep -q PAT; then :; fi"
selfcheck bad  "echo ${P} grep -Eq"           "if echo \"\$X\" $P grep -Eq PAT; then :; fi"
selfcheck bad  "複数行に折り返したパイプ"     "if printf '%s' \"\$X\" \\
  $P grep -q PAT; then :; fi"
selfcheck bad  "cmd ${P} head -1"             "v=\$(curl -sI \"\$U\" $P head -1)"
selfcheck bad  "grep -m1"                     "if cat f $P grep -m1 PAT; then :; fi"
selfcheck bad  "grep -l"                      "if cat f $P grep -l PAT; then :; fi"
selfcheck bad  "3段の最後が grep -q"          "if cat f $P sed s/a/b/ $P grep -q PAT; then :; fi"
selfcheck bad  "LC_ALL= を前置した grep -q"   "if cat f $P LC_ALL=C grep -q PAT; then :; fi"
selfcheck bad  "フルパスの grep -q"           "if cat f $P /usr/bin/grep -q PAT; then :; fi"
selfcheck bad  "grep --quiet（長い形）"       "if cat f $P grep --quiet PAT; then :; fi"

# パイプの途中に居ても、左の書き手は同じように死ぬ
selfcheck bad  "途中の head"                  "v=\$(cat f $P head -1 $P cut -f1)"
selfcheck bad  "後ろに別のパイプが続く grep -q" "cat f $P grep -q PAT && echo a $P wc -l"
selfcheck bad  "オプションが分かれた grep -E -q" "if cat f $P grep -E -q PAT; then :; fi"
selfcheck bad  "パターンの後ろの -q"          "if cat f $P grep -e PAT -q; then :; fi"
selfcheck bad  "command grep -q"              "if cat f $P command grep -q PAT; then :; fi"
selfcheck bad  "sed 1q"                       "v=\$(cat f $P sed 1q)"
selfcheck bad  "awk の exit"                  "v=\$(cat f $P awk '{print; exit}')"
selfcheck bad  "awk の # の後ろの exit"       "cat f $P awk '/^## /{print; exit}'"
selfcheck bad  "{ head; } で受ける"           "cat f $P { head -1; }"
selfcheck bad  "( head ) で受ける"            "cat f $P (head -1)"
selfcheck bad  "timeout 5 head"               "cat f $P timeout 5 head -1"
selfcheck bad  "read"                         "cat f $P read -r x"

# --- 通すべき形（EOF まで読む／パイプでない）---
selfcheck good "here-string の grep -q"       "if grep -q PAT <<<\"\$X\"; then :; fi"
selfcheck good "プロセス置換の grep -q"       "if grep -q PAT < <(cat f); then :; fi"
selfcheck good "ファイル引数の grep -q"       "if grep -q PAT f; then :; fi"
selfcheck good "パイプ末尾が sed"             "v=\$(cat f $P sed s/a/b/)"
selfcheck good "パイプ末尾が awk"             "v=\$(cat f $P awk '{print}')"
selfcheck good "パイプ末尾が wc -l"           "v=\$(cat f $P wc -l)"
selfcheck good "パイプ末尾が grep -c"         "v=\$(cat f $P grep -c . || true)"
selfcheck good "パイプ末尾が sort"            "v=\$(cat f $P sort)"
selfcheck good "${P}${P} はパイプではない"    "grep -q PAT f ${P}${P} echo no"
selfcheck good "コメントの中の ${P} grep -q"  "# cat f $P grep -q PAT"
selfcheck good "文字列の中の ${P} grep -q"    "X=\"cat f $P grep -q PAT\""
selfcheck good "heredoc の中の ${P} grep -q"  "cat <<HD
cat f $P grep -q PAT
HD"

selfcheck good "head -n -1 は最後まで読む"     "v=\$(cat f $P head -n -1)"
selfcheck good "awk の END の中の exit"       "cat f $P awk '{n++} END {exit n}'"
selfcheck good "awk の正規表現の中の exit"    "cat f $P awk '/exit/{n++} {print}'"
selfcheck good "sed に渡すファイル名の q"     "cat f $P sed s/a/b/ - d/q"
selfcheck good "while read は最後まで読む"    "cat f $P while read -r x; do echo; done"
selfcheck good "値としての q（grep -e q）"    "if cat f $P grep -c -e q; then :; fi"
selfcheck good "case の見本の ${P}"           "case \$x in a $P head) :;; esac"
selfcheck good "[[ =~ ]] の中の ${P}"         "if [[ \$x =~ ^(a${P}head)\$ ]]; then :; fi"

# --- ダブルクォートの中の `$( … )`（#1225）---
# **`$( … )` の中身は構文であって文字列リテラルではない。**
# 旧実装は `"[^"]*"` で行ごと畳んでいたので、`echo "… $(cmd | head -1)"` の
# パイプが消え、**検出器が「0 件」と報告していた**（本番の deploy/monitor/report.sh:98 が素通り）。
selfcheck bad  "\"…\$(cmd ${P} head -1)…\" の中"   "echo \"- reason: \$(sed -n s/a/b/p f $P head -1 || true)\""
selfcheck bad  "\"\$(cmd ${P} grep -q)\" の中"      "echo \"x: \$(cat f $P grep -q PAT)\""
selfcheck bad  "入れ子の \$( \$( ${P} head ) )"      "v=\$(echo \"\$(cat f $P head -2)\")"
selfcheck bad  "バックティックの中の ${P} head"       "v=\`cat f $P head -1\`"

# #1282: #1248 が直した deploy/monitor/report.sh の行（直す前の形）
selfcheck bad  "#1248 の report.sh の行"            "echo \"- いまの理由: \$(sed -n 's/^reason: //p' <<<\"\$BODY\" $P head -1 $P$P true)\""
selfcheck bad  "\"it's \$(${P} head)\" の中"        "echo \"it's \$(cat f $P head -1)\""
selfcheck bad  "heredoc の中の \$(${P} head)"       "cat <<HD
\$(cat f $P head -1)
HD"
# 前の行を読み違えて、そこから下が見えなくなる形
selfcheck bad  "<<<word の次の行"                   "cat <<<word
cat f $P head -1"
selfcheck bad  "\$( case … esac) の次の行"          "v=\$(case a in a) echo b;; esac)
cat f $P head -1"
selfcheck bad  "バッククォートの中のコメントの次の行" "echo \"\`# x\`\"
cat f $P head -1"
selfcheck bad  "引用 heredoc に書いた pipefail の台本" "ssh h bash -s <<'HD'
set -euo pipefail
v=\$(cat f $P head -1)
HD"
selfcheck bad  "閉じていない引用符（0 件と言わない）" "echo \"abc"

# --- `$( … )` を見るようにしても誤検出してはいけない形（#1225）---
# **正しく書かれた `head -1 < <(…)` を挙げないこと。**
# deploy/test/monitor-probe.test.sh:325 / :964 に実例が在る。
selfcheck good "\$(head -1 < <(cmd))"               "id=\$(head -1 < <(sed -n s/a/b/p f))"
selfcheck good "\$(head -1 < <(cmd ${P} sed))"      "id=\$(head -1 < <(grep -oE x f $P sed s/a/b/))"
selfcheck good "シングルクォートの中の \$(${P}head)" "X='literal \$(cat f $P head -1)'"
# **行をまたぐシングルクォート**（awk / python のプログラムを '…' で渡す形）。
# `bash --pretty-print` はこれを**行のまま**残すので、1 行ずつ見ると
# 途中の行が「開いたシングルクォートの中」だと分からない。
# **持ち越さないと、注釈に書いた `$(cmd | head)` を構文として読んでしまう**
# （実測: この検査ファイル自身の awk の注釈 2 行が誤検出された）。
selfcheck good "行をまたぐ '…' の中の \$(${P}head)" "awk '
  # echo \"x: \$(sed -n s/a/b/p f $P head -1)\"
  { print }
' f"
selfcheck good "\$(cmd ${P} wc -l) の中"            "echo \"n: \$(cat f $P wc -l)\""

# 直す人が開く行を、正しく指す（heredoc・折り返し・複数行の引用符を挟んだ下の 11 行目）
cat > "$SELF/line.sh" <<HD
set -euo pipefail
cat <<E
it's
E
echo 'a
b'
echo "c
d"
cat \\
  f
cat f $P head -1
HD
GOT=$(ROOT=$SELF SCANNED_LOG='' collect_offenders line.sh | cut -f1)
if [ "$GOT" = line.sh:11 ]; then ok "検査器: 違反の行番号を正しく出す"
else bad "検査器: 行番号は line.sh:11 のはずだが [$GOT]"; fi

cat > "$SELF/line.yml" <<HD
on: {push: {branches: [a]}}   # it's $P head
jobs:
  x:
    steps:
      - name: "a $P head -1"
        run: |
          cat <<E
          it's
          E
          cat f $P head -1
      - run: cat f $P head -1
        shell: bash
      - run: >-
          cat f $P grep
          -q PAT
      - run: cat f
          $P head -1
      - run: "cat f $P head -1"
HD
GOT=$(ROOT=$SELF SCANNED_LOG='' collect_offenders line.yml | cut -f1 | tr '\n' ' ')
if [ "$GOT" = 'line.yml:10 line.yml:11 line.yml:14 line.yml:17 line.yml:0 ' ]; then ok "検査器: ワークフローは run: の中だけを見る"
else bad "検査器: line.yml の 10・11・14・17 行目と、読めない 1 行（0）だけのはずだが [$GOT]"; fi

echo "== pipefail のもとで、早期終了する読み手をパイプの右側に置かない（#527） =="
echo "   検査対象: ${#FILES[@]} ファイル（scripts/ci/shellcheck.sh --list と .github/workflows/*.yml）"

OFFENDERS="$TMP/offenders"; : > "$OFFENDERS"
CHECKED="$TMP/checked"; : > "$CHECKED"
WANT="$TMP/want"; : > "$WANT"
for f in "${FILES[@]}"; do
  echo "$f" >> "$WANT"                       # 走査されるべき集合（入口）
  SCANNED_LOG="$CHECKED" collect_offenders "$f" >> "$OFFENDERS"
done

NWANT=$(grep -c . "$WANT" || true)
NCHECKED=$(grep -c . "$CHECKED" || true)
# 入口（対象集合）を固定する。痩せたら落とす（#499）。
if [ "$NWANT" -ge 100 ]; then
  ok "検査対象が $NWANT 件ある（入口）"
else
  bad "検査対象が $NWANT 件しかない（shellcheck.sh --list が痩せている）"
fi
# **出口も固定する**（#500 の Z2）。入口を数えるだけでは、
# ループの中で黙って飛ばす変異（`case "$f" in deploy/test/*) continue;;`）に気づけない。
# 件数ではなくファイル名そのものを突き合わせる（件数だけでは入れ替えを見逃す。#499）。
MISSED=$(comm -23 <(sort -u "$WANT") <(sort -u "$CHECKED"))
if [ -z "$MISSED" ]; then
  ok "入口の $NWANT 件を、検出器が 1 件残らず走査した（出口）"
else
  bad "走査されなかったファイルがある（入口 $NWANT 件 / 走査 $NCHECKED 件）:"
  printf '%s\n' "$MISSED" | sed 's/^/      /'
fi

NOFF=$(grep -c . "$OFFENDERS" || true)
if [ "$NOFF" = 0 ]; then
  ok "pipefail のもとで早期終了する読み手をパイプの右側に置いている箇所は無い"
else
  bad "$NOFF 箇所ある（一致が入力の先頭寄りだと、書き手が SIGPIPE で死んで確率的に偽になる）"
  sed 's/^/      /' "$OFFENDERS"
  echo "      直し方: パイプをやめる。"
  echo "        printf '%s' \"\$OUT\" | grep -q PAT   →   grep -q PAT <<<\"\$OUT\""
  echo "        cmd | grep -q PAT                   →   grep -q PAT < <(cmd)"
  echo "        cmd | head -1                       →   cmd | sed -n 1p（最後まで読む）"
  echo "      （'|| true' で潰すと、本当に一致しなかった場合まで黙るので不可）"
fi

echo
echo "pass=$PASS fail=$FAIL"
[ "$FAIL" = 0 ]
