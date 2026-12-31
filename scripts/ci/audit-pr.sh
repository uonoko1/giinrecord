#!/usr/bin/env bash
# 必須の検査 `audit` の入口（security.yml）。audit.sh が赤でも、data/ だけを変える PR なら緑にする。
# audit の結果は pnpm-lock.yaml と公表の一覧だけで決まるので、data/ だけの PR では main と必ず同じになる。
# それを止めても main は安全にならず、毎朝のデータだけが公開されなくなる。main は security-alerts.yml が毎日見る。
#   env BASE_REF     PR の取り込み先（PR でなければ空）
#   env PR_HEAD_SHA  PR の先頭のコミット
# 判定できないとき（PR でない、取り込み先が main でない、GitHub が作った merge commit でない、差分が空）は、
# audit.sh の結果をそのまま返す。
#   Tests: scripts/ci/test/audit-pr.test.sh
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

rc=0
bash "$HERE/audit.sh" || rc=$?
[ "$rc" != 0 ] || exit 0

red() { echo "audit: 赤のまま（$1）"; exit "$rc"; }

[ "${BASE_REF:-}" = main ] || red "main への PR ではない"
# HEAD^2 を PR の先頭と突き合わせるのは、作者が自分で作った merge commit を HEAD に置いても比べる相手を選べないようにするため
read -r _ base head extra < <(git rev-list --parents -n 1 HEAD) || true
[ -n "${base:-}" ] && [ "${head:-}" = "${PR_HEAD_SHA:-}" ] && [ -n "$head" ] && [ -z "${extra:-}" ] \
  || red "HEAD が main と PR の merge commit ではない"

LIST=$(mktemp); trap 'rm -f "$LIST"' EXIT
# --no-renames: 改名を畳むと移動先の名前しか出ず、data/ の外から消えたファイルが見えない
git diff-tree -r -z --no-renames --name-only "$base" HEAD > "$LIST" || red "差分を取れない"
mapfile -t -d '' FILES < "$LIST"
[ "${#FILES[@]}" -gt 0 ] || red "差分が空"
for f in "${FILES[@]}"; do
  case "$f" in
    */package.json | */package-lock.json | */npm-shrinkwrap.json) red "依存の定義が在る: $(printf '%q' "$f")" ;;
    data/*.json) ;;
    *) red "データ以外が在る: $(printf '%q' "$f")" ;;
  esac
done

echo "audit: 緑にする。変更した ${#FILES[@]} 件が全部 data/ の .json で、この PR は依存を変えていない（main ${base} と比べた）。"
echo "上の結果は main も同じ。main は security-alerts.yml が毎日見て Issue にする。変更したファイル:"
printf '  %q\n' "${FILES[@]}"
