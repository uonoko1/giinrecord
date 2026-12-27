# `/data/*.json` と 404

## Sub-features

- `/data/meta.json` の `fetchedAt`（鮮度。S-04 は 48 時間以内）、`/data/LICENSE`（CC BY 4.0）、`/data/data-archive.zip`
- `/data/members/<id>.json`（議員 1 人の timeline。`/compare` が実行時に取る）、`/data/districts/zip/<3 桁>.json`
- 存在しない URL は 404 で本文に「ページが見つかりません」（S-06）。`/__not-found/index.html` を直接開くと 404

## How to get to it (user POV)

`/about` と `/coverage` からデータの持ち帰りと取得日時へ。404 は URL を打ち間違えたとき。

## Driving it with drive.mjs

```
node .claude/skills/verify/drive.mjs --origin $O --out $OUT not-found /no-such-page-xyz
bash .claude/skills/verify/spec-check.sh --origin $O S-04       # 鮮度の式（gh run の項目は本番の run を見る）
curl -s $O/data/meta.json | grep -o '"fetchedAt": *"[^"]*"'
```

## Gotchas

- vite preview と dev は未知の URL に `index.html` を 200 で返す。**status 404 を証明できるのは nginx（本番か CI の docker-web）だけ。** 手元では本文の定型文まで。
- `--mode dev` は `/data/*.json` を配らない（HTML が返る）。data/ を見るときは preview。
- `fetchedAt` は build 時点の `data/meta.json` の値。worktree の data/ が古いと本番より古く見える——`git log -1 -- data/meta.json` と並べる。
