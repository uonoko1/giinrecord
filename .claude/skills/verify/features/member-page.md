# 議員ページ（`/members/<id>/`）

## Sub-features

- 表紙（氏名・所属・件数）とタブ `role=tab`（国会: すべて・採決・提出法案・質問主意書・委員会の役職・役職・発言。衆院は会派の態度。地方: すべて・表決）。既定は「すべて」（#361）。国会議員の「すべて」と「採決」の先頭に、内閣総理大臣の指名での投票先が出る（件数には入らない。何回分もある参議院は畳んであり、件名の検索で当たると開く）。衆議院の「すべて」では、指名より新しい本人の採決があれば、その日の分を指名の上にも出す
- 提出法案（衆議院は「提出・賛同法案」）タブの付託委員会チップ `.member-chip`（`role=group` `aria-label="付託委員会で絞り込む"`。#1377 / S-01）
- 会派が変わった国会議員は、表紙の「前の会派」から、下の `#group-history`（いつどの会派だったか）へ行ける。衆院は `groupChanges`、参院は国会ごとの `terms`
- 件名の検索（`input[type=search]`）。件名のある記録が 20 件を超える議員で、発言と役職のほかのタブに出る。規則は `/rollcalls/` と同じ。言葉はタブを変えても残り、0 件なら載せている期間と `/rollcalls` へのリンク（打った言葉を渡す）が出る
- 記録の各行に一次資料リンク（`#member-records a[href^='http']`。S-07）と取得日時
- 衆院議員の「会派の態度」は推定として別の見た目（`--est-*`。S-08）
- 役職タブに大臣・副大臣・政務官（`cabinetRole`、首相官邸へのリンク。S-02）。終わった内閣の役職は判が「在任」（S-11）
- スマホ幅 375px の表（S-13。2 列モードは CSS の `data-sp-keep`）

## How to get to it (user POV)

議員一覧の行を押すか、`/members/<id>/` を直接開く。タブを押すとその種類だけが時系列で並ぶ。

## Driving it with drive.mjs

```
node .claude/skills/verify/drive.mjs --origin $O --out $OUT member-tab h_957e477872 提出・賛同法案   # 古川 元久: 提出法案 22 件、S-01 の例
node .claude/skills/verify/drive.mjs --origin $O --out $OUT member-tab h_003da65041 役職       # S-02 の例
node .claude/skills/verify/drive.mjs --origin $O --out $OUT page /members/m_014002/              # 参院の例（S-07）
```

`result.json` に `selected`・`rowsInRecords`・`chips`・`sourceLinks`。375.png が S-13 の判断材料（件名が 1 行 10 字以上で読めるか）。

## Gotchas

- チップは `data/members/<id>.json` の `bill` 行に `referral` が在るときだけ出る。2026-12-07 の data/ では `h_957e477872` の referral は 0 件（ETL が夜に書く。S-01 の本番項目が `fail` のうちは `chips: 0` が正しい姿）。チップ 0 件は journey の失敗ではなく、S-01 未達の記録として `result.json` を残す。
- タブ名は `getByRole("tab", { name: /^提出法案/ })` の前方一致（ラベルの後ろに件数が付く）。衆議院は `/^提出・賛同法案/`。
- 表はプリレンダーの HTML に無い（既定タブが「すべて」）。S-13 の確認は HTML ではなく CSS（spec-check の S-13）か、このタブを押した 375.png。
- 地方議員（`pref-*` の id）はタブが「すべて・表決」の 2 つだけ。`提出法案` を押す journey は失敗する——id の種類を見る。
