# 議員一覧（`/members/`）

## Sub-features

- 氏名・ふりがな・ローマ字の検索（名→姓の順でもよい。`input[type=search].members-input`）。入力で `li.members-item` が減る
- 市区町村名の検索（同じ欄）。「世田谷区」と打つと、`section[aria-label=市区町村名の一致]` に選挙区と現職が出る。「東京都世田谷区上野毛1-2-3」のような住所は、先頭の市区町村名で同じ結果になる。同じ名前が複数あれば `button[aria-expanded]` が並び、選ぶと開く。対応表 `/data/districts/places.json` は打って初めて取りに行く（`--mode dev` では配られない）
- かな・ローマ字の市区町村名（「せたがやく」「setagaya」）も同じ結果になる。読みの表 `/data/districts/place-readings.json` は、かなかローマ字で氏名が見つからないとき（と、`places.json` の `alsoNames` にある語）に初めて取りに行く
- 議会・会派・選挙区の `select.members-select`。選ぶと URL に `?assembly=` 等が入り、リロードで復元される（#239）
- 各行は `/members/<id>` へのリンク（`a.members-item__link`）

## How to get to it (user POV)

`/members/` を開くか、トップの「議員一覧」。検索欄に「ふじかわ」と打つと該当者だけ残る。

## Driving it with drive.mjs

```
node .claude/skills/verify/drive.mjs --origin $O --out $OUT members-search ふじかわ
```

`before` → `after` の行数が `result.json` に残る。減らなければ hydration が効いていない（CSP が inline script を止めた 2026-08-24 の障害と同じ形。#194）。

## Gotchas

- 行が 0 件なら `data/members/index.json` が無い（ETL 前）か、route が作られていない（`apps/web/app/routes.ts` は index.json の有無で route を決める）。
- 議会の絞り込みと URL・`<title>` の一意性は `apps/web/scripts/browser-check.ts` の `membersFilterGoesToUrl` が CI で見ている。ここで重ねて書かない。
- 準備（hydration）が終わる前の操作が、終わったあとに反映されるかは `apps/web/app/lib/early-actions-check.ts` が CI で全部の欄とボタンについて見ている（`browser-check` から呼ぶ）。欄を足しても登録は要らない。
