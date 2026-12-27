#!/usr/bin/env bats
# .claude/skills/verify/spec-check.sh の検査。
# runner（software-factory）はこれを **merge 前の判定**に使う（registry の `spec_check_pre`）。
# 書き換えの波（S-16、決定 0026）の述語 1「acceptance が前後で緑」はここで測るので、
# 1 行ごとの上限が足りないと波が 1 件も進まない。
#
# 本物の docs/spec/GIINRECORD.md には当てない（仕様が動くたびに落ちる）。
# **毎回その場で小さな spec を書いて**測る。

setup() {
  SUT="$BATS_TEST_DIRNAME/spec-check.sh"
  REPO="$BATS_TEST_TMPDIR/repo"
  mkdir -p "$REPO/.claude/skills/verify" "$REPO/docs/spec"
  cp "$SUT" "$REPO/.claude/skills/verify/spec-check.sh"
  git -C "$REPO" init -q
  git -C "$REPO" config user.email t@example.com
  git -C "$REPO" config user.name t
  SPEC="$REPO/docs/spec/GIINRECORD.md"
}

spec_block() {
  local id=$1; shift
  { printf '```factory %s\n' "$id"
    printf 'acceptance:\n'
    local line; for line in "$@"; do printf '  - %s\n' "$line"; done
    printf '```\n'
  } >>"$SPEC"
}

check() { run bash "$REPO/.claude/skills/verify/spec-check.sh" --spec "$SPEC" "$@"; }

@test "1 行ごとの上限は SPEC_CHECK_TIMEOUT_S で変えられる（S-16 の pnpm -r test は実測 357 秒）" {
  spec_block S-16 'sleep 3'
  SPEC_CHECK_TIMEOUT_S=1 check --pre S-16
  [ "$status" -eq 1 ]
  [[ "$output" == *"fail S-16"* ]]
  SPEC_CHECK_TIMEOUT_S=10 check --pre S-16
  [ "$status" -eq 0 ]
  [[ "$output" == *"pass S-16"* ]]
}

@test "環境変数を渡さなければ既定の上限が効く（S-* の今までの呼び出しを変えない）" {
  # 120 を振る舞いで測るには 120 秒待つことになるので、「3 秒は時間切れにしない」までを測る。
  # 上の test が「渡せば 1 秒で切れる」を測っているので、2 つで既定と上書きの両方が動く。
  spec_block S-01 'sleep 3'
  env -u SPEC_CHECK_TIMEOUT_S bash -c 'true'  # 親の環境に残っていないことを確かめてから測る
  run env -u SPEC_CHECK_TIMEOUT_S bash "$REPO/.claude/skills/verify/spec-check.sh" --spec "$SPEC" --pre S-01
  [ "$status" -eq 0 ]
  [[ "$output" == *"pass S-01"* ]]
}

@test "緑は緑・赤は赤（測る道具が空振りしていない）" {
  spec_block S-01 'true'
  check --pre S-01
  [ "$status" -eq 0 ]
  [[ "$output" == *"pass S-01"* ]]
  : >"$SPEC"
  spec_block S-01 'false'
  check --pre S-01
  [ "$status" -eq 1 ]
  [[ "$output" == *"fail S-01"* ]]
}

@test "id でない引数は rc=2（逃げ道を広げていない）" {
  spec_block S-01 'true'
  check --pre X-99
  [ "$status" -eq 2 ]
  [[ "$output" == *"不明な引数 X-99"* ]]
}
