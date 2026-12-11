#!/usr/bin/env bash
# 構造を測って赤くする検査（決定 0022）。**振る舞いではなく構造を測る門**。
#   bash .claude/skills/verify/structure-check.sh              → 予算と照合して pass/fail を出す
#   bash .claude/skills/verify/structure-check.sh --list        → 1 ファイル 1 行で測った値だけを出す（予算の作り直しに使う）
#   bash .claude/skills/verify/structure-check.sh --budget PATH → 予算ファイルを差し替える（既定は同じ dir の structure-budget.tsv）
#
# **なぜ行数ではなく「論理行」で測るか（実測が設計を決めた）**
#
# 2026-12-12 の実測。ある製品の最大ファイルは 1811 行だが **制御構造の行は 0 行**で、
# 1741 行が地名の羅列（しかも冒頭が「原則として自動生成」と宣言している）。
# 一方 1579 行の配管スクリプトは制御構造が 190 行ある。
# 読めないのは後者だけで、生の行数は**この 2 つを区別しない**。
# この repo でも同じで、県別のパーサは 1300 行級になるが、読めなさは行数ではなく制御構造の密度に出る。
# 行数の門を置くと、自動生成のデータ表を人が削りに行く run が立ち、直せないものを直そうとする
# （決定 0017 の 3 で踏んだ型）。だから測るのは制御構造の密度にする。
#
# 測る 2 つ（どちらも 1 ファイル単位。関数単位にしない理由は下）
#   logic  = 制御構造を含む行の数（if/else/for/while/switch/case/catch と && || の行）
#   lines  = 総行数（logic の分母として出すだけで、単独では門にしない）
#
# **関数単位で測らない理由**: TypeScript の関数の境界を正規表現で取ると、const に代入した arrow 関数、
# オブジェクトのメソッド、ジェネリクスの `>` で誤る。誤る門は「閾値を緩める方向の力」を生むので、
# 誤らない粒度（ファイル）で測る。ファイルの logic が大きいことは、その中に大きな関数が在ることの
# 必要条件ではないが、**人が 1 画面で追えない単位**であることの十分な印になる。
#
# **予算ファイル（structure-budget.tsv）が「今より少し厳しい」を持つ**
#
# 閾値を 1 つの数にすると、既存の違反が全部赤くなって閾値を緩める力が働く（運営者の指示）。
# だから「既にこの大きさのもの」は**名前と現在値で**予算に載せ、載っているものは現在値以下なら緑にする。
# 新しいファイルと、予算に無いファイルには既定の上限（DEFAULT_MAX_LOGIC）が当たる。
# 予算に載ったファイルは**増えたら赤**になるので、肥大は止まるが既存コードは赤にならない。
# 予算は減らす方向にしか書き換えられない（`--list` で作り直すと増えた値が入るが、
# その差分は PR の diff に出るので人が見る。runner は予算ファイルを worker の範囲の外に置く）。
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(git -C "$HERE" rev-parse --show-toplevel)
BUDGET="$HERE/structure-budget.tsv"
MODE=check
DEFAULT_MAX_LOGIC=${STRUCTURE_MAX_LOGIC:-120}
while [ $# -gt 0 ]; do
  case $1 in
    --list) MODE=list; shift ;;
    --budget) BUDGET=$2; shift 2 ;;
    --max-logic) DEFAULT_MAX_LOGIC=$2; shift 2 ;;
    *) echo "structure-check: 不明な引数 $1" >&2; exit 2 ;;
  esac
done

# 測る対象。テストと e2e は外す（テストが長いことは読めなさの印にならない。むしろ表形式のテストは長くて良い）。
# node_modules と生成物も外す。対象の決め方を 1 か所に置く（`--list` と門が同じ母数を見る）。
#
# **`--others` が要る理由（2026-12-12 の変異で捕まえた）**: `git ls-files` だけだと**追跡されていない
# 新しいファイルを測らない**。論理行 70 の 210 行のファイルを足した変異が、門を rc 0 で通った。
# worker が足したばかりのファイルはまさにこれで、**肥大の主な経路**がそこだけ素通りする。
# `factory-run.sh` は acceptance の前に `git add -A` して commit するので実際の run では追跡済みになるが、
# 門が「呼ばれる順番」に依存していると、手で流した人には偽の緑が出る。順番ではなく列挙で閉じる。
# `--exclude-standard` で .gitignore の生成物は入れない（ビルド出力を測らない）
targets() {
  git -C "$ROOT" ls-files --cached --others --exclude-standard \
      -- '*.ts' '*.tsx' '*.js' '*.mjs' '*.cjs' '*.sh' \
    | grep -vE '(^|/)node_modules/' \
    | grep -vE '(\.test\.|\.spec\.|\.bats$|(^|/)(test|tests|testing|e2e|__tests__|__mocks__)/)' \
    | sort -u
}

# 制御構造を含む行の数。grep -c は一致 0 のとき 0 を出して exit 1 を返すので、`|| true` で
# **0 を落とさない**（ここを `|| echo 0` にすると一致 0 のとき 0 が 2 回出て算術が壊れる。2026-12-12 に踏んだ）
logic_lines() {  # logic_lines <file>
  local n
  n=$(grep -cE '\b(if|else|elif|for|while|switch|case|catch|until)\b|&&|\|\|' "$1" 2>/dev/null) || true
  printf '%s' "${n:-0}"
}

measure() {  # 1 行 1 ファイル: <logic>\t<lines>\t<path>
  local f n t
  while IFS= read -r f; do
    [ -f "$ROOT/$f" ] || continue
    n=$(logic_lines "$ROOT/$f")
    t=$(wc -l <"$ROOT/$f" | tr -d ' ')
    printf '%s\t%s\t%s\n' "${n:-0}" "${t:-0}" "$f"
  done
}

if [ "$MODE" = list ]; then
  targets | measure | sort -rn
  exit 0
fi

[ -f "$BUDGET" ] || { echo "structure-check: 予算ファイルが無い（$BUDGET）。--list で作る" >&2; exit 2; }

# 予算を読む（`<logic>\t<path>`。# で始まる行と空行は読まない）
declare -A ALLOW=()
while IFS=$'\t' read -r allow path _rest; do
  case ${allow:-} in ''|'#'*) continue ;; esac
  [ -n "${path:-}" ] || continue
  ALLOW["$path"]=$allow
done <"$BUDGET"

pass=0; fail=0
while IFS=$'\t' read -r logic _lines path; do
  limit=${ALLOW[$path]:-$DEFAULT_MAX_LOGIC}
  if [ "$logic" -le "$limit" ]; then
    pass=$((pass + 1))
  else
    if [ -n "${ALLOW[$path]:-}" ]; then
      echo "fail $path: 論理行 $logic（予算 $limit を超えた。**このファイルは肥大が止まっていない**）"
    else
      echo "fail $path: 論理行 $logic（既定の上限 $DEFAULT_MAX_LOGIC を超えた。予算に無い新しいファイル）"
    fi
    fail=$((fail + 1))
  fi
done < <(targets | measure)

# 予算に在るのに実物が無い行は、予算が古い印（ファイルが消えたか renamed）。
# 門は赤にしない（消えたことは良いこと）が、数は出す。予算の掃除は人の PR でやる
stale=0
for path in "${!ALLOW[@]}"; do [ -f "$ROOT/$path" ] || stale=$((stale + 1)); done

echo "structure-check: pass $pass / fail $fail / 予算 ${#ALLOW[@]} 件（うち実物が無い $stale 件）/ 既定の上限 $DEFAULT_MAX_LOGIC"
[ "$fail" = 0 ]
