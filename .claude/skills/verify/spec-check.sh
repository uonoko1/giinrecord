#!/usr/bin/env bash
# 仕様 docs/spec/GIINRECORD.md の ```factory S-xx ブロックを機械で流す。表の散文ではなくブロックが正。
#   bash .claude/skills/verify/spec-check.sh [--origin URL] [--spec PATH] [S-01 ...]   → acceptance_after_release（本番項目）
#   bash .claude/skills/verify/spec-check.sh --pre [S-01 ...]                            → acceptance（merge 前。repo のルートで流す）
# --origin を渡すと https://giinrecord.jp をその URL に置き換えて流す（launch.sh の preview に向けられる）。
# 1 行ずつ `timeout $SPEC_CHECK_TIMEOUT_S bash -c` で流し、S-id ごとに pass / fail / none（ブロックに行が無い）を出す。
# 上限の既定は 120 秒。**書き換えの S-16 は `pnpm -r test` を流すので実測 357 秒**
#（2026-12-27、igor で本番の unit と同じ制約 CPUQuota=400% MemoryMax=6G）。
# 既定のままだと**1 行も完走しない**ので、runner（software-factory）はこれを環境変数で上げて呼ぶ。
# 既定を上げないのは、短いはずの S-* の項目が黙って長く詰まるのを避けるため。
# 終了コード: 全部 pass で 0。fail か none が 1 つでもあれば 1（測れていないものを緑にしない）。
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(git -C "$HERE" rev-parse --show-toplevel)
SPEC="$ROOT/docs/spec/GIINRECORD.md"
TIMEOUT_S=${SPEC_CHECK_TIMEOUT_S:-120}
ORIGIN=""; SECTION=acceptance_after_release; IDS=()
while [ $# -gt 0 ]; do
  case $1 in
    --origin) ORIGIN=${2%/}; shift 2 ;;
    --spec) SPEC=$2; shift 2 ;;
    --pre) SECTION=acceptance; shift ;;
    S-*) IDS+=("$1"); shift ;;
    *) echo "spec-check: 不明な引数 $1" >&2; exit 2 ;;
  esac
done
[ -f "$SPEC" ] || { echo "spec-check: $SPEC が無い" >&2; exit 2; }

# ブロックを「<S-id>\t<section>\t<cmd>」の行に落とす
rows=$(awk -v want="$SECTION" '
  /^```factory S-/ { id=$2; sec=""; inblock=1; next }
  /^```/ && inblock { if (!seen[id]) printf "%s\t%s\t\n", id, want; inblock=0; next }
  inblock && /^[a-z_]+:/ { sec=$1; sub(":", "", sec); next }
  inblock && sec==want && /^  - / { cmd=$0; sub(/^  - /, "", cmd); printf "%s\t%s\t%s\n", id, sec, cmd; seen[id]=1; next }
' "$SPEC")
[ -n "$rows" ] || { echo "spec-check: $SPEC に \`\`\`factory ブロックが無い" >&2; exit 1; }

pass=0; fail=0; none=0
while IFS=$'\t' read -r id sec cmd; do
  if [ ${#IDS[@]} -gt 0 ]; then
    hit=0; for want in "${IDS[@]}"; do [ "$want" = "$id" ] && hit=1; done; [ $hit = 1 ] || continue
  fi
  if [ -z "$cmd" ]; then echo "none $id ($sec にコマンドが無い)"; none=$((none + 1)); continue; fi
  run=$cmd
  [ -n "$ORIGIN" ] && run=${cmd//https:\/\/giinrecord.jp/$ORIGIN}
  if (cd "$ROOT" && timeout "$TIMEOUT_S" bash -c "$run") >/dev/null 2>&1; then
    echo "pass $id: $run"; pass=$((pass + 1))
  else
    echo "fail $id: $run"; fail=$((fail + 1))
  fi
done <<<"$rows"
echo "spec-check($SECTION${ORIGIN:+ @ $ORIGIN}): pass $pass / fail $fail / none $none"
[ $fail = 0 ] && [ $none = 0 ] && [ $pass -gt 0 ]
