#!/usr/bin/env bash
# Playwright の OS の依存を、前の run が控えた deb から入れる。足りないときだけ、渡されたコマンド（apt）を走らせる。
#
#   scripts/ci/playwright-debs.sh <cache-hit: true|false> <apt を叩くコマンド...>
#
# Ubuntu のミラーが遅い日に、毎回同じフォント約 22 MB を取りに行って時間切れになるのを避ける
# （2026-12-29 は 24 kB/s しか出ず、600 秒で終わらなかった。接続は生きているので apt の時間切れや再試行は効かない）。
# runner の image に無いのはこのフォントと、その道具だけである。
#
# 時間は測らない。呼び出し元の scripts/ci/playwright-deps.sh が、これを丸ごと 1 つの上限で切る。
# 終了コード: 0 = そろった。7 = apt がミラーにつながらず諦めた。それ以外 = 渡されたコマンドの終了コード
#
# テスト: scripts/ci/test/playwright-debs.test.sh
set -euo pipefail

cache_hit=$1; shift
DEBS=$HOME/.cache/playwright-debs # ci.yml の actions/cache の path と同じ場所
ARCHIVES=${PW_DEPS_ARCHIVES:-/var/cache/apt/archives} # 差し替えるのはテストだけ

installed() { [[ $(dpkg-query -W -f '${db:Status-Status}' "$1" 2>/dev/null) == installed ]]; }

# 入っていない分だけを、ネットワークを使わずに入れる。取得元を空にすると、足りない依存を取りに行かずその場で落ちる
# （`--no-download` は手元の deb でも `Pathname to install is not absolute` で落ちるので使えない。26.04 で実測）。
# 入っているものは渡さない（image のほうが新しいと格下げになり、apt が全体を断る）。
install_saved() {
  local deb todo=()
  for deb in "$DEBS"/*.deb; do
    [[ -e $deb ]] || continue
    installed "$(dpkg-deb -f "$deb" Package)" || todo+=("$deb")
  done
  [[ ${#todo[@]} -eq 0 ]] || sudo apt-get install -y --no-install-recommends \
    -o Dir::Etc::SourceList=/dev/null -o Dir::Etc::SourceParts=/dev/null "${todo[@]}"
}

# 要るものの一覧は Playwright に言わせる。読み取れなければ「足りない」に倒す。
# 一覧には「入っているが新しい版が在る」ものも載るので、入っているかは dpkg に聞く。
satisfied() {
  local out names name
  out=$(pnpm --filter web exec playwright install-deps --dry-run chromium 2>&1) || true
  [[ $out != *"All system dependencies are installed."* ]] || return 0
  mapfile -t names < <(sed -nE 's/^  ([a-z0-9][a-z0-9.+-]*)$/\1/p' <<<"$out")
  [[ $out == *"Missing system dependencies (${#names[@]}):"* && ${#names[@]} -gt 0 ]] || return 1
  for name in "${names[@]}"; do
    installed "$name" || { echo "playwright-debs: $name が無い"; return 1; }
  done
}

if [[ $cache_hit == true ]] && install_saved && satisfied; then
  echo "playwright-debs: 控えと image で足りた。ミラーには行かない"
  exit 0
fi

echo "playwright-debs: ミラーから取る"
# apt は止まった接続を 30 秒で切り、4 回で諦めて rc=100 を返す。足りないものが少ないと上限の時間より先にそこへ着く。
# 404 や「パッケージが無い」と同じ rc なので、apt の言葉で分ける。
# `W:` も見る: `apt-get update` は全部つながらなくても 0 で終わり、次の install が「パッケージが無い」と言う。
log=$(mktemp); trap 'rm -f "$log"' EXIT
rc=0; "$@" 2>&1 | tee "$log" || rc=$?
if [[ $rc -ne 0 ]]; then
  ! grep -qE '^[EW]: Failed to fetch .*(timed out|onnect to |Connection failed|Could not resolve|Temporary failure resolving)' "$log" || exit 7
  exit "$rc"
fi
# 控えを取れなくても依存は入っているので落とさない。次の run がまたミラーに行くだけである。
mkdir -p "$DEBS"
cp "$ARCHIVES"/*.deb "$DEBS"/ || echo "playwright-debs: deb を控えられなかった" >&2
