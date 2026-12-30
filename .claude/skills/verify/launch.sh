#!/usr/bin/env bash
# 議員レコード（apps/web）を検証用に起こす・止める・状態を見る。
#   bash .claude/skills/verify/launch.sh start [--mode preview|dev] [--port N] [--no-build]
#   bash .claude/skills/verify/launch.sh stop
#   bash .claude/skills/verify/launch.sh status
# preview（既定）: `pnpm --filter web build` の成果物 build/client を vite preview で配る。本番と同じ HTML・/data/*.json。
#                  本番との差は nginx が無いこと（未知の URL は 404 ではなく index.html の 200、セキュリティヘッダ無し）。
# dev:             react-router dev。速いが /data/*.json は配られず（HTML が返る）、未知の URL も 200。画面の往復だけ見るとき用。
# 状態は .measure/verify/instance/ に置く（pid・port・mode・log）。stop は自分が起こした pid だけを殺す（名前では殺さない）。
# 待つのはプロセスではなく応答（/ が 200、preview なら /data/meta.json に fetchedAt）。題は変わるので見ない。
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(git -C "$HERE" rev-parse --show-toplevel)
STATE="$ROOT/.measure/verify/instance"
READY_TIMEOUT="${VERIFY_READY_TIMEOUT:-120}"

alive() { [ -f "$STATE/pid" ] && kill -0 "$(cat "$STATE/pid")" 2>/dev/null; }

free_port() {
  local p
  for p in $(seq 4310 4399); do
    if ! (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null; then echo "$p"; return 0; fi
  done
  echo "launch: 4310-4399 に空きポートが無い" >&2; return 1
}

ready() {
  local origin=$1 mode=$2
  curl -sf -o /dev/null --max-time 5 "$origin/" || return 1
  if [ "$mode" = preview ]; then
    # `grep -q` をパイプの末尾に置かない（#527）。pipefail のもとでは一致が先頭寄りだと
    # curl が SIGPIPE で死に、grep が 0 を返してもパイプライン全体が 141 = 偽になる。
    # だから一度変数に取ってから渡す。
    local meta; meta=$(curl -s --max-time 5 "$origin/data/meta.json" || true)
    grep -q '"fetchedAt"' <<<"$meta" || return 1
  fi
}

# setsid で新しいセッション（= 自分のプロセスグループ）を作り、その中の bash が自分の pid を書いてから exec する。
# pid ファイルの値 = プロセスグループ id なので、stop は `kill -- -pid` でこのグループだけを殺せる（名前では殺さない）。
spawn() {
  # exec が無いと、囲みの bash が呼び出し元の出力を握ったまま残り、`launch.sh start | tail` が stop まで戻らない
  # shellcheck disable=SC2016  # $$ と $@ は setsid の中の bash が展開する
  (cd "$ROOT" && exec setsid bash -c 'echo $$ >"$0/pid"; exec "$@"' "$STATE" "$@" >"$STATE/log" 2>&1 &)
  local i=0
  until [ -s "$STATE/pid" ]; do sleep 0.2; i=$((i + 1)); [ $i -lt 50 ] || { echo "launch: pid が書かれない" >&2; exit 1; }; done
}

cmd_start() {
  local mode=preview port="" build=1
  while [ $# -gt 0 ]; do
    case $1 in
      --mode) mode=$2; shift 2 ;;
      --port) port=$2; shift 2 ;;
      --no-build) build=0; shift ;;
      *) echo "launch: 不明な引数 $1" >&2; exit 2 ;;
    esac
  done
  case $mode in preview|dev) ;; *) echo "launch: --mode は preview か dev" >&2; exit 2 ;; esac
  if alive; then
    echo "launch: 既に起きている（pid $(cat "$STATE/pid")、$(cat "$STATE/mode") http://127.0.0.1:$(cat "$STATE/port")/）"
    return 0
  fi
  rm -rf "$STATE"; mkdir -p "$STATE"
  [ -n "$port" ] || port=$(free_port)
  if [ "$mode" = preview ]; then
    if [ "$build" = 1 ] || [ ! -f "$ROOT/apps/web/build/client/index.html" ]; then
      echo "launch: pnpm --filter web build（数分かかる。--no-build で飛ばせる）"
      (cd "$ROOT" && pnpm --filter web build) >"$STATE/build.log" 2>&1 || { echo "launch: build が失敗。$STATE/build.log を読む" >&2; tail -20 "$STATE/build.log" >&2; exit 1; }
    fi
    spawn pnpm --filter web exec vite preview --outDir build/client --port "$port" --host 127.0.0.1 --strictPort
  else
    spawn pnpm --filter web dev --port "$port" --host 127.0.0.1 --strictPort
  fi
  echo "$port" >"$STATE/port"; echo "$mode" >"$STATE/mode"
  git -C "$ROOT" rev-parse --short HEAD >"$STATE/sha"
  local origin="http://127.0.0.1:$port" i=0
  until ready "$origin" "$mode"; do
    i=$((i + 1))
    if [ "$i" -ge "$READY_TIMEOUT" ] || ! alive; then
      echo "launch: ${READY_TIMEOUT}s 待っても応答が整わない。log の末尾:" >&2; tail -20 "$STATE/log" >&2
      cmd_stop; exit 1
    fi
    sleep 1
  done
  echo "launch: ready $mode $origin/ (pid $(cat "$STATE/pid"), sha $(cat "$STATE/sha"), ${i}s)"
}

cmd_stop() {
  if [ -f "$STATE/pid" ]; then
    local pid; pid=$(cat "$STATE/pid")
    # pnpm → vite/react-router の孫まで同じプロセスグループ（setsid）なので、グループに送る
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    local i=0
    while kill -0 "$pid" 2>/dev/null && [ $i -lt 10 ]; do sleep 1; i=$((i + 1)); done
    kill -0 "$pid" 2>/dev/null && kill -KILL -- "-$pid" 2>/dev/null
    echo "launch: stopped pid $pid"
  else
    echo "launch: 起こしたものは無い"
  fi
  rm -rf "$STATE"
}

cmd_status() {
  if alive; then
    echo "running pid=$(cat "$STATE/pid") mode=$(cat "$STATE/mode") origin=http://127.0.0.1:$(cat "$STATE/port") sha=$(cat "$STATE/sha")"
  else
    echo "not running"; return 1
  fi
}

case ${1:-} in
  start) shift; cmd_start "$@" ;;
  stop) cmd_stop ;;
  status) cmd_status ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
