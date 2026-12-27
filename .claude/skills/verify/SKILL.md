---
name: verify
description: 議員レコード（apps/web の静的サイト）を利用者と同じ経路で起こし、駆動し、証拠を残す。画面や data/ の変更が「本当に動く」ことを示すとき、仕様 docs/spec/GIINRECORD.md の達成状態を本番か手元で機械的に確かめるとき、PR に証拠を付けるときに使う。
---

# verify — 議員レコードを動かして確かめる

対象は `apps/web`（React Router v7、`ssr: false`、ビルド時にプリレンダー）。利用者が触るのは HTML と `/data/*.json` だけで、サーバーのコードは無い。
ETL（`packages/etl`）は `data/` を書き換えるだけなので、ETL の変更も最終的にはこの画面と JSON で確かめる。

ここに在るものは全部このディレクトリの中にあり、repo のルートから呼ぶ。状態と証拠は `.measure/verify/`（git は無視する）に置く。

## Launch

```
bash .claude/skills/verify/launch.sh start            # build（約 2 分）→ vite preview。本番と同じ HTML と /data/*.json
bash .claude/skills/verify/launch.sh start --no-build # 直前に build 済みなら
bash .claude/skills/verify/launch.sh start --mode dev # react-router dev。速いが /data/*.json は配られない（画面の往復だけ見るとき）
```

ready は「`/` が 200 で `<title>` に 議員レコード、preview なら `/data/meta.json` に `fetchedAt`」まで待つ（プロセスが居ることでは判定しない）。
出力の `origin http://127.0.0.1:<port>/` を以降の `--origin` に使う。port は 4310〜4399 の空きを取るので 2 つ並べて起こせる（状態の置き場は 1 つなので、同時に持てる instance は 1 つ。2 つ目が要るなら別の worktree で）。
既に起きていれば何もしないで戻る。

本番との差: nginx が無いので未知の URL は 404 ではなく `index.html` の 200、セキュリティヘッダも無い。それらは本番か CI の `docker-web` job（`pnpm --filter web smoke -- --url`）で見る。

## Doctor

```
bash .claude/skills/verify/doctor.sh      # 0 なら駆動してよい
```

読むだけ。pid が生きている・port の持ち主が自分のプロセスグループ・`/` が 200・`/data/meta.json` の `fetchedAt`・起こしたときの sha と HEAD が同じ、の 5 つ。何かおかしいと感じたら最初にこれ。HEAD が動いていたら `stop` → `start`（preview は build からやり直す）。

## Drive

```
node .claude/skills/verify/drive.mjs --origin http://127.0.0.1:<port> --out .measure/verify/$(date -u +%Y%m%dT%H%M%SZ) <journey> [args]
```

| journey | 何を利用者の経路で確かめるか |
|---|---|
| `page <path>` | 開いて 200・console error 0・CSP 違反 0 |
| `members-search <かな>` | `/members/` の検索欄に打つと行（`li.members-item`）が減る。hydration の証拠 |
| `member-tab <id> <タブ名>` | 議員ページの `role=tab` を押して `aria-selected`、`#member-records` の行数、付託委員会のチップ（`.member-chip`）数、一次資料リンク数 |
| `zip <郵便番号>` | `/` の郵便番号欄（`input.zip__input`）から送信すると選挙区リンク（`a.zip__district`）が出て、押すと `/members` に移り行が出る |
| `not-found <path>` | 定型文「ページが見つかりません」が本文に出る（status は nginx 無しでは 200） |

selector は ARIA ロール・`id`・既存の class 名だけ（座標や tab 順は使わない）。使う議員 id は `data/members/index.json` に在るもの。仕様の例は `h_957e477872`（古川 元久）、`h_003da65041`（役職あり）、`m_014002`（参院）。
journey ごとの手順と落とし穴は `features/` に 1 機能 1 ファイル。

## Spec

仕様の達成状態は人が読む表ではなく ```` ```factory S-xx ```` ブロックが正で、これはそれを流す。

```
bash .claude/skills/verify/spec-check.sh                          # 本番 https://giinrecord.jp の acceptance_after_release
bash .claude/skills/verify/spec-check.sh --origin http://127.0.0.1:<port> S-01   # 手元の preview に向ける
bash .claude/skills/verify/spec-check.sh --pre                    # acceptance（merge 前。worktree で）
```

S-id ごとに `pass` / `fail` / `none` を出す。`none`（ブロックに行が無い）も `fail` と同じく exit 1 にする。測れていないものを緑と言わない。ブロックの無い行（S-03・S-11・S-12 など「確認手段なし」）は出ない——表にそう書いてある。

## Evidence

- 置き場は `--out` に渡したディレクトリ。journey ごとに `<journey>-<slug>/{1280.png,375.png,page.txt,result.json}`。`result.json` の `ok` と `reasons` が判定。
- 証明に使うのは利用者の経路だけ。内部の setter・テスト専用の入口・`data/` を直接読んだ値で代用しない。journey の後の状態（行数・URL・`aria-selected`）を記録する——最終画面だけでは足りない。
- data/ の変更は 2 つ並べる: `/data/members/<id>.json` の該当キー（`curl` か `jq`）と、それが載る画面の journey。片方だけでは「出ている」の証拠にならない。
- PR に貼るなら 1280 と 375 の両方（決定 0011 と同じ）。画像は GitHub API で上げられないので、画像だけの枝を push して sha 固定の raw URL で埋め込む（手順は software-factory `runner/factory-evidence.sh`）。
- `.measure/verify/` は `stop` でも消えない。消すのは人。

## Cleanup

```
bash .claude/skills/verify/launch.sh stop
```

自分が起こしたプロセスグループだけに TERM（10 秒待って KILL）。名前（`vite`・`node`）では殺さない——別の worktree の instance や利用者の dev server を巻き込む。`.measure/verify/instance/` は消え、証拠は残る。

失敗した試行のあとも必ず `stop`。port と `instance/` が残ると次の `start` が「既に起きている」と言う。

## Helpers

| ファイル | 役割 |
|---|---|
| `launch.sh` | start / stop / status。実行可 |
| `doctor.sh` | 読むだけの健診。実行可 |
| `drive.mjs` | Playwright の journey。`apps/web` の依存から playwright を解く（Chromium は `pnpm --filter web exec playwright install chromium-headless-shell`） |
| `spec-check.sh` | 仕様の ```factory ブロックを流す。実行可 |
| `features/` | 機能ごとの到達手順・駆動・落とし穴。README が索引 |

保守は `/maintain-verification-skill`。画面の class 名や route を変えた PR は `features/` の該当ファイルも直す。
