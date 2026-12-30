#!/usr/bin/env bats
# .claude/skills/verify/launch.sh の起動の判定。
# 題（<title>）を待っていたので、題を変えた日から必ず時間切れになっていた。CI は launch.sh を流さないので誰も気づかなかった。
# 本物は build しない。`pnpm` を、手元のディレクトリを配るだけのものに差し替える。

setup() {
  REPO="$BATS_TEST_TMPDIR/repo"
  SITE="$REPO/apps/web/build/client"
  LAUNCH="$REPO/.claude/skills/verify/launch.sh"
  mkdir -p "$REPO/.claude/skills/verify" "$SITE/data" "$BATS_TEST_TMPDIR/bin"
  cp "$BATS_TEST_DIRNAME/launch.sh" "$LAUNCH"
  git -C "$REPO" init -q
  git -C "$REPO" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m t
  echo '<title>どんな題でもよい</title>' >"$SITE/index.html"
  echo '{ "fetchedAt": "2026-12-31T00:00:00Z" }' >"$SITE/data/meta.json"
  cat >"$BATS_TEST_TMPDIR/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
while [ "$1" != --port ]; do shift; done
exec python3 -m http.server "$2" --bind 127.0.0.1 --directory apps/web/build/client
STUB
  chmod +x "$BATS_TEST_TMPDIR/bin/pnpm"
  export PATH="$BATS_TEST_TMPDIR/bin:$PATH" VERIFY_READY_TIMEOUT=5
}

teardown() { bash "$LAUNCH" stop; }

@test "題が何であっても、/ と data/meta.json が返れば ready になる" {
  run bash "$LAUNCH" start --no-build 3>&-
  [ "$status" -eq 0 ]
  [[ "$output" == *"launch: ready preview"* ]]
}

@test "/ が 404 なら ready にしない" {
  chmod 000 "$SITE/index.html"
  run bash "$LAUNCH" start --no-build 3>&-
  [ "$status" -eq 1 ]
  [[ "$output" == *"応答が整わない"* ]]
}

@test "preview で data/meta.json が無ければ ready にしない" {
  rm "$SITE/data/meta.json"
  run bash "$LAUNCH" start --no-build 3>&-
  [ "$status" -eq 1 ]
  [[ "$output" == *"応答が整わない"* ]]
}
