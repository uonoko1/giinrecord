#!/usr/bin/env bash
# Tests for scripts/ci/playwright-debs.sh。
#
# 見るのは「ミラーに行ったか」と「何を入れようとしたか」。apt・dpkg・pnpm は偽物を PATH に差す。
# 本物の apt と遅いミラーで測った結果は、この検査を足した PR に在る。
#
#   bash scripts/ci/test/playwright-debs.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
SCRIPT="$ROOT/scripts/ci/playwright-debs.sh"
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
  new_world
  "$@"
  if [[ $CURRENT_FAILED == 0 ]]; then PASS=$((PASS+1)); echo "ok   $name"; else FAIL=$((FAIL+1)); echo "FAIL $name"; fi
}

mkdir -p "$TMP/bin"
fake() { cat > "$TMP/bin/$1"; chmod +x "$TMP/bin/$1"; }
# shellcheck disable=SC2016 # 偽物の中で展開する
{
  fake dpkg-query <<<'#!/usr/bin/env bash
grep -qx -- "${!#}" "$W/installed" && printf installed'
  fake dpkg-deb <<<'#!/usr/bin/env bash
f=${2##*/}; echo "${f%%_*}"'
  fake sudo <<<'#!/usr/bin/env bash
echo "$*" >> "$W/sudo"
[[ ! -e $W/offline-fails ]] || exit 100
for a in "$@"; do [[ $a != *.deb ]] || { f=${a##*/}; echo "${f%%_*}" >> "$W/installed"; }; done'
  fake pnpm <<<'#!/usr/bin/env bash
if [[ $* == *--dry-run* ]]; then cat "$W/dry-run"; exit 1; fi
echo "$*" >> "$W/mirror"; cat "$W/apt-says" >&2; exit "$(cat "$W/mirror-rc")"'
}

# 既定の世界: lib は image に在り、フォント 2 つは無い。控えにはフォント 2 つと、image が既に持つ lib が在る。
new_world() {
  W=$(mktemp -d "$TMP/w.XXXX"); export W
  mkdir -p "$W/.cache/playwright-debs" "$W/archives"
  echo libpango > "$W/installed"
  echo 0 > "$W/mirror-rc"
  : > "$W/sudo"; : > "$W/mirror"; : > "$W/apt-says"
  touch "$W/.cache/playwright-debs/"{font-a_1_all,font-b_1_all,libpango_1_amd64}.deb "$W/archives/font-a_2_all.deb"
  echo "All system dependencies are installed." > "$W/dry-run"
}
run() { # run <cache-hit> → STATUS / OUT / SUDO / MIRROR
  set +e
  OUT=$(HOME=$W PATH="$TMP/bin:$PATH" PW_DEPS_ARCHIVES="$W/archives" bash "$SCRIPT" "$1" pnpm install-by-apt 2>&1)
  STATUS=$?
  set -e
  SUDO=$(cat "$W/sudo"); MIRROR=$(cat "$W/mirror")
}

t_saved_debs_avoid_the_mirror() {
  run true
  assert_eq 0 "$STATUS" "そろったら 0"
  assert_eq "" "$MIRROR" "控えで足りたらミラーに行かない"
  assert_contains "$SUDO" "font-a_1_all.deb" "無いフォントを控えから入れる"
  assert_contains "$SUDO" "font-b_1_all.deb" "無いフォントを控えから入れる"
  assert_not_contains "$SUDO" "libpango" "image が持つものは渡さない（格下げになると apt が全体を断る）"
  assert_contains "$SUDO" "Dir::Etc::SourceList=/dev/null -o Dir::Etc::SourceParts=/dev/null" "取得元を空にして、ミラーに行く余地を無くす"
}
t_nothing_to_install() {
  printf 'font-a\nfont-b\n' >> "$W/installed"
  run true
  assert_eq 0 "$STATUS" "全部在れば 0"
  assert_eq "" "$SUDO$MIRROR" "全部在れば apt を呼ばない"
}
t_upgradable_is_not_missing() {
  printf 'Missing system dependencies (1):\n  libpango\n' > "$W/dry-run"
  run true
  assert_eq "" "$MIRROR" "新しい版が在るだけのものを取りに行かない"
}
t_missing_goes_to_the_mirror() {
  printf 'Missing system dependencies (2):\n  font-a\n  font-c\n' > "$W/dry-run"
  run true
  assert_contains "$MIRROR" "install-by-apt" "控えに無いものが要るならミラーに行く"
  assert_contains "$OUT" "font-c が無い" "何が足りないかを言う"
}
t_offline_failure_goes_to_the_mirror() {
  touch "$W/offline-fails"
  run true
  assert_eq 0 "$STATUS" "控えが使えなくても、ミラーから取れれば 0"
  assert_contains "$MIRROR" "install-by-apt" "控えが使えなければミラーに行く"
}
t_unreadable_answer_goes_to_the_mirror() {
  local answer
  for answer in "" "Cannot install dependencies for ubuntu28.04-x64" $'Missing system dependencies (2):\n  libpango' $'Missing system dependencies (0):'; do
    new_world
    printf '%s\n' "$answer" > "$W/dry-run"
    run true
    assert_contains "$MIRROR" "install-by-apt" "Playwright の答え [$answer] を「足りている」と読まない"
  done
}
t_cache_miss_runs_the_command_and_saves() {
  run false
  assert_eq 0 "$STATUS" "入ったら 0"
  assert_contains "$MIRROR" "install-by-apt" "cache-miss はブラウザも要るので必ず走らせる"
  [[ -e $W/.cache/playwright-debs/font-a_2_all.deb ]] || fail "取った deb を控えていない"
}
t_failure_keeps_the_exit_code() {
  echo 100 > "$W/mirror-rc"
  run false
  assert_eq 100 "$STATUS" "apt の失敗をそのまま返す（playwright-deps.sh が 1 と 7 を呼び分ける）"
  [[ ! -e $W/.cache/playwright-debs/font-a_2_all.deb ]] || fail "落ちたのに控えた"
}
# 文言は 26.04 の apt の出力の写し
t_unreachable_mirror_is_7() {
  local why
  for why in \
    "E: Failed to fetch http://m/x.deb  Connection timed out [IP: 127.0.0.1 8099]" \
    $'W: Failed to fetch http://m/InRelease  Unable to connect to 127.0.0.1:8098:\nE: Unable to locate package font-c' \
    $'W: Failed to fetch http://m/InRelease  Could not resolve \'mirror.invalid\'\nE: Unable to locate package font-c'; do
    echo 1 > "$W/mirror-rc"; echo "$why" > "$W/apt-says"
    run false
    assert_eq 7 "$STATUS" "つながらない [$why] は 7"
  done
  for why in "E: Failed to fetch http://m/x.deb  404  Not Found [IP: 127.0.0.1 8099]" "E: Unable to locate package font-c"; do
    echo "$why" > "$W/apt-says"
    run false
    assert_eq 1 "$STATUS" "つながった上での失敗 [$why] はミラーのせいにしない"
  done
}
t_no_debs_to_save_is_not_a_failure() {
  local empty="$W/empty"; mkdir "$empty"
  set +e
  OUT=$(HOME=$W PATH="$TMP/bin:$PATH" PW_DEPS_ARCHIVES="$empty" bash "$SCRIPT" false pnpm install-by-apt 2>&1); STATUS=$?
  set -e
  assert_eq 0 "$STATUS" "控えが取れなくても、入っていれば 0"
  assert_contains "$OUT" "控えられなかった" "控えが取れなかったと言う"
}
# 部品が正しくても、呼ばれていなければ何も変わらない。
t_wired_into_playwright_deps() {
  OUT=$(HOME=$W PATH="$TMP/bin:$PATH" PW_DEPS_ARCHIVES="$W/archives" bash "$ROOT/scripts/ci/playwright-deps.sh" --cache-hit true 2>&1) || fail "playwright-deps.sh が落ちた"
  assert_eq "" "$(cat "$W/mirror")" "playwright-deps.sh から呼んでもミラーに行かない"
  assert_contains "$OUT" "ミラーには行かない" "控えで足りたと言う"
}
t_ci_caches_the_directory() {
  local n; n=$(grep -cE '^ {12}~/\.cache/playwright-debs$' "$ROOT/.github/workflows/ci.yml" || true)
  assert_eq 2 "$n" "ci.yml の 2 か所（test-web / docker-web）が控えの置き場をキャッシュする"
}

test_case "控えで足りればミラーに行かない" t_saved_debs_avoid_the_mirror
test_case "全部入っていれば apt を呼ばない" t_nothing_to_install
test_case "新しい版が在るだけなら足りている" t_upgradable_is_not_missing
test_case "控えに無いものが要ればミラーに行く" t_missing_goes_to_the_mirror
test_case "控えが使えなければミラーに行く" t_offline_failure_goes_to_the_mirror
test_case "Playwright の答えを読めなければミラーに行く" t_unreadable_answer_goes_to_the_mirror
test_case "cache-miss は必ず走らせ、deb を控える" t_cache_miss_runs_the_command_and_saves
test_case "渡されたコマンドの終了コードを返す" t_failure_keeps_the_exit_code
test_case "ミラーにつながらないのは 7、それ以外の失敗は 7 にしない" t_unreachable_mirror_is_7
test_case "控えが取れなくても落とさない" t_no_debs_to_save_is_not_a_failure
test_case "playwright-deps.sh から呼ばれている" t_wired_into_playwright_deps
test_case "ci.yml が控えの置き場をキャッシュする" t_ci_caches_the_directory

echo "pass $PASS / fail $FAIL"
[[ $FAIL == 0 ]]
