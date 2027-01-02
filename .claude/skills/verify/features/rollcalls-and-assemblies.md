# 国会の採決（`/rollcalls/`）と議会一覧（`/assemblies/`）

## Sub-features

- `/rollcalls/` 回次ごとの採決一覧（`ul.rollcalls-list` → `li.rollcalls-item` → `/rollcalls/<回次>/<id>`）、`/rollcalls/<回次>/`
- `/rollcalls/` の検索（`input[type=search]`）: 件名でさがす。そのまま含む件名が無ければ、2 字以上に区切った語をすべて含むものを出す（「国旗損壊罪」）。一致した「議員ごとの票が無い議案」は下の `.rollcalls-unrecorded` に出る（例: 「政治資金規正法」。`/data/bills/unrecorded.json` を打ったときに取る）。件名の法律の略称（「給特法」「AI法」）でも見つかり、その行に `.matched-law-name`「略称「給特法」（e-Gov法令検索）」が付く。名称が変わった法律は、旧名称といまの名称のどちらでも両方の改正案が出る（「非化石エネルギーへの転換」で、いまの名称と違う件名の省エネ法の改正案）
- 同じ検索で一致した地方議会の表決は、さらに下の「地方議会の表決」の欄に出る（例: 「再審法」「選択的夫婦別姓」。`/data/assemblies/rollcall-titles.json` を打ったときに取る）。行ごとに議会名があり、「議会」で 1 議会に絞れる
- 同じ検索で一致した質問主意書は、「地方議会の表決」の手前の「国会議員の質問」の欄（`#questions`）に出る（例: 「選択的夫婦別姓」「自衛隊」。`/data/questions/titles.json` を打ったときに取る）。検索欄のすぐ下の 1 行が、打つ前の案内、件数とその欄へのリンク、0 件、取得の失敗を書き分ける
- `/rollcalls/<回次>/<id>` 1 件の採決: 表紙の次に「会派ごとの人数」の表（`table.rollcall-groups`。数は下の一覧へのリンク `#side-<列>-<会派>`）、その下に議員の一覧（`.rollcall-vote`）を人数の少ない側から。全員が HTML に入っていて、隠す操作は無い。衆院は会議録に会派が無いので表は無く、議案情報の「会派の態度（推定）」を別の枠（`.rollcall-stance`）で出す。氏名の横に採決の日の選挙区、「選挙区でさがす」（`.rollcall-district select`）でその選挙区の票だけを出す。選んだ値は `?district=`
- `/nominations/<id>` 内閣総理大臣の指名の投票 1 回（`data/nominations.json` が在るときだけ）: 候補者ごとの票数、投票先ごとの議員、「選挙区でさがす」。`/rollcalls/` の「内閣総理大臣の指名」の欄と、議員ページの同じ名前の欄から行く。賛否ではないので判（賛成・反対）は出ない
- `/assemblies/` 国会と地方議会 11 県の一覧（`a[href^="/assemblies/pref-"]` が 11。S-09）、`/assemblies/<id>` と `/assemblies/<id>/rollcalls`（地方の表決。#791）。1 件のページは国会と同じ作りで、表の列は議会の記号の原文。会派の記載が無い佐賀と、会派名を一部の議員の欄にだけ書く秋田には、表が無い。`/assemblies/<id>` の議員は選挙区ごとに並び、JS なしで選挙区から議員に着けるのはここだけ（国会は `details` の中）

## How to get to it (user POV)

トップの「議会一覧」→ 議会 → その議会の表決。国会の採決はトップの直近の採決か `/rollcalls/`。

## Driving it with drive.mjs

```
node .claude/skills/verify/drive.mjs --origin $O --out $OUT page /rollcalls/
node .claude/skills/verify/drive.mjs --origin $O --out $OUT page /assemblies/
node .claude/skills/verify/drive.mjs --origin $O --out $OUT page /assemblies/pref-17/rollcalls
```

11 県の数は `page.txt` ではなく HTML で数える: `curl -s $O/assemblies/ | grep -o 'href="/assemblies/pref-[0-9]*' | sort -u | wc -l`（spec の S-09 と同じ式）。

## Gotchas

- 国会の `/rollcalls/<回次>/<id>` と地方の `/assemblies/<id>/rollcalls/<id>` は別 route。回次は数、地方の会期 id は数ではない（`docs/DATA_CONTRACT.md`「地方議会の採決の URL」）。
- 地方の表決の route は `data/assemblies/<id>/rollcalls/index.json` が 1 議会でも在るときだけ作られる。
