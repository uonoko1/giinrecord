# 議員レコード 仕様

利用者に見える達成状態と、それを本番 https://giinrecord.jp で確かめるコマンドを置く。
技術の正は README.md と docs/DATA_CONTRACT.md にあり、ここには書かない。

## 目的と、守らないと存在意義が消えるもの

国会議員と地方議員が公式記録の上で何をしたか（採決の賛否、提出法案、発言、役職、地方議会の表決）を、一次資料リンク付きでそのまま並べる。情報の非対称性を減らすことだけが目的。

次の 3 つを 1 つでも破ると、このサイトは存在する理由を失う。

- 評価しない。スコア、ランク、一致率、色による善悪を作らない。並べるだけ
- 全行に一次資料へのリンクと取得日時がある。一次資料の無い行は出さない。出さなかった件数は書く
- 事実と推定を分ける。参院の個人別投票と提出者・発言は事実、衆院の会派態度や在職確認の無い名寄せは推定として別の見た目で出す

推定で埋めない、架空の例を作らない、原文を言い換えない（委員会名を「分野」にしない）も同じ線上にある。

## 利用者と、利用者が達成したいこと

選挙の前後に、候補者を発言ではなく記録で見たい人。氏名、ふりがな、選挙区（郵便番号）から議員ページに着き、その人の採決・法案・発言・役職を一次資料で確かめて帰る。

二次的に、報道や研究のために data/ を CC BY 4.0 で持ち帰る人。

## 達成状態（これが仕様の本体）

各行は利用者に見えるもので書く。確認コマンドは本番に対して通ること。
「状態」の日付は最後に確かめた日。確認コマンドが書けない行は「確認手段なし」と明記して残す。

| id | 利用者に見える達成状態 | 確認コマンド（本番に対して通ること） | 状態 |
|---|---|---|---|
| S-01 | 議員の活動を分野で見られる。分野は一次資料に書かれた付託委員会の原文で、衆参両方。議員ページの提出法案を付託委員会で絞り込め（時系列は保つ）、各行に委員会名が出る。委員会名の無い議案は、一次資料に「審査省略」とある物はその語で、それ以外は区別して出し、黙って落とさない。参法は 9 割に付託委員会が無いので、無い姿も成立していること（#238 → #1133 → #1134。運営者の判断 2026-09-29: 分野は一次資料に記載がある場合だけ使い、推測しない。見せ方は絞り込み。#1134 で 2026-09-29 に決定、2026-10-07 の artifact https://claude.ai/code/artifact/94106037-d286-4d56-956c-ba51dc6ff957 では案 3「付託委員会で絞り込めるようにする（チップ）」。運営者が 2026-12-06 に再確認。チップの並び順と衆参の書き分けは未決で、件数順は評価に読まれるので採らない。データ側の前提が #1181） | `curl -s https://giinrecord.jp/members/h_957e477872/ \| grep -c 付託委員会` が 1 以上（古川 元久、提出法案 22 件すべてに付託の記録がある）。あわせて `curl -s https://giinrecord.jp/data/members/h_957e477872.json \| grep -c '"referral"'` が 1 以上 | 未（2026-12-06 実測、どちらも 0。data/bills には 1,660 件入っているが議員の個票にも画面にも届いていない） |
| S-02 | 現職の大臣・副大臣・政務官が議員ページの「役職」タブに、内閣の発足日と首相官邸名簿へのリンク付きで出る（#1152） | `curl -s https://giinrecord.jp/data/members/h_003da65041.json \| grep -c '"kind": "cabinetRole"'` が 1 以上。`curl -s https://giinrecord.jp/members/h_003da65041/ \| grep -c kantei.go.jp` が 1 以上 | 済（2026-11-08 に #1152 を閉じた。2026-12-06 再確認） |
| S-03 | 役職は 76 人 134 行の全員分が出ている（#1152 の受け入れ条件。1 人の確認ではなく母数） | 確認手段なし。`/data/members/index.json` は配信されておらず、/coverage に役職の人数・行数も無い | 未確認 |
| S-04 | データが毎日更新され、/coverage の「取得」日時が 48 時間以内 | `test $(( $(date +%s) - $(date -d "$(curl -s https://giinrecord.jp/data/meta.json \| grep -m1 -o '[0-9]\{4\}-[0-9T:.-]*Z')" +%s) )) -lt 172800` | 済（2026-12-07 実測。etl.yml の schedule run 47701250307 が success、data/refresh #1379 が auto-merge → deploy-data.yml 成功、本番 meta.json の取得は 2026-12-06T21:02Z。[monitor] #1364 と #1368 は自動 close。経過は #1374） |
| S-05 | 主要ページが開く。`/` `/members/` `/rollcalls/` `/assemblies/` `/coverage/` `/about/` `/data/meta.json` | `for p in / /members/ /rollcalls/ /assemblies/ /coverage/ /about/ /data/meta.json; do curl -s -o /dev/null -w "%{http_code} $p\n" https://giinrecord.jp$p; done` がすべて 200 | 済（2026-12-06） |
| S-06 | 存在しない URL は 404 で、定型文「ページが見つかりません」が本文に出る。`/__not-found/index.html` を直接開けない | `curl -s -o /dev/null -w '%{http_code}\n' https://giinrecord.jp/no-such-page-xyz` が 404、`curl -s https://giinrecord.jp/no-such-page-xyz \| grep -c ページが見つかりません` が 1 以上、`curl -s -o /dev/null -w '%{http_code}\n' https://giinrecord.jp/__not-found/index.html` が 404 | 済（2026-12-06。`/__not-found` 単体は 200 を返すが #654 の受け入れ条件の外） |
| S-07 | 議員ページの記録行すべてに一次資料リンクがある | 1 人ぶん: `curl -s https://giinrecord.jp/data/members/m_014002.json \| jq '[.timeline[] \| select(.sourceUrl \| not)] \| length'` が 0。全議員ぶんは確認手段なし（一覧 JSON が配信されていない） | 済（1 人ぶん。2026-12-06） |
| S-08 | 衆院議員のページで、会派の態度が「推定」として本人の記録と分けて出る | `curl -s https://giinrecord.jp/members/h_003da65041/ \| grep -c 会派の態度` が 1 以上 | 済（2026-12-06） |
| S-09 | 地方議会 11 県の表決が、議会ページと議員ページから見られる | `curl -s https://giinrecord.jp/assemblies/ \| grep -o 'href="/assemblies/pref-[0-9]*' \| sort -u \| wc -l` が 11 | 済（2026-12-06） |
| S-10 | 三重県議会の表決 PDF 151 本がすべて収録されている（#867。2026-12-06 時点で 40 本が読めず、/coverage は 4 会期 733 件） | `curl -s https://giinrecord.jp/coverage/ \| sed -e 's/<[^>]*>/\n/g' \| grep -v '^\s*$' \| grep -A6 '^三重県議会$'` の件数が増えること。読めなかった本数そのものは確認手段なし（/coverage に出ていない） | 未 |
| S-11 | 歴代内閣の大臣・副大臣・政務官が議員ページの「役職」に出る（#1141）。同姓同名の別人には出ない | `curl -s https://giinrecord.jp/data/members/h_0faae804b4.json \| grep -c rekidainaikaku` が 1 以上（鬼木 誠・衆院）、`curl -s https://giinrecord.jp/data/members/m_022009.json \| grep -c rekidainaikaku` が 0（同姓同名の参院議員）。全員ぶんは確認手段なし（元の `data/cabinets/history.json` は配信していない） | 未（本番に出たら確かめる） |
| S-12 | 一般選挙より前に在職していた議員の記録が、その時点の名簿で見られる（#997） | 確認手段なし | 未 |
| S-13 | スマホ幅（375px）でも議員ページの提出法案と賛否の表が読める。件名が折り返しても 1 行に意味の分かる長さ（10 字以上）で出る（#1378 のスクリーンショットで、変更前から 375px では「件名」列が 1 行 3〜5 字に折り返していると分かった。運営者の判断 2026-12-07: 案 B「列を 2 つに絞る」。スマホ幅では提出法案の表を「件名」「付託委員会」の 2 列にし、日付・立場・審議状況・出典は件名セルの下に小さく 1 行で畳む。採決の表は主役が立場なので「案件」「本人」を残す。DOM は PC 幅と同じで CSS で切り替える。ワークオーダーは #1381） | 表そのものはプリレンダーの HTML に無い（既定のタブは「すべて」で、表はタブを押してから描く）ので、議員ページが読み込む CSS に 2 列モードの属性セレクタがあることを見る: `curl -s "https://giinrecord.jp$(curl -s https://giinrecord.jp/members/h_957e477872/ \| grep -o '/assets/member-[^"]*\.css' \| head -1)" \| grep -c 'data-sp-keep'` が 1 以上 | 未（2026-12-07。#1378 の 375px の画像で 件名が 1 行 3〜5 字） |
| S-14 | factory が merge した変更が、人が release を押さずに本番に届く。`Deploy (staging)` の成功のあと software-factory の tick が `release.yml` を `workflow_dispatch` で起こす（software-factory 決定 0014。人が押す手順は docs/ops/deploy.md のまま残る） | `gh run list --repo uonoko1/giinrecord --workflow release.yml --limit 1 --json conclusion,event --jq '.[0]'` が `success` かつ `workflow_dispatch`。押した主体は `gh api 'repos/uonoko1/giinrecord/actions/runs?event=workflow_dispatch&per_page=1' --jq '.workflow_runs[0].triggering_actor.login'` が `uonoko-factory[bot]` | 未（2026-12-08。#1378・#1384 の release は運営者が 10:22Z に手で押した。run 48039055517） |
| S-15 | 依存に既知の脆弱性が無く、秘密が漏れていない。GitHub の security アラート（Dependabot、secret scanning）が open 0 件で、`[monitor] repo: security アラート` が立たない | `gh api 'repos/uonoko1/giinrecord/dependabot/alerts?state=open&per_page=100' --jq length` と `gh api 'repos/uonoko1/giinrecord/secret-scanning/alerts?state=open' --jq length` がどちらも 0（読むには App か push 権限の token が要る。`GITHUB_TOKEN` では読めない） | 未（2026-12-08。Dependabot medium 2 件。#1388） |

### factory が実行する確認コマンド（software-factory 決定 0008・0009）

上の表の「確認コマンド」列は人が読む。software-factory の runner が実行するのは、この節のブロックだけで、Issue 本文に書かれたコマンドは実行しない（決定 0008）。
各ブロックの `acceptance` は **merge 前に worktree で緑になるべきコマンド**（runner が repo のルートで 1 行ずつ `timeout 120 bash -c` で流す。赤なら merge しない）、
`acceptance_after_release` は **本番にしか効かないコマンド**（deliver-check が数える）、`allowed_paths` は worker が触ってよい範囲（決定 0009）。このファイル自体は worker が触れない。

**S-01** の merge 前項目は 2 つのテストファイルの存在と合格。`packages/etl/test/member-bill-referral.test.ts` は、議員 JSON の timeline の `bill` 行に data/bills の `referral`（付託委員会の原文、`審査省略`、不明の区別）が載ることを、
`apps/web/app/routes/member-bill-referral.test.tsx` は、議員ページの提出法案が付託委員会のチップで絞り込め（時系列は保つ）、各行に委員会名が出て、委員会名の無い議案が「審査省略」とそれ以外で区別されて落ちないことを確かめる。
どちらも 2026-12-07 時点では無いので赤。本番項目は表の S-01 の列と同じ 2 つ。

**3 行とも `pnpm exec` を頭に付ける**（2026-12-27）。factory の worktree には `node_modules` が無く、
素の `node --test --import tsx` は `tsx` を解決できずテストを 1 件も読み込めない。
このとき終了コードは 1 なので、中身が正しくても必ず赤になる（2026-12-28 に igor と手元の両方で実測。
前日に「`polite-fetch.test.ts` は失敗しながら rc=0」と書いたが、再現しなかったので取り消す）。
`pnpm exec` を付けると workspace から `tsx` が解決され、同じ worktree で
`member-bill-referral` は pass 7、`polite-fetch` は pass 3 で緑になる（実測）。

3 つ目の `packages/etl/test/polite-fetch.test.ts` は**取得そのものの頑丈さ**を見る（2026-12-27 に追加。#1343）。
地方議会のサイトは相手が接続を一瞬で切ることがあり、**1 回で諦めるとその晩の取り込みが丸ごと失敗する**
（`local-assemblies.yml` が 2026-10-04 と 11-05 に落ちた）。国会側は #1340 で再試行を入れて直っているので、
同じ形を地方議会側にも要る（#1491）。**S-01 に足したのは、`allowed_paths` が既に `packages/etl/src/` を含んでいて
対象が同じだから**で、再試行のためだけに仕様項目を増やす理由が無い。
| S-16 | 利用者に見える振る舞いは**何も変わらない**。pstack 以前に書かれたコードが、振る舞いを変えずに pstack の原則で書き直されている（読めないコードが次の欠陥を見えなくするのを止める） | `pnpm -r typecheck` と `pnpm -r test` が緑、かつ対象ファイルの diff が**テストを 1 行も含まない** | 進行中（2026-12-17 時点で apps/web と packages の非テスト TS/TSX 183 ファイルがコメント比率 33% / 300 行超 22 ファイル。台帳の対象は 217 件） |

```factory S-01
acceptance:
  - cd packages/etl && pnpm exec node --test --import tsx test/member-bill-referral.test.ts
  - cd apps/web && pnpm exec vitest run app/routes/member-bill-referral.test.tsx
  - cd packages/etl && pnpm exec node --test --import tsx test/polite-fetch.test.ts
acceptance_after_release:
  - test "$(curl -s https://giinrecord.jp/members/h_957e477872/ | grep -c 付託委員会)" -ge 1
  - test "$(curl -s https://giinrecord.jp/data/members/h_957e477872.json | grep -c '"referral"')" -ge 1
allowed_paths:
  - apps/web/app/
  - packages/etl/src/
  - packages/etl/test/
  - packages/shared/src/
  - docs/DATA_CONTRACT.md
```

**S-04** の merge 前項目は機構の確認。2026-12-02〜06 の停止は、依存の advisory で security.yml の audit が赤になり data/refresh PR の auto-merge が止まり、deploy-data.yml が起動しなかったことが原因だった（#1374）。
`scripts/ci/audit.sh` は CI の audit と同じ判定、`etl.yml` の grep は merge 後に deploy-data.yml を明示的に起こす配管が残っていることを見る。本番項目は鮮度（表の S-04 の列）に加えて、直近の schedule run の成否。

```factory S-04
acceptance:
  - bash scripts/ci/audit.sh
  - grep -q 'gh workflow run deploy-data.yml' .github/workflows/etl.yml
acceptance_after_release:
  - test $(( $(date +%s) - $(date -d "$(curl -s https://giinrecord.jp/data/meta.json | grep -m1 -o '[0-9]\{4\}-[0-9T:.-]*Z')" +%s) )) -lt 172800
  - test "$(gh run list --repo uonoko1/giinrecord --workflow etl.yml --event schedule --limit 1 --json conclusion --jq '.[0].conclusion')" = success
allowed_paths:
  - .github/workflows/
  - packages/etl/
  - scripts/ci/
  - package.json
  - pnpm-lock.yaml
  - apps/web/package.json
```

**S-13** の merge 前項目は browser test 1 本の存在と合格。`apps/web/app/routes/member-table-mobile.browser.test.tsx`（**ファイル名は固定**）は、
`target-size.browser.test.tsx` と同じく実ブラウザ（Playwright の Chromium）で `member.css` を当てた表を描き、幅 375px で (1) 提出法案の表に見える列見出しが「件名」「付託委員会」の 2 つ、
採決の表では「案件」「本人」の 2 つ、(2) 件名セルの幅が表の文字 10 字ぶん以上（`font-size` × 10）、(3) 幅 1280px では 6 列すべて見えることを確かめる。jsdom は @media も幅も解かないので使えない。
2026-12-07 時点では無いので赤。本番項目は表の S-13 の列と同じで、議員ページが読み込む `member-*.css` に 2 列モードの属性 `data-sp-keep` のセレクタがあること
（2 列モードの印は `<table>` の `data-sp-keep="<残す列>"` 属性。表はプリレンダーの HTML に無いので HTML ではなく CSS を見る）。
browser test は Chromium が要る（`pnpm --filter web exec playwright install chromium-headless-shell`。system deps は `scripts/ci/playwright-deps.sh` と同じもの）。

```factory S-13
acceptance:
  - cd apps/web && pnpm exec vitest run app/routes/member-table-mobile.browser.test.tsx
acceptance_after_release:
  - test "$(curl -s "https://giinrecord.jp$(curl -s https://giinrecord.jp/members/h_957e477872/ | grep -o '/assets/member-[^"]*\.css' | head -1)" | grep -c 'data-sp-keep')" -ge 1
allowed_paths:
  - apps/web/app/
```

**S-14** の merge 前項目は workflow の形を縛る etl の test 3 本（`released` タグの鎖、deploy の分割、timeout の表）。release の失敗を直す PR が release.yml / deploy-site.yml / build-site.yml の契約を壊していないことを見る。
本番項目は「直近の `release.yml` の run が success」。tick は merge のたびに main の先頭 sha の `Deploy (staging)` が success なら `release.yml` を `-f ref=<sha>` で起こし、
失敗なら `[monitor] production: release` を立てる（software-factory 決定 0014）。その Issue のワークオーダーはこのブロックの範囲で合成される。

```factory S-14
acceptance:
  - cd packages/etl && node --test --import tsx test/workflow-released-chain.test.ts test/workflow-deploy-split.test.ts test/workflow-timeout.test.ts
acceptance_after_release:
  - test "$(gh run list --repo uonoko1/giinrecord --workflow release.yml --limit 1 --json conclusion --jq '.[0].conclusion')" = success
allowed_paths:
  - .github/workflows/
  - deploy/
  - scripts/ci/
```

**S-15** の merge 前項目は CI と同じ `scripts/ci/audit.sh`（high 以上の advisory が無いこと。`audit-ignore.txt` は worker の範囲の外なので黙らせられない）。
本番項目は Dependabot と secret scanning の open アラートが 0 件（`security-alerts.yml` が 10 分ごとに見ているものと同じ 2 つのフィード）。
Dependabot のアラートは依存を上げれば閉じる。secret scanning のアラートは鍵の無効化と差し替えで人の仕事なので、worker は open なら触らず needs-operator で止める（docs/ops/monitoring.md「GitHub の security アラート」）。

```factory S-15
acceptance:
  - bash scripts/ci/audit.sh
acceptance_after_release:
  - test "$(gh api 'repos/uonoko1/giinrecord/dependabot/alerts?state=open&per_page=100' --jq length)" = 0
  - test "$(gh api 'repos/uonoko1/giinrecord/secret-scanning/alerts?state=open' --jq length)" = 0
allowed_paths:
  - package.json
  - pnpm-lock.yaml
  - apps/web/package.json
  - packages/etl/package.json
  - packages/shared/package.json
```

**S-16** は他の達成状態と性質が違う。**利用者から見た振る舞いは何も変わらない。**
それでも仕様に書くのは、読めないコードが**次の欠陥を見えなくする**ため。
2026-12-17 時点で apps/web と packages の非テスト TS/TSX 183 ファイルのうちコメント比率が 33%、
300 行超が 22 ファイル。1 ファイルの責務が追えないので、人のレビューが機能しない。

**1 Issue = 1 ファイル。** 台帳（software-factory `registry/rewrite-ledger.tsv`）が対象を持つ。
成立条件は「テストを 1 行も変えずに緑」で、`basis: rewrite_in_place` の述語が機械で測る
（software-factory 決定 0026）: acceptance が着手前も後も緑 / diff にテストファイルが 1 行も現れない /
export された名前の集合が変わっていない。

`allowed_paths` に**テストディレクトリを含めない**。2 つ目の述語と正面から矛盾するため、
S-01 の `packages/etl/test/` を含む範囲はこの項目には流用できない。

```factory S-16
acceptance:
  - pnpm -r typecheck
  - pnpm -r test
allowed_paths:
  - apps/web/app/
  - packages/etl/src/
  - packages/shared/src/
```

## KPI と、見る場所

- 月間 PV。VPS の `~/analytics/YYYY-MM-DD.tsv`。コマンドは docs/ops/analytics.md の「月間 PV」。IP も UA も取っていないので人とクローラの区別は `per-page` で読む
- 本番 release の回数。`gh run list --repo uonoko1/giinrecord --workflow release.yml --limit 20`
- 上の表で「済」になった行の数。この表自体が置き場

利用者数や滞在時間は測っていないので書かない。

## 予算と安全の上限（破ったら止まるもの）

- 費用: さくら VPS の月額のみ。取得元（参院・衆院・国会図書館・首相官邸・各県議会）はすべて無料公開で、課金 API は使わない。factory が使う token の上限は software-factory の registry/products.yaml
- 個人情報: アクセスログに IP を書かない（nginx `noip`）、Cookie なし、第三者送信ゼロ（フォント自サイト配信）。守りは packages/etl/test/analytics-*.test.ts
- 鍵と住所: 秘密鍵、トークン、公開 IPv4、個人メールアドレスがリポジトリと Issue 本文に入ると CI（security.yml → scripts/ci/forbidden-patterns.sh, issue-secrets.sh）が落ちてマージできない。deploy 鍵は rrsync で配信先ディレクトリに限定
- 本番の健全性: `/data/meta.json` の取得日時 48 時間超、主要ページ非 200、TLS 残 14 日未満、ETL の連続失敗で `[monitor]` Issue が立つ（docs/ops/monitoring.md）。鳴ったら拾う主体を factory 側で持つ

## やらないこと

- 評価、採点、ランク、一致率、おすすめ。賛否の集計率も出さない
- 政党色（赤・青・緑・橙・黄）を UI に使う
- 一次資料に無い値を推定で埋める。委員会名を分野に言い換える。架空の議員・議案で画面を作る
- 政党・候補者・業界団体からの収入。候補者向け有料サービス。政治広告の表示
- 利用者のトラッキング。IP、UA、Cookie
- 本番データを眺めて課題を起票する仕事。やることはこの表の「未」から取る

## 技術の正はどこか

- データの形: docs/DATA_CONTRACT.md
- 構成・デプロイ・開発コマンド: README.md、deploy/README.md、docs/ops/
- 画面の色と字体: apps/web の CSS 変数（`--act-*` が記録、`--est-*` が推定）
