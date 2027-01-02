# 機能の地図（verify skill の索引）

利用者から見える機能を 1 つ 1 ファイル。各ファイルの H2 は `Sub-features` / `How to get to it (user POV)` / `Driving it with drive.mjs` / `Gotchas` の 4 つ。
証明は「便利な入口 1 つ」では不完全——この索引に在る入口を全部見る。

| ファイル | 機能 | 仕様の行 |
|---|---|---|
| [home.md](home.md) | トップ: 議員一覧・郵便番号 → 選挙区・議会一覧への入口 | S-05 |
| [members.md](members.md) | 議員一覧: 氏名・ふりがなの検索、議会・会派・選挙区の絞り込み | S-05 |
| [member-page.md](member-page.md) | 議員ページ: タブ（すべて・提出法案・採決・役職・発言）、付託委員会のチップ、一次資料リンク、会派の態度（推定） | S-01 S-02 S-07 S-08 S-13 |
| [rollcalls-and-assemblies.md](rollcalls-and-assemblies.md) | 国会の採決一覧と地方議会 11 県 | S-05 S-09 |
| [data-and-not-found.md](data-and-not-found.md) | `/data/*.json`（鮮度・ライセンス）と 404 | S-04 S-05 S-06 |

どの画面も、リンクで進んで「戻る」と、打った言葉・絞り込み・タブ・開いた続きと折りたたみ・位置が離れたときのまま（`apps/web/app/lib/kept.ts`。メモリーにだけ置くので、再読み込みすると消える）。見るときは、リンクを押して `history.back()` し、押した行が同じ高さにあるかまで確かめる。

起こし方・証拠の置き場・片付けは [../SKILL.md](../SKILL.md)。
