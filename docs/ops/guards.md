# 守りの索引（事故 → それを防いでいるもの）

**「この事故は誰が防いでいるのか」を引くための索引です。**

## なぜこれがあるか

**2026-09-08 の 1 日で、PO が「守りが無い」と考えて実際には既にあったものが 6 件ありました**（#662）。
**6 件のうち `docs/` にあったのは 1 件だけで、残り 5 件はコードとテストの中**にありました。
実害も出ています——**#634 を起票し、既にある守りを二重に作りかけて同日中に取り下げ**ました。

`docs/WORKING_AGREEMENT.md` の各節はすべて「**どう作るか**」であって、
「**何がどこで守られているか**」ではありません。だから毎回 grep で探すことになり、
探す先は「自分が最初に思いついた場所」に偏りました。

## 使い方

**新しい守りを作る前に、まずここを引いてください。**
無ければ足す。**足したら、この表に行を足す**（下の「この索引は機械で検査されています」を読むこと）。

**ここに無いからといって「守りが無い」とは限りません。**
この索引は**下限**であって全数ではありません。無いと思ったら、
`packages/etl/test/` · `apps/web/app/**/*.test.*` · `deploy/test/` · `scripts/ci/test/` を
grep してから起票してください（**今日の 5 件はそこにありました**）。

## この索引は機械で検査されています

**一覧を手で書くだけだと、次に守りが増えたとき更新されず、
「索引に無い＝守りが無い」と読まれてかえって害になります**（それがこの索引を作った理由そのものです）。

`packages/etl/test/guards-inventory.test.ts` が、**この Markdown の表を実際に読んで**、
各行の `防いでいるもの` 欄に書かれたファイルが**実在すること**と、
そこに書いた**逐語の文字列が今もそのファイルにあること**を確かめます。

- **守りを消した／改名した → この表の行が指す先が消えるので落ちます。**
- **表の行だけ消して黙らせることはできません。** 行数の下限（`MIN_ROWS`）と、
  「この守りは絶対に索引から消えてはならない」という**核の集合**をテスト側に別に固定してあります。
- **書式**: `防いでいるもの` 欄は `` `パス` ``（バッククォートで囲んだリポジトリ相対パス）を
  1 つ以上含み、その直後の `` `…` `` は**そのファイルに逐語で存在する文字列**であること。
- **照合は単語境界です**（#667）。`resolveMember` と書いたら `resolveMemberX` では通りません
  （`includes` だった頃は通っていました）。**逐語の端が英数字・`_` のとき、その側に
  英数字・`_` が続かないこと**を求めます。`.txt` の先頭や `const SOURCE_HOST = ` の末尾のように
  端が識別子文字でない側には、境界を求めません。
- **セルの中に縦棒（`|`）を書かないでください。** 表を `|` で割って読んでいるので、
  セル内の縦棒は列を増やし、**その行の逐語のうち後ろのぶんが黙って検査から外れます。**
  落ちずに弱くなるので、この形は別のテストが名指しで落とします。

---

## 一次資料と記録の正しさ

| 事故 | 防いでいるもの |
|---|---|
| **喪失を運ぶデータ PR が、人が auto-merge を外し忘れた日に自分でマージされる**（個票に復元元が無い項目が在るので戻らない） | 門は `scripts/ci/etl-auto-merge-gate.sh` で、人が置く停止ファイル（`HOLD_FILE`）と `origin/main` の tip から消えた `data/` のファイル（`name-status`）を見て `exit 10` を返す。データ PR を作る 3 本（etl / districts / local-assemblies）はそれを先に通し、10 なら `--auto` を打たない: `.github/workflows/etl.yml` の `GATE_RC` と `auto-merge` の行。振る舞いは `scripts/ci/test/etl-auto-merge-gate.test.sh` の `t_deleted_file_withholds` と `t_clean_refresh_arms`（止める側と止めない側の両方）、配線は `packages/etl/test/workflow-auto-merge-gate.test.ts` の `autoMergeWorkflows`（#1227/#1229） |
| **議員の記録が、処理の不具合で消えたまま公開される**（「会派の態度（推定）」が 2026-09-27 に 1 人の 103 行、12-28 に 13 人の 1,339 行） | 上と同じ門 `scripts/ci/etl-auto-merge-gate.sh` が `data-row-loss.mjs` を呼び、議員 1 人 × 種類 × 回次の行数か、選挙区の表の行数が減っていれば止める（`LOSS_RC`）。会派の移籍と、一次資料から氏名が消えた議案は、公開データの中で確かめて通す。テストは `scripts/ci/test/etl-auto-merge-gate.test.sh` の `t_stance_loss_withholds` と `t_move_arms`。止めたことを知らせる配線のテストは `packages/etl/test/workflow-auto-merge-gate.test.ts` の `issueBody` |
| **県の名簿から消えた議員のページと過去の票が、公開データから消える**（2026-09〜12 に 4 人） | `packages/etl/src/local-former-members.ts` の `keepFormerMembers` が前回の公開データから元職として引き継ぐ。`packages/etl/src/local-assemblies.ts` の `writeLocalAssembly` は、公開済みの議員を含まないデータを書かずに止まる（`のページが消える`）。テストは `packages/etl/test/local-former-members.test.ts` |
| **改選の直後、県が名簿を直す前に、新しい議員の票が前の議員に付く**（票に姓しか書かない鳥取で、同じ姓の人が当選したとき） | `packages/etl/src/local-term.ts` の `rosterBehind` が、表決に並ぶ氏名から任期の替わり目を見つけ、名簿が前の任期のままなら `packages/etl/src/local-former-members.ts` の `keepFormerMembers` が新しい任期の票を誰にも付けない。テストは `packages/etl/test/local-former-members.test.ts` と `packages/etl/test/published-invariants.test.ts` |
| **改選で、前の議員のページや票が別の人のものになる**（高知の id は議席番号。誰のものか分からない昔の票が、同じ姓や氏名の新人に付く） | `packages/etl/src/local-member-identity.ts` の `identifyMembers` が公開済みの人と突き合わせ、別人には新しい id を付ける。同じ人か分からなければ、その県だけ書かずに止まる（`同じ人か分からない人が`）。`packages/etl/src/local-former-members.ts` の `keepFormerMembers` は、名簿に載る前の日の票を新しい人に付けない。テストは `packages/etl/test/local-former-members.test.ts` |
| 一次資料の URL がリンク切れになったまま気付かない | `packages/etl/src/fetch.ts` の `if (!res.ok) throw new` で ETL が落ち、`.github/workflows/etl.yml` の `Open failure Issue` が Issue を立てる |
| **議案のページの項目名が変わり、読めない欄が「空欄」として公開される**（2026-09 に参議院の委員会の結果の欄が「議決・継続結果」から「議決」に変わり、公開中だった「未了」が 3 か月消えていた） | `packages/etl/src/sources/sangiin-bills.ts` の `resultCell` と `packages/etl/src/sources/shugiin-bills.ts` の `parseShugiinBill` は、欄が無ければ `の欄がありません` で止まる。テストは `packages/etl/test/sangiin-bills.test.ts` と `packages/etl/test/shugiin-bills.test.ts` |
| **参議院の採決のページが読めず、飛ばしたまま誰も気づかない** | 公開のあとに `packages/etl/src/unread-rollcalls.ts` の `unreadRollCalls` が直近 5 回次の一覧と `data/` を照合し、`packages/etl/src/session-check-cli.ts` が件名と URL を出して赤にする。テストは `packages/etl/test/unread-rollcalls.test.ts` |
| **委員会の会議録の書き方が違い、出席した全員の役職が誰にも気づかれずに落ちる**（衆議院の連合審査会 3 件、254 行が載っていなかった） | `packages/etl/src/sources/kokkai-committee.ts` の `onUnknownLine` が知らない行を見つけ、公開のあとに `packages/etl/src/session-check-cli.ts` が会議名と URL を出して赤にする（`委員会の役職が欠けている`）。テストは `packages/etl/test/kokkai-committee.test.ts` |
| **質問主意書のページの項目名が変わり、提出者や答弁書の受領日が「空欄」として公開される** | `packages/etl/src/sources/shugiin-questions.ts` の `parseShugiinQuestion` と `packages/etl/src/sources/sangiin-questions.ts` の `parseSangiinQuestion` は、欄が無ければ `の欄がありません` で止まる。テストは `packages/etl/test/shugiin-questions.test.ts` と `packages/etl/test/sangiin-questions.test.ts` |
| 相手側の**一時的な**失敗（keep-alive の接続切断 `other side closed`・HTTP 500/502/503/504）で日次 ETL が 1 晩まるごと落ちる（#1340: 2026-11-11〜13 の 3 晩。例外に URL が無くどのページか分からなかった） | `packages/etl/src/fetch.ts` の `fetchWithRetry` が `FETCH_MAX_ATTEMPTS` 回まで試し、再試行のたびに stderr へ `fetch: retry` の 1 行を出す（黙って通さない）。404・他の 4xx は再試行しない。再試行し尽くした例外には `fetch failed after` に URL と試行回数が入る。テストは `packages/etl/test/fetch-retry.test.ts`（fetch と sleep を `setFetchDepsForTest` で差し替え、実ネットワークに出ない。再試行回数を 0 にする変異で 16 件中 8 件が落ちる） |
| **国会会議録検索システムが止まり、関係のない採決・議案の更新まで止まる。または、途中まで取れた会議録が前回の分と混ざる**（2026-12-31 に 2 回続けて止まった） | `packages/etl/src/kokkai.ts` の `loadKokkai` が、会議録の記録だけを丸ごと前回の分に戻し、出典の取得日時も前回のままにする。前回の分が無い回次では `引き継げる前回の会議録の記録が無いので公開しない` で止まる。公開のあとに `packages/etl/src/session-check-cli.ts` の `staleKokkaiSince` が赤にする。テストは `packages/etl/test/kokkai-outage.test.ts` と `packages/etl/test/kokkai-outage-run.test.ts`、画面の日時は `apps/web/app/routes/kokkai-outage.test.tsx` |
| ETL が回らない月の間にリンクが死ぬ（地方は月1回） | `scripts/ci/link-check.sh`（`LINK_CHECK_UA` で名乗り、`2回とも落ちたものだけ` を報告）を `.github/workflows/link-check.yml` が週1（`Link check (weekly)`）で回し、リンク切れとサイトの停止を別の Issue で知らせる（#1297）。テストは `scripts/ci/test/link-check.test.sh`（#646） |
| 別人の記録を出す（表決 PDF の氏名 → 名簿） | `packages/etl/src/sources/local/name-match.ts` は候補が 2 人以上なら `return { memberId: "", candidates: [] }` で**選ばない**（#569）。テストは `packages/etl/test/local-name-match.test.ts` |
| **列がずれて全議員の賛否が入れ替わる**（合計は変わらないので数の検算では気づけない） | 順序敏感なアサーションを置く。`packages/etl/test/kochi-votes-pdf.test.ts` の `parseVotePdf: どの議員がどう投じたか（ゴールデン）。列がずれたら落ちる`、`packages/etl/test/shimane-votes-pdf.test.ts` の `assert.equal(pdf.members[21], "山根成二");`（Sprint 12・#225/#226） |
| **ETL が落ちたときに「どの県が」「どのセル値で」が分からない**（メッセージが痩せても例外は飛ぶので気づけない） | `packages/etl/test/local-legend-error-message.test.ts` の `assertMentions` が 7 県 × 2 層の 13 か所で `label` と `raw` と凡例が含まれることを見る（#679。直す前は同じ変異 25 件すべてが素通り、直した後は 26 件すべて捕まえる） |
| **調査結果の取り違え**（県 A と県 B の値を入れ替えても合計が合う） | 集計だけでなく県別を名指しする。`apps/web/app/lib/assemblies.test.ts` の `expect(disclosureFor("pref-17")).toMatchObject({ label: "石川", status: "会派別" });`（#670。石川⇄長野を入れ替える変異で **1 failed / 20 passed**、合計を見るテストは通ったまま） |
| 別人の記録を出す（国会の表決・発言・議案 → 名簿） | `packages/etl/src/match-votes.ts` の `resolveMember` は `if (candidates.length === 1) return candidates[0];` の 1 人に絞れたときだけ返し、絞れなければ undefined（`在職未確認の候補は「候補ですらない」ものとして扱う`）。発言も同じ関数を通る（`packages/etl/src/match-speeches.ts` の `resolveMember(index, s.speakerText, s.group`）。会派の無い議案ページは `packages/etl/src/match-bills.ts` の `同姓同名は絞れず unmatched に載せる（推測しない）`（#3/#24/#230） |
| 任期外・在職未確認の議員に記録が付く | `packages/etl/src/match-votes.ts` の `tenureVerified`（(a) `rosterCovers` = 名簿がその回次を覆う／(b) `tenureCarriedOver` = 前の回次の名簿＋任期満了日。どちらでもなければ候補にしない）。テストは `packages/etl/test/match-votes.test.ts` の `在職を確認できない候補は同姓同名の絞り込みからも外れる`（#230） |
| **別の任期の議会の名簿を、その採決に当てる**（地方。`--sessions` を広げて任期をまたぐと起きる） | `packages/etl/src/local-assemblies.ts` の `rosterWindowOf` と `LOCAL_TERM_DAYS`（**地方自治法 93 条 1 項の 4 年 = 1,461 日**。`rosterAsOf` からそれより遠い採決は**間に必ず選挙がある**ので違反にする。改選のあとは前の名簿の人が元職で残るので、古い側は `oldestRosterOn` が返す、手元のいちばん古い名簿の日から測る。新しい側は、名簿の人に 1 票でも付けた採決だけで測る）。テストは `packages/etl/test/local-roster-window.test.ts` の `1 任期の違反を 1 件も出さない`。**地方の名簿は掲載日しか持たず任期が無い**ので、国会側の在職確認（上の行）に当たる検査は書けない——**「窓がどれだけ開いているか」までしか言えない**。**実測 2026-09-20: 7 議会が `rosterAsOf` より後にはみ出し、最大は鳥取 1,156 日（残り 305 日）**（#928） |
| **一般選挙の境をまたいで、票が今の名簿に黙って寄る**（地方。**再選した本人でも同姓同名の別人でも出力が 1 バイトも違わない**。#569 の重いほう） | `packages/etl/src/local-assemblies.ts` の `sessionRosterCoverageOf` が **11 県すべてが通る 1 か所**で会期ごとに数え、`meta.json` の `sessionRosterCoverage` に出す（#951）。**`seatsChanged: Math.min(Math.max(0, rosterSize - s.seen.size), s.unmatched.size)`**——「名簿に居るのにこの会期に居ない人」と「この会期に居るのに名簿に無い氏名」が**同時にある分だけ**席の持ち主が変わっている、という事実だけを言う。**誰が誰に替わったかは書かない**（推定）。**止めない**——止めると #901 が進まなくなるので、`SEATS_CHANGED_FLAG`（10）以上を `/coverage` で名指しするだけ。**既存の 4 つの守りは全部黙る**（#928 は境の直前なら 1 任期の内側／`unmatched` は寄ってしまうので出ない／`lossyNameMatches` は字が落ちていない／`sourceConflict` は食い違っていない）。テストは `packages/etl/test/local-session-roster-coverage.test.ts` と `apps/web/app/routes/session-roster-coverage-published.test.tsx`。**実測 2026-12-29: 16 議会 195 会期で `seatsChanged` の最大は 5（滋賀）、10 以上は 0 件**（#951）。**ただし「印 0 件」は「境が無い」ではない**——**#990 が 11 県の境を測り直したところ、測れた 8 県のうち 2 県（秋田 9・佐賀 4）の境がこの線の下にある。** **線は止める道具ではなく記録である**（`SEATS_CHANGED_FLAG` の docblock） |
| 院を移った議員の 2 行のうち、会派の違う別人が正しい候補を押しのける | `packages/etl/src/match-votes.ts` の `if (byGroup.length < 2) return undefined;` — **会派（名簿の事実）で絞ってから (a)/(b) の別（推論）を使う**順序。テストは `packages/etl/test/match-votes.test.ts` の `会派が違う同姓同名は、(a) の優先より会派で絞るほうが先` と `会派が分からない経路では (a) を決め手にしない`（#320/#230） |
| 名寄せできなかった氏名が黙って消える | `packages/etl/src/unmatched.ts` の `writeUnmatched`（`shardUnmatched` は回次で引けない行を `1行も落とさない` で rest に残す）。空の memberId を持つ票が未突合に載っていなければ `packages/etl/src/dataset.ts` が `has empty memberId but is not listed in unmatched.json` で ETL を止める（#219） |
| 会派の態度が本人の投票として出る（国会側の実装） | `packages/etl/src/aggregate.ts` が衆院の会派態度を `estimated: true` の stance 行にし、`packages/etl/src/dataset.ts` が `stance row must have estimated: true` で型どおりかを検査する。テストは `packages/etl/test/aggregate.test.ts` の `記録するのは会派名であって本人ではない`（#72/#238） |
| 衆議院の記名投票の氏名を読み落とす・賛否を取り違える・別の院の議員に付ける | `packages/etl/src/sources/shugiin-votes.ts` が、議長の報告した可・否の数と氏名の数、記名投票の宣言の数と氏名の一覧の数を突き合わせ、合わなければその会議録の採決を載せず、公開のあとに `packages/etl/src/session-check-cli.ts` が URL を出して赤にする。公開の直前に `packages/etl/src/link-shugiin-votes.ts` の `rollCallHouseViolations` が、票の数・院・出典をもう一度確かめる。テストは `packages/etl/test/shugiin-votes.test.ts` の `読めない・数が合わない会議録は読まない` |
| 内閣総理大臣の指名の投票先を取り違える・氏名を読み落とす・公開済みの投票が黙って消える | `packages/etl/src/nominations.ts` の `tallyMismatch` が、公表の得票と氏名の数を候補者ごとに突き合わせ、合わない投票は載せない。`packages/etl/src/session-check-cli.ts` が公開のあとに赤にする。公開済みの投票か、本人と結び付いた票が減れば `packages/etl/src/cli.ts` が `lostNominations` で ETL を止める。テストは `packages/etl/test/nominations.test.ts` の `衆院: 数の合わない会議録、読み落としのある会議録は読まない` |
| 名簿に無い会派で同姓同名を分けたつもりになる | `packages/etl/src/group-history.ts` の `groupAt`（`会派移動の時期を推定することはしない`）。食い違いは `packages/etl/src/match-votes.ts` の `groupMismatch` に残す（#24） |
| 氏名が PDF の文字層で 1 文字落ちる | `packages/etl/src/sources/local/name-match.ts` の `matchBySubsequence`（部分列一致）。BMP 外の `𠮷` と康熙部首 `⾧` は `ITAIJI` 表で寄せる（#617/#648） |
| **一次資料どうしが氏名で食い違う**（同じ議員が別の漢字で載る。佐賀 `猪村理恵子` U+7406 / `猪村利恵子` U+5229） | `packages/etl/src/sources/local/name-match.ts` の `localNameKey` は別字を畳まないので、どちらかに寄らず未突合に落ちる。**食い違いだと分かる形で落とす**のは同じファイルの `conflictingRosterNames`（名簿と1文字違いを名指しするだけで寄せない）と `sourceConflict`。運用者に見せるのは `packages/etl/src/local-assemblies.ts` の `describeUnmatched`（`do NOT pick one`）。テストは `packages/etl/test/local-name-source-conflict.test.ts` の `1 文字違いは同一人物の根拠にならない（本番名簿に現職どうしの組が 3 組ある）`（#711/#670/#569） |
| **PDF の文字層から字が落ちたまま、それでも本人に寄って、誰も気づかない** | `packages/etl/src/local-assemblies.ts` の `lossyNameMatchesOf` が **11 県すべてが通る 1 か所**で数え、`meta.json` の `lossyNameMatches` に出す（#778。#750 が青森に置いたものを共通層へ移した）。判定は `packages/etl/src/sources/local/name-match.ts` の `isLossyName`（**キーが違うのではなく、部分列で短い**＝字が落ちた。「キーが違う」だと鳥取の 35 人全員が鳴る）。**票は本人に付けたまま残す**（寄せ方は変えない）。**鳥取だけは鳴らせない**——PDF が姓だけなので、名の側の欠落は見えない。テストは `packages/etl/test/local-lossy-name-matches.test.ts`（本番 58,057 票を数えると奈良に 2 件。**公表した `meta.json` が票と食い違っていないことも見る**） |
| **名簿の HTML 自体を読み違えて、氏名が短くなったまま本番に出る** | `packages/etl/src/local-assemblies.ts` の `kanaNameRatioExceeds`（かな長と氏名長の検算。#632）。`packages/etl/src/dataset.ts` が `members/index.json` にも掛ける。**見るのは名簿の行だけで、PDF 側の欠落は拾えない**（氏名もかなも同じ HTML の同じ行から来るので「独立した2つの値」ではない。#771）。**鳴るのは氏名が 2 文字前後のときだけ**（1 文字欠落 4,554 通り中 19 通り = 0.42%、2026-09-13 実測）。テストは `packages/etl/test/kana-ratio-provenance.test.ts` |
| 氏名正規化の規則が県ごとに勝手に分岐する | `packages/etl/test/name-normalization-table.test.ts` が `normalizeName` と `localNameKey` の畳み方を表として固定する（#581/#636） |
| 会派の記録を本人の記録として見せる | `apps/web/app/routes/member-tabs.test.tsx` が `所属会派の記録（推定）本人の投票ではありません` を固定する（#238） |
| 議員ページの出典が「実際に使っていない source」を含む | `apps/web/app/lib/member-sources.test.ts`（`allowlist（出るべき集合と完全一致）` で固定。#339） |
| 出力の並び順が実行環境のロケールで変わる | `packages/etl/test/stable-order.test.ts`（`localeCompare` を使わせない。#244 の CI 失敗の回帰） |

## 出典（すべての記録に一次資料リンク）

**`docs/WORKING_AGREEMENT.md` の「原則（プロダクト）」——全行に一次資料リンク——を機械で守っている場所。**

| 事故 | 防いでいるもの |
|---|---|
| 許可していないドメインの URL を出典として出す（国会） | `packages/etl/src/dataset.ts` の `const SOURCE_HOST = ` が許可ホストを衆参・NDL に限り、外れると `sourceUrl host not allowed`。テストは `packages/etl/test/dataset.test.ts` の `sourceUrl が衆参・NDL 以外のドメインなら違反`（#4） |
| 出典がその議会のドメイン外になる（地方は議会ごとに違う） | `packages/etl/src/local-assemblies.ts` は議会ごとの許可ホストを名簿の URL から取り、外れると `sourceUrl host not allowed for` と `(expected ${host})` を出す。https でなければ `sourceUrl missing or not https`（#157） |
| 記録の種別と出典ページの種類がずれる（発言に議案ページが付く等） | `packages/etl/src/dataset.ts` の `SPEECH_SOURCE` / `ATTENDANCE_SOURCE`（会議録）・`BILL_SOURCE`（参院 議案詳細）・`KEIKA_SOURCE`（衆院 経過ページ）。テストは `packages/etl/test/dataset.test.ts` の `speech 行の sourceUrl が会議録（kokkai.ndl.go.jp/txt/）でなければ違反`（#242） |
| 質問主意書の答弁 URL だけ許可ホストの検査から漏れる | `packages/etl/src/dataset.ts` の `question answerUrl host not allowed`（キー名が sourceUrl ではないので全レコード共通の検査が掛からず、個別に許可ホストを掛けている。#106） |
| 画面から出典行そのものが消える | `apps/web/app/components/SourceLine.tsx`（`出典と取得日時。すべての記録はこの行を持つ。`）。リンクと取得日時が出ることは `apps/web/app/components/SourceLine.test.tsx` の `出典リンクと取得日時を出す` |

## テスト・検査そのものが死ぬ

| 事故 | 防いでいるもの |
|---|---|
| `deploy/test/*.test.sh` が消えて無言で緑になる | `packages/etl/test/deploy-test-inventory.test.ts` の `INVENTORY` と `EXPECTED_COUNT`（別パッケージ・別ランナーから数える。#513/#526） |
| 残り 3 つの glob（web/etl/scripts-ci）でテストが消えて無言で緑になる | `packages/etl/test/test-file-inventory.test.ts` の `WEB_TEST_FILES_MIN` / `ETL_TEST_FILES_MIN` / `CI_TEST_FILES_MIN`（#533） |
| テストが `exit 0` に差し替えられて素通りする | `packages/etl/test/deploy-test-inventory.test.ts` の `GATES` と `minAssertions`（コメント化して黙らせる道を塞ぐ。#526） |
| 検査器そのものが壊れて緑のまま（検査器自身のテストが無い） | `apps/web/app/test-tools/value-imports.test.ts`（`検査そのものを検査する。`。#451）／`deploy/test/nginx-headers-probe-safety.test.sh`（門に悪い location を食わせる。#642） |
| テスト間でグローバルが漏れて隣のテストを壊す | `apps/web/app/test-tools/global-leak-guard.ts` の `installGlobalLeakGuard`。配線されているかは `apps/web/app/test-tools/global-leak-guard.e2e.test.ts` が別プロセスから見る（#512） |
| **「残りを列挙する」検査が、残りが 0 になった日に黙る**（空配列は何を filter しても空。#901 は 11 県を広げ終えた瞬間にこうなった） | `packages/etl/test/local-sessions-default.test.ts` の `measured と LOCAL_SOURCES の数`（残りではなく母数を見る。一覧の過不足・重複・綴り間違いも見る）と `packages/etl/test/local-cli-sessions.test.ts` の `見ていない議会がある`（11 議会すべてを CLI 経由で通す。**それまで 7 議会しか通っておらず、奈良・高知・佐賀・秋田は一度も通っていなかった**）。**母数の主張を外すと、検査を恒真にしても 2060 pass / 0 fail で緑になる**（#985 で実測） |
| `set -o pipefail` + 早期終了する読み手で検査が確率的に偽になる | `deploy/test/pipefail-sigpipe.test.sh`（`set -o pipefail` と早期終了する読み手の組。シェルとワークフローの `run:` を `pipe-sinks.awk` が読む。#527 / #1282） |
| 掃除（`trap … EXIT` の `rm`）の終了コードがテスト結果を上書きし、全件緑が赤に・赤が緑に見える | `scripts/ci/test/trap-cleanup.test.sh`（`mkscript` で掃除の行を差し替えて両側を測る。#1244。CI の 33/37 が同じ形だった） |
| 同じ制約を分担する 2 つの数が別の行・別のファイルに在り、片方だけ動いて矛盾する（timeout と `seq` の上限 #1179、job 数の裸の数値 #1189、PV の日数が 5 か所 #1192。**同じファイル対で 2 度**） | 関係式を導出して assert する。`packages/etl/test/workflow-timeout.test.ts` の `ループ上限 × sleep 秒 ＋ 固定費 ≤ timeout-minutes × 60`、`deploy/test/monitor-health.test.sh` の `t_analytics_widening_the_window_hides_the_39_day_outage`（N を広げる変異 3 → 30 は旧テスト 22 件が全部緑だった）と `t_analytics_days_default_matches_the_docs`（health.sh の既定を docs 2 か所と突き合わせる） |
| 確認手段の無い仕様の行や、コマンドの無いブロックを「緑」に数える | `.claude/skills/verify/spec-check.sh` の `none`（ブロックに行が無い）は `fail` と同じく exit 1（`[ $fail = 0 ] && [ $none = 0 ]`）。表の散文ではなく ```factory ブロックだけを流す |

## CI とリポジトリの運用

| 事故 | 防いでいるもの |
|---|---|
| VPS の中の監視が失敗しても・止まっても・古いままでも、誰にも届かない（閲覧数の集計が約 4 か月空だった。#1196） | `deploy/monitor/health.sh` の `publish_status` が結果を公開 URL に置き、`deploy/monitor/vps-status.sh` が外から読む。`deploy/test/monitor-probe.test.sh` の `t_vps_is_wired_and_does_not_turn_the_run_red` が Issue までの経路を、`packages/etl/test/analytics-daily.test.ts` の `見張る health.sh も同じ checkout から入れ直す` が設置の経路を見る |
| `main` のブランチ保護が弱められる（差分に出ない） | `deploy/monitor/branch-protection.sh`（`required_status_checks` を API から読む）を `.github/workflows/branch-protection.yml` が回す。Issue の開閉は `deploy/monitor/branch-protection-report.sh`（#521/#540） |
| deploy の Environment の保護設定が黙って変わる（差分に出ない） | `deploy/monitor/environment-protection.sh` の `EXPECTED_RULES` を `.github/workflows/environment-protection.yml` が回す。Issue の開閉は `deploy/monitor/environment-protection-report.sh`（#659/#661） |
| 必須チェックと実在する job の対応が崩れる | `packages/etl/test/branch-protection-jobs.test.ts` の `REQUIRED_CHECKS`（#541/#601） |
| **1 つの check-run 名に「通してよい赤」と「通してはいけない赤」が同居し、`--allow-nonrequired-red` が両方を通す** | `packages/etl/test/branch-protection-jobs.test.ts` の `#1162` の検査が、**`merge-when-green.sh` の `NONREQUIRED_CHECKS` に在る job 名**の `ci.yml` 本文に、既定モード（#536）や `--data-freshness`（#1156）の起動が混ざっていないかを見る。`ci.yml` 側からは `scripts/ci/test/stale-base.test.sh` の `t_1162_two_modes_live_in_different_jobs` が、2 つのモードが別の job に在ることを見る（#1162。**変異で両方向を確かめた**: 穴に戻すと po 5/147・ts 1/10 が落ち、job 名を 1 つに戻すと ts 4/10・bash 1/41 が落ちる） |
| ワークフローが無限ループで既定の 6 時間走る | `packages/etl/test/workflow-timeout.test.ts` が `timeout-minutes` を全 job に要求する（#556/#574） |
| **議案の個票（`data/bills/{session}/{id}.json`）から項目だけが消える**（**ファイル数は 1,941 → 1,941 で動かず、`bills/by-session.json` も `counts` も全部一致するので、件数の検査では原理的に見えない**。`validateDataset` も通る——省略可能な項目の不在は契約違反ではない） | `packages/etl/src/sessions.ts` の `lostBillFields` が同じ議案 id から項目が消えていないかを見る。日次の経路では `packages/etl/src/cli.ts` が前回出力（`carried.bills`）を基点に `writeDataset` の前で `process.exit(1)` する（`lostDecisions`（#1206）と同じ型）。**その経路が本当に止まることは `packages/etl/test/bills-field-loss-run.test.ts` の `breakMerge` が、取得を全部塞いだ cli を子プロセスで走らせて見る**（`215-衆法-1` の実物を題材に、第221回の空のページを `addShugiinBillPage` の代わりに後勝ちで重ねる）。**この e2e が無いと、歯止めの呼び出しを `const lost = []` にしても etl 2,523 件が全部緑だった**（PO 実測 2026-10-10）。公開中のデータそのものは `packages/etl/test/bills-detail-field-presence.test.ts` の `billFieldProblems` が、議案の種別・審議状況から決まる項目を 1 件ずつ、残りを提出回次ごとの下限で見る（件数を「ちょうど」で固定しないので、会期中に議案が増えても赤くならない。#1643）。同じファイルが、次の回次の議案を足した状態でどの項目を消しても落ちることを毎回確かめる。**基点を 2 つ持つ理由**: 前者だけだと、前回出力が既に壊れていると「前回も無かった」で永久に緑になる（#1266）。**変異**: 歯止めの呼び出しを「const lost = []」にすると e2e が **2/3 fail**、基点を今回の出力そのものに差し替えても **2/3 fail**、この歯止めの exit だけ消しても **2/3 fail**、逆向きに重ね方を後勝ちに戻すと **1/3 fail**（偽陽性を見る 1 本目が落ちる） |
| **議員の個票（`data/members/{id}.json`）から本名（`legalName`）などの項目だけが消える**（人数も timeline の件数も変わらず、`validateDataset` も通る） | `packages/etl/src/sessions.ts` の `lostMemberFields` が、同じ議員 id から項目が消えていないかを前回出力と比べる。出典が記載をやめた項目だけは、確認した URL と一緒に `CONFIRMED_WITHDRAWN` に足して通す。日次の経路では `packages/etl/src/cli.ts` が `writeDataset` の前で止める。その経路が本当に止まることは `packages/etl/test/members-field-loss-run.test.ts` が、取得を塞いだ cli を子プロセスで走らせて見る（#1283） |
| 古い `main` から切った枝が、main が得た行を黙って消す | `scripts/ci/stale-base.sh`（`merge-base` より後に main が得た行が枝に無いかを見る）。テストは `scripts/ci/test/stale-base.test.sh`（#536） |
| **push される前に rebase された枝が、main の行を黙って消す**（`merge-base` が既に main の先端なので上の検査は `ok` と言う） | `scripts/ci/stale-base.sh` の `--net-deletions` モード（ファイルが残ったまま base の行が差し引きで減っていないかを見る）。テストは `scripts/ci/test/stale-base.test.sh` の `t_net_deletions_catches_a_rebased_branch_that_dropped_the_bases_lines`。**直近 60 PR で 4 件に火が点き、うち 2 件が実地の事故**（#832 は 3 ファイル 286 行、#761 は 2 ファイル 33 行。残る 2 件 #740 / #794 は手で読んで意図した置き換え・移設だった）。**証拠ではなく合図なので、意図した削除なら PR 本文に理由を書く**（#836） |
| 秘密・サーバー情報がリポジトリに入る | `scripts/ci/forbidden-patterns.sh`（`private-key` / `github-token` / `aws-key` / `env-file` / `ip-address` / `forbidden`。#133） |
| 破壊的な git（`reset --hard` 等）を scripts に書いて未コミットの作業を消す | `scripts/ci/forbidden-patterns.sh` の `destructive-git` 規則（#542/#557/#1123）。退避は `scripts/dev/mutate.sh` の `mutate.sh run` を使う。**この規則が見るのはシェルスクリプトと CI 設定だけ（実測 125 本。追跡 10,430 本の全部ではない）で、語の列挙も不完全である**——動的に見る側とどう補い合うかは下の「破壊的な git を見る 2 枚」 |
| 到達しない枝に書かれた破壊的な git が、静的・動的の両方のゲートを素通りする | `scripts/po/test/worktree-audit.test.sh` の `assert_git_calls_read_only` が**実行された呼び出し**を allowlist で見て、`scripts/ci/forbidden-patterns.sh` の `DESTRUCTIVE_GIT_SWEEP_RE` が**書かれた行**を静的に見る。**2 枚の不完全さの向きが逆**（#1089/#1115/#1123。`git rm -r --cached .` が両方を素通りしていた。実測） |
| 利用者本人の個人アドレスが追跡ファイルに入る | `scripts/ci/forbidden-patterns.sh` の `personal-address` 規則（#1111。2026-09-28 に 3 本の PR が計 7 行を入れかけ、3 回ともレビュアーだけが見つけた）。架空アドレスの綴りは `packages/etl/test/fake-addresses.ts` の `FAKE_ADDRESSES` を使う |
| 変異が「当たりはしたが、狙った箇所ではない」まま測って偽の数字を出す | `scripts/dev/mutate.sh` が当てた差分を毎回標準エラーに出す（何行・どの行）。宣言して止めたいときは `--expect`（違えば exit 5 でコマンドを走らせない。ただし「その文字列が在るか」しか見ないので、止める力は宣言した分だけ——全件に効くのは差分のほう）、式を書きたくないときは `--from` / `--to` の逐語置換。`scripts/dev/test/mutate.test.sh` が両側を測る（#1114。md5 は「変わったか」しか見ないので、`$` がシェルに食われて式が化けても通る——**少なくとも 6 回・4 人以上が踏んだ**（#1100 / #1115 の 2 回 / #1122 / #1124 の 2 回。2026-09-30 時点の記録。**同一の担当者が別 PBI で 2 回踏んだ疑いも在るが確かめていない**）） |
| 高深刻度の脆弱性を無期限に放置する | `scripts/ci/audit.sh`（`audit-ignore.txt` の例外は必ず期限付き）と `scripts/ci/audit-ignore.txt`（#133）。main は `scripts/ci/audit-report.sh` が毎日見て Issue にする |
| 依存部品に脆弱性が公表されただけで、毎朝のデータが公開されなくなる | `scripts/ci/audit-pr.sh`（data/ の .json だけを変える PR では、必須の検査 audit を赤にしない。main と比べられないときは `差分を取れない` などの理由を出して赤のまま）。テストは `scripts/ci/test/audit-pr.test.sh` |
| shellcheck の対象・版が CI と手元でずれる | `scripts/ci/shellcheck.sh`（`--list` の対象と `--pinned-version` の固定版が 1 か所。#154/#552） |
| ビルド成果物がリポジトリに入る | `apps/web/app/lib/repo-hygiene.test.ts`（`check-ignore` で判定。文字列一致ではなく git の判定） |
| 測定の作業ゴミが git status に残り、マージ済み worktree が消えず、守りが毎回鳴って本物の取りこぼしと見分けられなくなる | 置き場所は 1 つに決めてある。`apps/web/app/lib/repo-hygiene.test.ts` が check-ignore で両側を測る——`.measure/` が無視されること、および `成果物を黙って捨てない`（名前が似ているだけのものと data/ 配下）が無視されないこと。`scripts/po/worktree-sweep.sh` は `未追跡（?? ）の作業ディレクトリ` だけを守り 1 から外す（#787/#769/#726） |
| 相手のサーバーから取得したキャッシュを worktree ごと黙って捨て、次に再取得をかける | `scripts/po/worktree-sweep.sh` が消す直前に `取得したものが入っていれば、次に再取得が要ります` と捨てる本数を出す（`.measure/` が無いツリーでは黙る——毎回鳴ると見なくなる）。`scripts/po/test/worktree-sweep.test.sh` が両側を測る（#787。PO が #769 の 32MB を確かめて分かった: 群馬から取得した賛否 PDF 110 本のキャッシュだった） |
| 本番のコードが「最後のリリース」から外れる | `scripts/ci/released-ref.sh`（`resolve` / `overlay`。#134） |
| GITHUB_TOKEN で読めない監視の受け皿が揃っていない（受け皿の無い監視が鳴っても、運営者に打つ手順が存在しない。#1212） | 受け皿は 2 件とも `scripts/human-tasks.sh` の `BRANCH_PROTECTION_TOKEN` と `SECURITY_ALERTS_TOKEN`。2 件が同じ形（usage・環境変数・標準入力・非漏洩）であることを `scripts/ci/test/human-tasks.test.sh` の `t_both_tokens_have_the_same_shape` が機械で突き合わせる。読む側は `deploy/monitor/branch-protection.sh` と `deploy/monitor/security-alerts.sh`（3 件目のボード（Projects v2）は、監視そのものを 2026-12-08 に止めた。運営者の決定で factory はボードを使わない） |
| 検証や待ち合わせでプロセスを**名前**で待つ・殺す（`pgrep -f X` が自分の待機ループに当たる——2 回踏んだ。別の worktree の dev server を巻き込む） | `.claude/skills/verify/launch.sh` は応答（`until ready`）で待ち、自分が起こしたプロセスグループだけに `kill -TERM -- "-$pid"` を送る。`.claude/skills/verify/doctor.sh` は port の持ち主を自分のグループと突き合わせる（`の持ち主は自分のグループ`） |
| スプリント文書が「次に持ち越すもの」を落とし、次の計画がゼロから始まる | `packages/etl/test/sprint-doc-shape.test.ts` の `REQUIRED_SECTIONS` と `FIRST_ENFORCED_SPRINT`。雛形は `docs/sprints/TEMPLATE.md` の `次に持ち越すもの`（#682。3 回中 2 回落とした） |

### 破壊的な git を見る 2 枚（#1123）

**2 枚あるのは二重管理ではありません。不完全さの向きが逆なので、補い合っています。**

**この節に Markdown の表を書かないでください**（この文書の表は「事故 / 防いでいるもの」の
2 列だけを機械が読みます。3 列の表を足すと `packages/etl/test/guards-inventory.test.ts` が
**5 列に割れている**と言って落ちます——実測で踏みました）。**以下はコードブロックです。**

```
                    語の集合                      見る場所
静的                denylist なので不完全         シェルスクリプト（.sh）と
  forbidden-        （列挙に無い形は素通りする）    CI 設定（scripts/ deploy/ .github/）
  patterns.sh の                                 の全行。**追跡 10,430 本の全部ではない**
  destructive-git                                （実測 125 本。母数を出力に書く）

動的                実行された呼び出しについては   その筋書きで実際に
  worktree-         完全（列挙に無い形は           実行された呼び出しだけ
  audit.test.sh の  サブコマンドが何であれ落ちる） （到達しない枝は見えない）
  allowlist
```

**両方の隙間に落ちる形**（これが #1123 の事実です。`origin/main` で実測しました）:

```
到達しない枝に、静的な列挙に無い語を書く
  例: worktree-audit.sh の unreadable 枝（テストが到達しない）に  git rm -r --cached .
  → 動的は「実行されていない」ので見えない   passed: 21  failed: 0
  → 静的は rm という語を持っていなかった     forbidden-patterns: clean
  （候補 25 形で当たったのは 5 形だけだった: reset --hard / clean / checkout --force /
    restore / stash。残る 20 形は素通りした）
```

**#1123 で静的側に `rm` / `worktree remove` / `update-ref -d` / `branch -D` を足しました。**
**しかし静的側は denylist のままなので、「これで全部」ではありません**
（塞げていない形は規則の下に列挙してあります）。**次に穴を探すときは、
上の図の「右下」——到達しない枝——に、左上の列挙に無い語を置いてみてください。**

**逆向きの誤読にも注意してください**（#1115 のレビュー指摘）:
**allowlist が「これで全部」と言えるのは、サブコマンドの集合についてだけ**です。
**到達する枝の集合については言えません。**

## 配信（nginx / VPS）

| 事故 | 防いでいるもの |
|---|---|
| プローブ生成が docroot の外に出る | 入口 `deploy/test/nginx-headers.test.sh` の `location_shape_ok`、出口 `assert_confined`、実体 `assert_no_symlink_ancestor`。門が働くことは `deploy/test/nginx-headers-gate-behavior.test.sh`（#505/#580/#642/#652） |
| セキュリティヘッダが `add_header` の非継承で消える | `deploy/test/nginx-headers.test.sh`（`Permissions-Policy` を含め、本物の nginx を起動して実レスポンスを見る。#482） |
| 存在しない URL が 200 と SPA fallback を返す | `deploy/test/nginx-404.test.sh`（実 nginx で `try_files` の実ステータスを見る）＋ `packages/etl/test/deploy-docker.test.ts`（設定文字列側。#325） |
| 設定が壊れたまま `nginx -t && reload` が黙って成功扱いになる | `deploy/test/nginx-reload.test.sh` が全スクリプトに `reload_nginx()` を要求する（#133） |
| 運用ユーザー `giinops` から root に昇格できてしまう | `deploy/test/ops-user-setup.test.sh`（`NOPASSWD` の中身を allowlist で判定。#333） |
| 監視ログが無制限に肥る（共用 VPS） | `deploy/test/logrotate.test.sh`（`logrotate` 設定がこのプロジェクトのログだけを名指しする。#288） |
| 本番と staging で設定がずれる | `deploy/test/apply-all.test.sh`（`apply-all.sh` が 3 本を正しい引数・順で流す。#398/#141） |
| deploy 鍵が docroot の外に書ける | `packages/etl/test/workflow-deploy-concurrency.test.ts`（`rrsync` で固定。#308） |

## 画面（フォント・色・押しやすさ）

| 事故 | 防いでいるもの |
|---|---|
| 本番のフォントサブセットに議員名の字が無い | 日次の `.github/workflows/etl.yml` （`見出しのフォントに無い字が data/ に無いか`）が公開のあとに `apps/web/scripts/font-subset-check.ts` の `missingFromSubset` を流し、足りない字と氏名を出して赤にする（端末の書体で読めるので、公開は止めない）。一覧と実物の食い違いは `apps/web/app/lib/font-subset-coverage.test.ts`（`woff2Chars` で woff2 の cmap を実際に読む。`.txt` の主張を信じない。#477/#520） |
| 字形はあるのに、画面では空白に描かれる（「—」が 13px で消えていた） | `apps/web/app/styles/font-ink.browser.test.ts`（配信するフォントの全字を `--font-render-hinting=full` の Chromium で描き、1 画素も出ない字があれば落ちる） |
| サブセットを作る側と検査する側が同じ源を読み、源が痩せると両方黙る | `apps/web/app/lib/head-font-data-source.test.ts`（`readHeadFontDataSource` が痩せたら鳴る。自己参照の下限。#520） |
| CSS が無いウェイトを要求して合成 face が描かれる | `apps/web/app/styles/font-weight-match.test.ts`（`FONT_FAMILIES` が持つウェイトだけを CSS が要求する。#452/#454） |
| 生の色コードでダークテーマが壊れる | `apps/web/app/components/no-raw-colors.test.ts`（`tokens.css` の変数だけを使う） |
| 表紙の上の文字が WCAG AA（4.5:1）を割る | `apps/web/app/styles/contrast.test.ts` の `contrast` と `luminance`（#394） |
| 押せる範囲が 24×24 CSS px を割る | `apps/web/app/styles/target-size.test.ts`（`sizeOnlyHeight` と Spacing 例外。WCAG 2.2 の 2.5.8。#413） |
| データセット全体が全ページのチャンクに引きずり込まれる | `apps/web/app/lib/site.test.ts`（`import.meta.glob` を持つモジュールから定数を import しない。#406） |
| `~/` エイリアスがどの実行環境でも解決できない形で入る | `apps/web/app/test-tools/no-path-alias.test.ts`（tsconfig の `paths` に頼らせない。#500） |
| tsx で直に走るスクリプトが `import.meta.glob` に触って落ちる | `apps/web/app/test-tools/tsx-build-scripts.test.ts`（tsx から辿れる先が `import.meta.glob` に触らない） |
| 未知のパスがどのルートにも一致せず `<title>Loading...</title>` で止まる | `apps/web/app/routes.test.ts`（`catch-all` ルートが在ること。#325） |
