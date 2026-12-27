#!/usr/bin/env bash
# 起こした instance を駆動する価値があるかを読むだけで答える（何も変えない）。
#   bash .claude/skills/verify/doctor.sh            → 0: 駆動してよい / 1: 直してから
# 見るもの: pid が生きている・そのプロセスが port を持っている・/ が 200 で題が 議員レコード・
#          preview なら /data/meta.json の fetchedAt が読める・起こしたときの sha と今の HEAD が同じ。
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(git -C "$HERE" rev-parse --show-toplevel)
STATE="$ROOT/.measure/verify/instance"
bad=0
say() { printf '%s %s\n' "$1" "$2"; [ "$1" = ok ] || bad=1; }

[ -f "$STATE/pid" ] || { echo "fail instance が無い。launch.sh start から"; exit 1; }
pid=$(cat "$STATE/pid"); port=$(cat "$STATE/port"); mode=$(cat "$STATE/mode"); sha=$(cat "$STATE/sha")
origin="http://127.0.0.1:$port"
if kill -0 "$pid" 2>/dev/null; then say ok "pid $pid が生きている"; else say fail "pid $pid が死んでいる（$STATE/log を読む）"; fi
# port の持ち主が自分のプロセスグループか（別の何かが同じ port を取っていると偽の緑になる）
if command -v ss >/dev/null 2>&1; then
  # ここも #527 と同じ型である。`head -1` はパイプの**末尾ではない**ので上の lint は拾わないが、
  # pipefail のもとで上流の grep を SIGPIPE で殺すのは同じ（実測: 200k 行を流すと rc 141 が 3/3）。
  # いまは rc を使っていないので無害だが、同じ綴りを残さない。`-m1` なら読み手が末尾に来ない。
  owner=$(ss -ltnpH "sport = :$port" 2>/dev/null || true)
  owner=$(grep -o -m1 'pid=[0-9]*' <<<"$owner" | cut -d= -f2)
  if [ -n "$owner" ] && [ "$(ps -o pgid= -p "$owner" 2>/dev/null | tr -d ' ')" = "$pid" ]; then
    say ok "port $port の持ち主は自分のグループ（pid $owner）"
  else
    say fail "port $port の持ち主が自分ではない（owner=${owner:-無し}）"
  fi
else
  say ok "port の持ち主は未確認（ss が無い）"
fi
code=$(curl -s -o "$STATE/doctor.html" -w '%{http_code}' --max-time 5 "$origin/" || echo 000)
if [ "$code" = 200 ] && grep -q '<title>議員レコード' "$STATE/doctor.html"; then say ok "/ は 200 で題が 議員レコード"; else say fail "/ が $code（題の確認を含む）"; fi
if [ "$mode" = preview ]; then
  # パイプの末尾に `head -1` を置かない（#527）。pipefail のもとでは、一致が入力の先頭寄りだと
  # head が先に終わって curl が SIGPIPE で死に、確率的に偽になる。一度変数に取ってから渡し、
  # 「最初の一致だけ」は `head -1` ではなく `grep -m1` で言う（同義で、読み手が末尾に来ない）。
  meta=$(curl -s --max-time 5 "$origin/data/meta.json" || true)
  fetched=$(grep -o -m1 '"fetchedAt": *"[^"]*"' <<<"$meta" || true)
  if [ -n "$fetched" ]; then say ok "/data/meta.json $fetched"; else say fail "/data/meta.json に fetchedAt が無い（dev mode なら配られないのが正常）"; fi
else
  say ok "dev mode: /data/*.json は見ない"
fi
head=$(git -C "$ROOT" rev-parse --short HEAD)
if [ "$head" = "$sha" ]; then say ok "HEAD $head は起こしたときと同じ"; else say fail "HEAD $head ≠ 起こしたときの $sha（stop → start で作り直す。preview は build も）"; fi
if [ -n "$(git -C "$ROOT" status --porcelain -- apps/web packages data 2>/dev/null)" ]; then echo "note apps/web・packages・data に未コミットの差分がある（preview は build 時点の姿）"; fi
echo "origin $origin mode $mode"
exit $bad
