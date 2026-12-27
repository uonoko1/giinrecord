#!/usr/bin/env bats
# .claude/skills/verify/structure-check.sh の変異テスト。
# この検査は software-factory の門（決定 0022）が流すもので、runner はその**終了コード**に依存する
# （rc 0 = 予算の中、rc 1 = 超えた、rc 2 = 設定の誤り）。壊れると factory の merge の判定が狂う。
#
# 本物の repo に対して流すのではなく、**毎回その場で小さな git repo を作って**測る
# （main の実測値に依存すると、別の PR が値を動かしたときにこの試験が落ちる）。

setup() {
  SUT="$BATS_TEST_DIRNAME/structure-check.sh"
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO/.claude/skills/verify" "$REPO/src"
  cp "$SUT" "$REPO/.claude/skills/verify/structure-check.sh"
  git -C "$REPO" init -q
  git -C "$REPO" config user.email t@example.com
  git -C "$REPO" config user.name t
}

# 論理行を n 行持つファイルを作る（1 行に 1 つ `if` を書く）
make_file() {  # make_file <path> <論理行>
  local p="$REPO/$1" n=$2 i
  mkdir -p "$(dirname "$p")"
  : >"$p"
  for ((i = 0; i < n; i++)); do printf 'if (a === %s) { b(); }\n' "$i" >>"$p"; done
}

budget() {  # budget <行...>   予算ファイルを書く
  printf '%s\n' "$@" >"$REPO/.claude/skills/verify/structure-budget.tsv"
}

sut() { bash "$REPO/.claude/skills/verify/structure-check.sh" "$@"; }

@test "予算の中なら rc 0" {
  make_file src/a.ts 10
  budget ""
  run sut
  [ "$status" -eq 0 ]
  [[ "$output" == *"fail 0"* ]]
}

@test "既定の上限を超えたら rc 1 で path と論理行を名指しする" {
  make_file src/big.ts 130
  budget ""
  run sut
  [ "$status" -eq 1 ]
  [[ "$output" == *"src/big.ts"* ]]
  [[ "$output" == *"130"* ]]
  [[ "$output" == *"既定の上限 120 を超えた"* ]]
}

@test "予算に載っているファイルは現在値までなら緑（既存コードを赤にしない）" {
  make_file src/legacy.ts 150
  budget "150	src/legacy.ts"
  run sut
  [ "$status" -eq 0 ]
}

@test "予算に載っているファイルが 1 行でも増えたら赤（肥大は止める）" {
  make_file src/legacy.ts 151
  budget "150	src/legacy.ts"
  run sut
  [ "$status" -eq 1 ]
  [[ "$output" == *"予算 150 を超えた"* ]]
  [[ "$output" == *"肥大が止まっていない"* ]]
}

@test "追跡されていない新しいファイルも測る（worker が足したばかりのものが素通りしない）" {
  make_file src/tracked.ts 5
  git -C "$REPO" add -A
  git -C "$REPO" commit -qm init
  make_file src/untracked.ts 130      # commit しない
  budget ""
  run sut
  [ "$status" -eq 1 ]
  [[ "$output" == *"src/untracked.ts"* ]]
}

@test ".gitignore に載る生成物は測らない（ビルド出力で赤くしない）" {
  printf 'dist/\n' >"$REPO/.gitignore"
  git -C "$REPO" add -A
  git -C "$REPO" commit -qm init
  make_file dist/bundle.js 130
  budget ""
  run sut
  [ "$status" -eq 0 ]
  [[ "$output" != *"dist/bundle.js"* ]]
}

@test "テストと e2e は測らない（表形式のテストが長いことは読めなさの印にならない）" {
  make_file src/a.test.ts 200
  make_file e2e/b.ts 200
  make_file src/c.spec.ts 200
  budget ""
  run sut
  [ "$status" -eq 0 ]
}

@test "データだけのファイルは論理行 0 なので緑（1811 行の自動生成の地名表を赤にしない）" {
  local p="$REPO/src/table.ts" i
  mkdir -p "$(dirname "$p")"
  printf 'export const T = {\n' >"$p"
  for ((i = 0; i < 500; i++)); do printf '  "k%s": "v%s",\n' "$i" "$i" >>"$p"; done
  printf '};\n' >>"$p"
  budget ""
  run sut
  [ "$status" -eq 0 ]
}

@test "予算ファイルが無ければ rc 2（設定の誤りを「構造が赤」と読ませない）" {
  make_file src/a.ts 10
  rm -f "$REPO/.claude/skills/verify/structure-budget.tsv"
  run sut
  [ "$status" -eq 2 ]
  [[ "$output" == *"予算ファイルが無い"* ]]
}

@test "--list は 1 行 1 ファイルで <論理行> <総行数> <path> を出す" {
  make_file src/a.ts 7
  budget ""
  run sut --list
  [ "$status" -eq 0 ]
  [[ "$output" == *"7	7	src/a.ts"* ]]
}

@test "予算に在るのに実物が無い行は赤にしない（消したことは良いこと）が数は出す" {
  make_file src/a.ts 10
  budget "150	src/gone.ts"
  run sut
  [ "$status" -eq 0 ]
  [[ "$output" == *"実物が無い 1 件"* ]]
}

@test "予算の # とコメント行は読まない" {
  make_file src/big.ts 130
  budget "# 130	src/big.ts" ""
  run sut
  [ "$status" -eq 1 ]            # コメントなので予算として効かない
}
