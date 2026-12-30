# トップ（`/`）

## Sub-features

- 「議員一覧」「議会一覧」への入口（`a.entry__link`）
- 郵便番号 → 選挙区の議員（`ZipLookup`。`input.zip__input`、`button.zip__button`。JS 無しでは `/members` へのリンク）
- 直近の採決・収録の規模・一次資料の一覧

## How to get to it (user POV)

`/` を開く。郵便番号を 7 桁（ハイフン可）で入れて送信すると、その場に参院・衆院の選挙区と現職の氏名（`.zip__members a`、議員ページへ）、比例代表の議員一覧、都道府県議会（収録していなければその旨）が出る。選挙区名のリンク（`a.zip__district`）を押すと `/members?assembly=...&district=...` に移り、その選挙区の議員だけが並ぶ。見つからなければ `p.note[role=status]` に文が出る。

## Driving it with drive.mjs

```
node .claude/skills/verify/drive.mjs --origin $O --out $OUT page /
node .claude/skills/verify/drive.mjs --origin $O --out $OUT zip 100-0001
```

`zip` は選挙区リンクの数（`districts`）、最初のリンクを押して移った先（`landed`）と行数（`rows`）を `result.json` に残す。

## Gotchas

- 郵便番号の表は `data/districts/zip/<先頭 3 桁>.json` を実行時に取りに行く。`--mode dev` では `/data/*.json` が配られないので `zip` は preview か本番で。
- 存在しない郵便番号は行 0 件で正常。journey は「移って行が出る」を見るので、実在する番号（例 100-0001 千代田区）を使う。
