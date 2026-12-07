# 監視の運用（SaaS なし・自前）

Issue #135。外部 SaaS（UptimeRobot / Datadog / Sentry 等）は使わない。**ダッシュボードは無い。label `monitor` の open Issue 一覧が現在の状態**（0 件 = 正常）。

```
GitHub Actions  monitor.yml ──10分おき(名目。実測は約1/15)──▶ https://giinrecord.jp  ┐ /, /members/, /assemblies/, 議会ページ, /data/meta.json, TLS 期限
                            ──毎時────▶ https://staging.giinrecord.jp  ┘ deploy/monitor/probe.sh → run.sh → report.sh (gh)
                            ──deploy-data.yml の完了ごと──▶ production だけ   │ + etl.yml の連続失敗（etl-streak.sh・#1286）
                              （#1286。schedule を待たず「鳴り止んだ」を見る）  │ 2 回連続で失敗 → Issue "[monitor] <env>: <check>"
VPS  root cron 5分  /usr/local/lib/giinrecord-monitor/health.sh                 │ 復旧 → 自動 close
       コンテナ healthy・ディスク・nginx・rsync 先の鮮度                        │
       → /var/log/giinrecord-monitor.log, ~ubuntu/monitor/latest.json           │
       → curl で Issues API（/etc/giinrecord/monitor.token、無ければ通知なし） ──┘ Issue "[monitor] vps: <check>"

GitHub Actions  security-alerts.yml ──毎日 06:53 JST──▶ GitHub 自身の security アラート（#786）
       secret scanning / Dependabot の open アラートを読む                       ┐ deploy/monitor/security-alerts.sh
       **PAT が要る**（GITHUB_TOKEN では 403。下記）                              │  → security-alerts-report.sh → report.sh
                                                                                 │ open あり → "[monitor] repo: security アラート"
                                                                                 ┘ 読めない  → "…security アラートを読めない"
```

> **監視は「見ている」だけでは足りず、「読んでいる」必要がある。**
> secret scanning は 21 日間ずっと正しく警告していた。**読んでいなかったのは我々のほうだった**（#786）。

## 何を見ているか

### 外から（`.github/workflows/monitor.yml`）

| check | 条件 | 失敗時に疑うもの |
|---|---|---|
| `http` | `/`・`/members/`・`/assemblies/`・`/data/meta.json` が 200、HTML の `<title>` に『議員レコード』。加えて**議会ページ `/assemblies/{id}`**（#248、下記） | コンテナ停止（502）、ホスト nginx 停止、rsync 先が空（404）、DNS、プリレンダー漏れ |
| `data` | `meta.fetchedAt`（トップレベル＝ETL 実行時刻）が 48 時間以内。**古いときは main 側と `data/refresh` の PR も読んで、どちら側か／そもそも壊れているのかを理由に書く**（#1185 / #1230、下記） | 理由が `main も古い … → ETL 側` → ETL / `… → 止めてある` → **壊れていない**（PR を読む） / `main は新しい` → deploy 側 / `…読めなかった`・`…数えられなかった` → **まだ分かっていない** |
| `tls` | 証明書の残り 14 日以上 | certbot の自動更新が止まっている（`sudo certbot renew --dry-run`） |
| `deploy` | **production のみ。** main に `data/` が入ってから **30 分**以内に `deploy-data.yml` の run が始まったか（#1185） | ETL が落ちて dispatch が起きず、`on: push` も GITHUB_TOKEN のマージでは発火しない窓 |
| `etl` | **production のみ。** `etl.yml` の**毎晩の run（`event = schedule`）が N 晩連続で失敗**していないか（#1286、下記）。**`fetchedAt` の古さとは独立**——こちらは**症状ではなく機構**を見る | 理由に出る**失敗した step 名**で分かれる。`Run ETL` → **本物の取得失敗**（取得元・ネットワーク） / `Wait for data PR merge, then deploy` → **待ち合わせの時間切れ**（データ PR が緑にならない。**ETL 自体は成功している**） / `測れなかった` → **まだ分かっていない** |

- production は**すべての firing で**、staging は毎時 7 分と手動のときだけ（#1286。下の「鳴り止んでも閉じなかった」）。
- staging は Cloudflare Access の裏（#163）：repo secrets `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`（Service Token）でヘッダを付けて
  probe する。無ければ `::warning::` を出してスキップ（誤報しない）。設定とローテーションは `docs/ops/staging-access.md`。
- **2 回連続**（60 秒空けて再試行）で失敗した check だけ Issue にする（`deploy/monitor/run.sh`）。1 回だけの失敗は run のログに残るのみ。
- Issue は title `[monitor] production: http` のように **環境 × check で 1 つ**。同名の open Issue があれば作らない（`deploy/monitor/report.sh`）。check が通れば「Recovered」コメントを付けて close する。
- 本文に書くのは環境名・check・理由（パスと HTTP status、経過時間、残日数）・run へのリンクだけ。
- **鳴り続けているあいだ、Issue は黙らない（#1185）。** 毎 round（10 分ごと）**開いている Issue に経過をコメントする**
  （何時間続いているか・いまの理由・報告が入った回数の**下限**）。**6 時間以上**（`MONITOR_ESCALATE_HOURS`。
  実装は `-ge` なので**ちょうど 6 時間も含む**）になったら **題の末尾に `— Nh 継続` を足し、
  ラベル `escalated` を付ける**——**改題もラベルも Issue の一覧で見える**ので、
  1 本開けば「1 回目か 50 回目か」が分かる。**改題は倍々でだけ**（10 分ごとに改題すると通知で埋もれる。
  #1286。**それ以前は 1 回だけだったので題の `Nh` が凍り、111.2h の障害が「9h」と出た**——
  下の「鳴り止んでも閉じなかった」）。**題の `Nh` といまの経過は最大 2 倍ずれる**（#1198。下の表を見ること）。
  復旧時は `escalated` を外して題を素に戻してから閉じる。

#### どちら側の故障か（`data` が失敗したとき・#1185 / #1230）

**「main も古い」「main は新しいのに出ていない」「意図して止めてある」は原因も対処も別**なので、理由に名指しする。

**#1230 で 3 つ目が足された。** それまでの 2 分岐は**どちらも「何かが壊れている」を前提にしていた**ので、
**ETL は健全なのに日次の PR を止めてある状態が `→ ETL 側` に畳まれていた**
——**#1221 がそれで 70 時間以上、壊れていない ETL を指していた。**

| 理由に出る語 | 意味 | やること |
|---|---|---|
| `main も古い (Nh) → ETL 側` | main の `data/meta.json` も 48h より古く、**`data/refresh` に止まっている PR も無い** | ETL を見る（`etl.yml` の run、#1175 / #1179） |
| `main も古い (Nh); refresh #N が open（auto-merge 解除済み）→ 止めてある` | **ETL は健全。** 新しいデータは PR に在り、入れない判断がされている | **ETL を見ない。** `#N` を読み、止めている理由が解決済みかを見る |
| `main も古い (Nh); refresh #N が未マージで閉じられている → 止めてある` | 同上。**PR は閉じられている**（次の refresh が作り直す） | 同上。閉じた理由（データの欠落など）が直っているかを見る |
| `main も古い (Nh); refresh #N が open（auto-merge 有効）→ 緑になれば入る` | **止まっていない。** 緑になった瞬間に入る（#1227） | **CI の赤を見る。** 止めたいなら auto-merge を解除する（でないと誰かが緑にした瞬間に入る） |
| `main も古い (Nh); refresh の PR を数えられなかった (…)` | **まだ分かっていない。** `gh pr list` が落ちた・応答が空・解釈できない | **「止めてある」とも「ETL 側」とも読まないこと** |
| `main は新しい (Nh) のに本番は (Mh) → deploy 側` | main には新しいデータが在るが本番に出ていない | `deploy-data.yml` を `workflow_dispatch` で起動する |
| `main を読めなかった (…)` | **まだ分かっていない。** raw が落ちた・`fetchedAt` が壊れた・読み先が未設定 | **「古くない」と読まないこと。** 両方を調べる |

- main 側は `raw.githubusercontent.com/<repo>/main/data/meta.json` を読む（`PROBE_MAIN_META_URL`）。
- **`data` が通っているときは main を読まない。** 切り分けは失敗時の情報で、可用性の判定には使っていない
  ——だから **raw が落ちていても監視は赤くならない**し、**落ちたことは `data` が失敗した時点で理由に出る**（黙らない）。
- **`data/refresh` の PR を見るのも `main も古い` のときだけ**（`PROBE_REFRESH_BRANCH`。空にすれば見ない）。
  **見るのは「いちばん新しい 1 本」だけ**で、**main の `fetchedAt` より古い PR では上書きしない**
  ——入れても main が新しくならない PR は鮮度落ちの理由ではないし、**その歯止めが無いと
  「ETL が死ぬ直前に閉じられた 1 本」が永久に「止めてある」を言い続ける。**
  なぜ最新 1 本かは実測で決めた（根拠は `deploy/monitor/probe.sh` の `refresh_hold_verdict` 冒頭。
  **母数 57 本のうち CLOSED 未マージは 4 本で、そのうち 3 本は「次の refresh が作られる 0.0 時間前」に
  閉じられた正常系**＝次の run が前の PR を畳んだだけ。最新 1 本に絞ると**誤検出は 4 本中 0 本**）。

#### 症状と機構は別に測る（`data` と `etl`・#1286）

**`data` は症状を、`etl` は機構を見る。** 同じ故障でも**出方が違う**ので、両方要る。

**実測（2026-10-11T11:18Z）がその理由そのものである**:

```
日次 ETL は 7 晩連続で失敗していた（10-04〜10-10。gh run list --workflow etl.yml）
しかし main も production も fetchedAt = 2026-10-10T00:22:40Z（約 35 時間）
  → 35 < 48 なので **`data` は正しく ok だった。嘘はついていない。**
```

**さらに悪いのは、人が手でデータ PR を運ぶほど `fetchedAt` が若返り、48 時間の窓がリセットされること。**
**症状は消え、機構は残る。** だから `etl` は **`fetchedAt` を 1 度も読まない**（読んでいないことは
`deploy/test/monitor-probe.test.sh` が curl のログで固定している）。

- **N の既定値とその根拠は実測**（母数つき）で `deploy/monitor/etl-streak.sh` の冒頭に在る
  （**値はそこを読むこと。ここには書かない**——散文に書き写すと機械が守れない。#1264）。
  **要点**: `event = schedule` の 50 run で連続失敗は 1/1/2/3/7 晩の 5 回で、
  **自力で次の晩に success に戻った最長は 2 晩**、**step `Run ETL` が続いた本物の故障の最短は 3 晩**。
  → **「自力で直った最長 < N ≤ 本物の故障の最短」を満たす整数はひとつに決まる。**
  変えるなら**測り直して**そのファイルを書き換える。
  **上の 2 と 3 は実測の履歴**（2026-10-11 に数えた値）で、**しきい値そのものではない**
  ——**つまみとして動かしてはいけない**（この repo の教訓「期待値の表はつまみではない」）。
  **実装の既定値とこの関係式は機械が突き合わせている**
  （`deploy/test/monitor-probe.test.sh` と `packages/etl/test/monitor-recovery-close.test.ts` が
  **実装の 1 行から N を読んで**関係式に入れる。**どちらかを動かせば落ちる**）。
- **`workflow_dispatch` と `push` は「晩」と数えない**（実測 30 本 / 23 本）。
  手で 3 回試して 3 回失敗するのは「毎晩のデータが出ていない」とは別の事実である。
  **時刻では判定しない**——`cron` の宣言時刻は実行時刻ではない（下の実測）。
- **`cancelled` は streak を切る**（実測 8 本。concurrency や手での中止で起きる）。
- **失敗した step は「名前」で出す。番号では出さない**（workflow を編集すると番号が動く）。
  **原因が 2 つに分かれるので、名指しできなければ見た人は毎回両方を調べ直すことになる。**

#### 鳴り止んでも Issue が閉じなかった（#1286 受け入れ条件 1）

**`#1221` は probe が ok に戻ったあとも 111.2 時間 OPEN のままだった。**
**原因は「閉じるコードが無い」ではない**——`report.sh` の `ok` 側は在り、`open_issue` は
改題後の `#1221` も正しく引く（実測で両方確かめた）。**閉じる判定をする run が来ていなかった。**

```
monitor.yml の run 200 本（2026-09-21T05:32Z〜2026-10-11T08:40Z、窓 483.1h）
  → 0.41 run/h。10 分ごとの宣言は 6 run/h なので **実行率は約 1/15**
さらに **1 run = 1 job** だったので（cron ごとに job を選り分けていた）
  production が実際に走ったのは 156.4h で 31 回 = **0.20 回/h**
  → 間隔 p50 321.1 分 / p90 412.7 分 / max 520.4 分
**#1221 の最後の報告 07:19:56Z から 4.4 時間、production は 1 度も走っていなかった。**
```

**GitHub 側の都合なので、cron の宣言を細かくしても増えない**（下の「cron は予定どおりには走らない」）。
そこで**「走る回数を増やす」のではなく「走る機会を取りこぼさない」方向で 2 つ**入れた:

1. **production はすべての firing で走る**（cron の選り分けをやめた）。
   **実測での効果**: 同じ 60 run を母数に **p50 321.1 → 143.0 分 / max 520.4 → 496.1 分**。
   **max がほとんど動かない**ので、**これ単体では足りない。**
2. **`deploy-data.yml` が終わったら即 1 周する**（`on: workflow_run`）。
   **`data` が ok に戻る原因はほぼこれ**なので、**原因の側から 1 周を起こす。**
   schedule を待たないので、**「復旧したのに 5 時間 Issue が開いたまま」が構造的に無くなる。**

**なぜ閉じることが重要か**: 鳴り止んでも閉じないと、**次の本物の障害で新しい Issue が立たない**
（`report.sh` は同じ題の open Issue が在れば作らない）。**気づく機会そのものが消える。**

- **題の経過は「倍々」で更新する**（#1286）。**実測: `#1221` は 111.2h 続いていたのに題は `— 9h 継続`**
  だった（改題を 1 回だけにしたので最初の escalate 時点で凍る）。
  **PO は題だけ見て「9h なら既知の古いもの」と流し、106 時間・26 回鳴っていた本物を 4 日見落とした。**
  いまは**題の数字がいまの経過の半分未満になったときだけ**書き換える
  ——**改題の回数は log2 で増える**ので（6h から 1 年続いても 8 回）、
  **「凍る」と「10 分ごとに通知が鳴る」の間を、回数の上限が言える形で取っている。**
  **人が題を編集した形（数字として読めない接尾辞）では触らない。**

#### 議会ページの監視（#248）

地方議会が 0→7 と増えるあいだ、`/assemblies/` も個別の議会ページも監視対象外だった（500 や 404 でも素通り）。いまは `http` check がここも見る。

- **対象はハードコードしない。** probe は **`/assemblies/` のページに出ている `href="/assemblies/{id}"` リンクから id を列挙**し、`/assemblies/{id}` を叩く。議会が増えれば次の run から自動で監視対象になり、`probe.sh` に足し忘れることが起きない。`/assemblies/` にリンクが 1 本も無ければ、それ自体が `http` の失敗になる（黙って「議会 0 件だから全部 pass」にはならない）。
- **なぜ `data/assemblies/index.json` を使わないか。** そのファイルは `apps/web/app/lib/dataset.ts` が `import.meta.glob` でビルド時に JS チャンクへバンドルしており、**`/data/` 配下に配信されない**。`/data/` に出るのは `apps/web/scripts/copy-member-data.ts` がコピーする `data/members/*.json` と `OPS_DATA_FILES`（`apps/web/app/lib/smoke.ts`）だけで、assemblies は含まれない。実際 `https://giinrecord.jp/data/assemblies/index.json` は **404**（`/data/meta.json` が 200 なのは #152 で明示的にコピー対象へ足したため）。**監視の情報源には「本番に実在するもの」しか使わないこと。**
- **1 回の run で叩く議会ページは `PROBE_ASSEMBLY_SAMPLE`（既定 3）本だけ。** 10 分スロットごとに **sample 幅ずつ**ずらして巡回する（1 つずつだと前回と重複して一巡が 3 倍かかる）。**議会が何議会に増えても 1 run のリクエスト数は一定**（`/`・`/members/`・`/assemblies/`・`/data/meta.json` ＋ 議会ページ 3 ＝ **7 本**）。一巡は `ceil(議会数 / sample)` スロット＝ 9 議会なら 30 分。
- **判定は既存と同じ厳しさ。** 200 であること、`<title>` に『議員レコード』が入っていること。プリレンダーが消えた場合、nginx は `/__spa-fallback.html` を 200 で返すが、**その `<title>` は `Loading...` でサイト名を含まない**ので、この既存判定だけで弾ける。
  - 加えて **ページ本文がその議会の id を含むこと**も見る。これは唯一の防御ではなく**多層防御**（fallback の title が将来変わった場合への耐性、別の議会のページが返る取り違えの検知）。判定に**名前ではなく id を使う**のは、id が ASCII で HTML/JSON エスケープの影響を受けないため。名前で照合すると `A&B議会` が `A&amp;B議会` として配信されて誤検知する。
- **Issue は増えない。** 失敗はすべて既存の `http` check に合流するので、Issue は従来どおり `[monitor] production: http` の 1 本。議会ごとに Issue が乱立することはない。理由の文字列にどのパスが落ちたかが入る。
- 2 回のラウンド（60 秒あけて再試行）は**同じ議会ページ**を見る（`run.sh` が `PROBE_NOW` を固定する）。ずれると「2 回連続で失敗」が別々のページの話になってしまうため。

##### 運用目標: 全議会を 60 分以内に一度は見る

**リクエスト数を固定に保つことは目的ではなく手段**である。巡回方式は「1 run のコストを抑える」ためのものだが、議会数が増えるほど一巡が延び、**最悪検知遅延（＝ページが落ちてから Issue が開くまで）が一巡時間 ＋ 10 分程度**に伸びる。放置すると「監視している」という安心感だけがあって実効が無い状態になる。

そこで運用目標を **「全議会を 60 分以内に一度は見る」** とする。議会が増えたら `PROBE_ASSEMBLY_SAMPLE` を引き上げてこれを維持すること。目安（一巡 = `ceil(n / sample)` × 10 分）:

| 議会数 | 必要な sample | 1 run のリクエスト数 | 一巡 |
|---|---|---|---|
| 9（現在） | 3（既定のまま） | 7 | 30 分 |
| 18 | 3 | 7 | 60 分 |
| 30 | 5 | 9 | 60 分 |
| 47（全都道府県） | 8 | 12 | 60 分 |
| 67 | 12 | 16 | 60 分 |

**現在の 9 議会・sample 3 は一巡 30 分**で、上の表のとおり目標内である。`18 議会を超えたら sample を上げる`のが次の判断ポイント。1 run が 20 リクエストを超えるようなら、巡回ではなく別の手段（議会ページのビルド時スモークテストなど）を検討したほうがよい。

> **ただし上の一巡時間は「10 分おきに走る」前提の計算で、実際はそうなっていない**（Issue 373）。
> GitHub Actions の `schedule` は保証されたスケジューラではなく、公式ドキュメントが
> 「高負荷時には遅延またはスキップされる」と明記している。`*/10` のような高頻度 cron ほど間引かれる。
>
> 直近 60 件の実行間隔の実測（2026-08-27 09:27 〜 09-02 14:20）:
>
> | | 値 |
> |---|---|
> | 中央値 | **119 分** |
> | 最大 | **676 分（11 時間 15 分）** |
> | 10 分以内だった割合 | **3%** |
> | 60 分を超えた間隔 | **42 回 / 59 回** |
>
> したがって **`monitor.yml` の側では「60 分以内に一度は見る」を約束できない**。
> 上の表は「間引かれなければこうなる」という上限であって、実効の保証ではない。
> **落ちたことに確実に気づく役目は VPS 側の cron（下）が負う**。`monitor.yml` は
> 「**外から**（GitHub のネットワークから）見えるか」を、間隔の保証なしに確かめるものと位置づける。

### VPS 側（`deploy/monitor/health.sh`、root cron 5 分）

**落ちたことに確実に気づく役目はこちらが負う**（Issue 373）。GitHub Actions の `schedule` と違い、
VPS の cron は自前のマシンなので間引かれない。実測（`/var/log/giinrecord-monitor.log` の更新時刻）:

```
2026-09-03 00:40:01
2026-09-03 00:45:02   ← ちょうど 5 分
```

**間隔の保証はここにある**。`monitor.yml` は「外から見えるか」を間隔の保証なしに確かめる補助。


| check | 条件 | 失敗時に疑うもの |
|---|---|---|
| `container-web` / `container-web-staging` | `docker inspect` の Health が `healthy` | `docker compose ps`、`docker compose logs web`、`site.conf` の構文（`docs/ops/deploy.md` 失敗モード） |
| `nginx` | `systemctl is-active nginx` が `active` | `systemctl status nginx`、`nginx -t` |
| `disk` | web root のあるファイルシステム使用率 ≤ 85% | `journalctl --vacuum`、docker の `json-file` ログ、他サイトの増分（共用 VPS） |
| `site-production` / `site-staging` | `/var/www/giinrecord/{site,staging}/data/meta.json` が存在し更新 48 時間以内 | `deploy-data.yml` / Release / Deploy (staging) の失敗、rrsync の鍵 |
| `checkout-owner` | `/opt/giinrecord` 配下に root 以外が所有するファイルが無い（#333 の前提） | `find /opt/giinrecord ! -user root`。前提が崩れると `giinops` の sudo allowlist から root を取れる |
| `analytics` | 直近 3 日（`MONITOR_ANALYTICS_DAYS`）の `~ubuntu/analytics/*.tsv` に **`pv>0` の日が 1 つ以上**ある。TSV が 1 つも無いのも失敗（#1184） | **まず設置済みスクリプトの新しさ**（`docs/ops/analytics.md` の設置し直し）。次に `access_log … noip`、cron、`/var/log/giinrecord-analytics.log` |

**`analytics` が在る理由**（#1184）: PV の計器が **39 日間、無言で壊れていた**。設置済みの `daily.sh` が改名前のログ名（存在しないファイル）を読み、**0 行の TSV を書いて exit 0 で成功を報告していた**。cron は毎日発火し TSV も毎日できていたので、**どの計器も赤くならなかった**。「0 件」と「測れなかった」が区別されていなかった（#757 / #1158 と同じ型）。`daily.sh` は非 0 で落ちるようにしたが、**その非 0 は cron ログに入るだけで誰も読まない**ので、声になるのはこの check だけ。**新しい監視の入口は作っていない**（#1110 の軸——入口が増えると入口自身の死を誰も見なくなる）。

- 判定は TSV の **`pv` の値**で、行数ではない。`pv=0` の日の TSV もヘッダ＋要約行で**必ず 2 行**在るので、行数で見ると永遠に 0 にならない（それが 39 日の片方の原因そのもの）。
- **連続**で見るのは、小さなサイトの静かな 1 日に `pv=0` が在りうるから。1 日で Issue を開けば騒がしくなり、騒がしい監視は読まれなくなる。3 日ぜんぶ 0 なら静かな日ではない（この check 自体も 2 回連続で初めて Issue になる）。
- `~ubuntu/analytics/` が無いホスト（集計を置かない構成）では**何も言わない**。

- 結果は毎回 `/var/log/giinrecord-monitor.log`（root 600）に 1 行（`<UTC> OK` / `<UTC> FAIL <check>: <理由>; …`）。このログは `/etc/logrotate.d/giinrecord-monitor`（monthly・12 世代・`maxsize 32M`、#288）で回る。肥大の確認手順は `docs/ops/log-rotation.md`。最新の結果は `~ubuntu/monitor/latest.json`（owner ubuntu、600）にも置く（`{"checkedAt","ok","failures":[…]}`）。
- 2 回連続（10 分）で失敗した check は Issue `[monitor] vps: <check>`。Issue 番号は `/var/lib/giinrecord-monitor/issue.<check>`（root）に覚え、消えていても同名の open Issue を採用して重複させない。復旧でコメント＋close。
- **トークンが無い・API が失敗しても監視は止まらない**（ログに `note:` を 1 行書くだけ。終了コードは check の結果のみ）。
- Issue 本文は check 名と時刻のみ。ホスト名・IP・ユーザー名・パスは書かない。

### GitHub の security アラート（`.github/workflows/security-alerts.yml`、毎日 06:53 JST）

**GitHub 自身が出しているアラートを、毎日誰かが読むようにしたもの**（#786）。

**なぜ要るか（実測）**: secret scanning のアラート #1 は **2026-08-23T16:51:24Z に立ち、21 日間、誰も見ていなかった**。中身は本物の漏洩だった（#785）。**その間 CI は全部緑で、gitleaks はこの形を検出しない**（実測: `no leaks found`）。**唯一これを見つけていた検出器の出力を、我々は読んでいなかった。見ていない検出器は、無い検出器と同じである。**

| 見るもの | API | Issue |
|---|---|---|
| secret scanning の open アラート | `repos/{owner}/{repo}/secret-scanning/alerts` | `[monitor] repo: security アラート` |
| Dependabot の open アラート | `repos/{owner}/{repo}/dependabot/alerts` | 同上（1 本にまとめる） |
| **どちらかが読めなかった** | — | `[monitor] repo: security アラートを読めない` |

- 検査は `deploy/monitor/security-alerts.sh`（exit 0 = 全部読めて 0 件 / 1 = open あり / 2 = **読めなかった**）。Issue の開閉は `deploy/monitor/security-alerts-report.sh` が `report.sh` 経由で行う（`monitor.yml` と同じ作法。タイトルが同一性なので溜まらない）。
- **「読めなかった」と「0 件」は別の Issue** にしてある。読めていないのを緑にすると **21 日がそのまま戻る**（#757 の母数）。rc=2 のときは「アラート」Issue に**触らない**——そのとき判定していないものを閉じるのは嘘になる。
- **Issue 本文に書くのは「種類・件数・GitHub 上の URL」だけ。** 秘密の値・該当ファイル・行・commit は**書かない**。実測（2026-09-13）した本物の応答は **`.secret` に平文の鍵そのもの**を持っており、そのまま本文に入れれば**警告そのものが漏洩になる**。実装は**許可リスト**（`.secret_type_display_name` と severity だけを取り出す）。denylist（「`.secret` を消す」）にしないこと——API はフィールドが増え続けており、denylist は常に 1 つ後ろを走る。

#### **PAT が要る（人間の作業）**

**既定の `GITHUB_TOKEN` では両方とも読めない。** CI 上で実測した（2026-09-13, run 34753557512）:

```
RESULT secret-scanning/alerts: NOT READABLE   HTTP 403 Resource not accessible
RESULT dependabot/alerts:      NOT READABLE   HTTP 403 Resource not accessible
```

**`permissions:` に `secret-scanning` や `dependabot-alerts` と書くのは誤り。** そんなキーは存在せず、書くと **#540 と同じく workflow が構文として拒否されて検査ごと動かなくなる**。GitHub が受け付けるスコープの全部（actionlint で実測）は `actions` / `artifact-metadata` / `attestations` / `checks` / `contents` / `deployments` / `discussions` / `id-token` / `issues` / `models` / `packages` / `pages` / `pull-requests` / `repository-projects` / `security-events` / `statuses` で、**唯一それらしい `security-events` は code scanning のスコープ**であって、この 2 つの API は対象外。

作り方（`docs/ops/deploy.md`「main の保護設定」の PAT と同じ流儀）:

1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token
2. **Repository access**: このリポジトリのみ
3. **Repository permissions**: `Secret scanning alerts: Read-only` と `Dependabot alerts: Read-only` **だけ**（それ以外は No access。**書き込みを与えない**）
4. 有効期限を設定し、期限を `docs/ops/board.md` に控える
5. **置くのはスクリプトでできる**（ブラウザが要るのは上の 1〜3 だけ）:

```
bash scripts/human-tasks.sh --yes --set-security-alerts-token
# ↑ を打ってから、**トークンを貼って Enter**
```

  **トークンは引数では渡せない**（`--security-alerts-token <PAT>` は usage で弾かれる）。シェルの履歴と `ps` に残るため——`gh secret set` に `--body -` で渡していても、**その前段で argv に載っていれば同じこと**。受け取り口は**標準入力か環境変数 `SECURITY_ALERTS_TOKEN` の 2 つだけ**（`docs/ops/deploy.md` の `BRANCH_PROTECTION_TOKEN` と同じ流儀。#790 / #798）。

  これは secret `SECURITY_ALERTS_TOKEN` を置いたうえで、**そのトークンで実際に 2 つのフィードを読めるか**まで確かめる（**置けただけでは成功と言わない**。権限の足りない PAT も secret としては置けてしまうため）。トークンは**出力にもログにも出さない**（長さだけ出す）。

**ワークフロー側の変更は要らない。** `security-alerts.yml` は `${{ steps.app.outputs.token || secrets.SECURITY_ALERTS_TOKEN || secrets.GITHUB_TOKEN }}` を使っており、secret を置いた次の実行から自動的にそちらを使う。**置くまでは `GITHUB_TOKEN` に落ちて exit 2（読めない）を報告し続ける。**

**`steps.app.outputs.token` が先頭に在るのは GitHub App の経路**（下の「GitHub App でも読める」）。**PAT だけを置く運営はこれまでと同じ**で、App を置いていなければ step ごと飛んで空になり、`SECURITY_ALERTS_TOKEN` に落ちる。**App を置くなら PAT は作らなくてよい。**

**PAT を置くまでの間も、ワークフローを消さないこと。** 「読めない」ことを検出して別の Issue で報告する状態のほうが、**何も見ていない状態より良い**。

#### アラートの Issue が開いたときにやること

1. Issue 本文の `https://github.com/<owner>/<repo>/security` を開く（**push 権限が要る**）。**中身は Issue には書かれていない。**
2. secret scanning なら: **まず鍵を失効させる**（リポジトリから消すだけでは、履歴に残るし既に漏れている）。そのうえでリポジトリ側の発生源を消す（#785 の徳島のフィクスチャがこの形）。
3. Dependabot なら: Dependabot が出している PR を取り込む。取り込めない事情があるなら `scripts/ci/audit-ignore.txt` に**期限と理由を付けて**書く（`scripts/ci/audit.sh`）。
4. アラートが 0 件になれば、**次の実行で Issue は自動で閉じる**。手で閉じなくてよい。

### スクラムボード（Projects v2）（`.github/workflows/scrum-monitor.yml`）

**スクラムの監視のうち、ボードの節が `GITHUB_TOKEN` では測れない**（#1212 / #1203）。

**`GITHUB_TOKEN` で読めない監視は 3 件あり、原因はすべて同じである。** **手順も同じ形にしてある**——違う形にすると取り違える:

| 鳴る Issue | 読めないもの | secret | 要る権限 |
|---|---|---|---|
| `[monitor] repo: main の保護設定を読めない`（#547） | `main` の保護設定 | `BRANCH_PROTECTION_TOKEN` | **Repository** permissions: `Administration: Read-only` |
| `[monitor] repo: security アラートを読めない`（#821） | secret scanning / Dependabot | `SECURITY_ALERTS_TOKEN` | **Repository** permissions: `Secret scanning alerts` / `Dependabot alerts` を `Read-only` |
| `[monitor] scrum: 監視が測れていない`（#1203） | **Projects v2（ボード）** | **`SCRUM_BOARD_TOKEN`** | **Account** permissions: `Projects: Read-only` |

#### GitHub App でも読める（上の 2 件。PAT の代わり）

**上の 2 件は、PAT の代わりに GitHub App の installation token でも読める**（software-factory 決定 0013）。
`Administration` / `Secret scanning alerts` / `Dependabot alerts` は**どれも repository permission** なので、
App の installation token の権限に在る。**置くのは 2 つだけ**で、**ブラウザで PAT を作る作業が 2 本消える**:

| 置くもの | 名前 | 中身 |
|---|---|---|
| Actions **variable** | `FACTORY_APP_ID` | App の ID（秘密ではない） |
| Actions **secret** | `FACTORY_APP_PRIVATE_KEY` | App の秘密鍵（pem） |

App の登録と、この 2 つの置き方は **software-factory の `provision/README.md`**（決定 0013）にある。

**置く順は「App を置いたら PAT は要らない」。** `branch-protection.yml` と `security-alerts.yml` は
`${{ steps.app.outputs.token || secrets.<PAT> || secrets.GITHUB_TOKEN }}` の形で、
**App → PAT → `GITHUB_TOKEN` の順に落ちる**。だから:

- **App だけ置く**（これからの既定）: PAT は作らなくてよい。上の表の PAT の手順は**読まなくてよい**
- **PAT だけ置いてある**（いまの状態）: **何も変わらず動き続ける**。App を置くまで PAT が使われる
- **両方置いてある**: **App が勝つ**。PAT は後から消してよい（消しても落ちない）
- **どちらも無い**: `GITHUB_TOKEN` に落ち、**今までどおり「読めない」Issue が開き続ける**。
  **「0 件」とは言わない**（#757 / #1056 の母数）

**3 件目（ボード）は App でも読めないので、`SCRUM_BOARD_TOKEN` の PAT 1 本はそのまま残る**（理由は次の段落と同じで、
**GitHub App の permission にも user の Projects は無い**。REST にも `/users/{u}/projectsV2` の endpoint が無く、
org 所有の `/orgs/{org}/projectsV2` だけ。uonoko1 のボードはユーザー所有）。

**3 件目だけ `Account permissions` である。** Projects v2 は**リポジトリの資源ではなく user/org の資源**なので、`Repository permissions` をいくら付けても読めない。

**`permissions:` に `projects:` と書くのは誤り。** そんなキーは存在せず、書くと **#540 と同じく workflow が構文として拒否されて検査ごと動かなくなる**（受け付けるスコープの全部は上の security アラートの節に列挙してある。`repository-projects` は**クラシックの Projects** 用で、Projects v2 には効かない）。**PAT しか手が無い。**

#### **PAT が要る（人間の作業）**

作り方（**上の 2 件とまったく同じ流儀**）:

1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token
2. **Resource owner**: ボードを持っているアカウント
3. **Account permissions**（**Repository permissions ではない**）: `Projects: Read-only` **だけ**（それ以外は No access。**書き込みを与えない**——監視は読むだけである）
4. 有効期限を設定し、期限を `docs/ops/board.md` に控える
5. **置くのはスクリプトでできる**（ブラウザが要るのは上の 1〜4 だけ）:

```
bash scripts/human-tasks.sh --yes --set-board-token
# ↑ を打ってから、**トークンを貼って Enter**
```

  **トークンは引数では渡せない**（`--board-token <PAT>` は usage で弾かれる）。シェルの履歴と `ps` に残るため。受け取り口は**標準入力か環境変数 `SCRUM_BOARD_TOKEN` の 2 つだけ**（`BRANCH_PROTECTION_TOKEN` / `SECURITY_ALERTS_TOKEN` と同じ流儀。#790 / #786 / #1212）。

  **3 つの PAT は別物なので、同時には指定できない**（`--set-token` / `--set-security-alerts-token` / `--set-board-token` を 2 つ以上並べると usage で弾かれる）。**1 回の実行で読める標準入力は 1 本**なので、どの secret に入るかが決められないためである。**複数置くなら回を分けて打つ。**

  これは secret `SCRUM_BOARD_TOKEN` を置いたうえで、**そのトークンで実際にボードを読めるか**まで確かめる（**置けただけでは成功と言わない**。権限の足りない PAT も secret としては置けてしまう）。確認は**ボードそのものを GraphQL で叩く**——Projects v2 は REST では読めないので、別の API で代用すると「読めるつもりで読めていない」になる。トークンは**出力にもログにも出さない**（長さだけ出す）。

`scrum-monitor.yml` は secret を環境変数 `SCRUM_BOARD_TOKEN` として `scrum-monitor.sh` に渡し、スクリプトは**ボードの GraphQL だけ**をそのトークンで叩く（`board_gh`）。PR の節と Issue への報告は `GITHUB_TOKEN` のまま（`issues: write` が要る）。secret が無い間は空文字で、挙動は今までと同じ。

**PAT を置くまでの間も、監視は動き続ける。** いまはボードの節を「**測れなかった**」と正しく報告しており（`MONITOR-BROKEN board:` / 節 N/M の母数）、**「異常なし」とは言っていない**。**この振る舞いを壊さないこと**——「0 件」と「測れなかった」は別である（#1056 / #757）。**置くと節の母数が増え、ボードの節が測れるようになる。**

## 初回セットアップ

### GitHub 側

何もしない。`monitor.yml` は `GITHUB_TOKEN`（`issues: write`）で動き、label `monitor` は初回の Issue 作成時に `gh label create --force` で作られる。
マージ後に Actions → Monitor → Run workflow で 1 回手動実行し、両 job が green（Issue が増えない）ことを確認する。

### VPS 側（PO が `giinops` で）

```sh
VPS_SSH_HOST="${VPS_SSH_HOST:-sakura-vps}"
# 1. 最新の main を VPS の checkout に
ssh "$VPS_SSH_HOST" 'cd /opt/giinrecord && sudo git pull --ff-only'
# 2. 冪等セットアップ（root 所有の health.sh、/etc/giinrecord（700）、log、state、~ubuntu/monitor、cron.d）
ssh "$VPS_SSH_HOST" 'sudo bash /opt/giinrecord/deploy/monitor/setup.sh'
# 3. fine-grained PAT を置く（root 600）。GitHub → Settings → Developer settings → Fine-grained tokens:
#    Repository access = このリポジトリのみ、Permissions = Issues: Read and write のみ、期限は 1 年以内
ssh -t "$VPS_SSH_HOST"                    # VPS のシェルで（トークンをコマンド行・履歴に残さない）:
#   sudo sh -c 'umask 077; read -r t; printf "%s\n" "$t" > /etc/giinrecord/monitor.token'   ← 空行のプロンプトに貼り付けて Enter
# 4. 確認（手動実行。OK なら何も出力しない）
ssh "$VPS_SSH_HOST" 'sudo /usr/local/lib/giinrecord-monitor/health.sh; sudo tail -3 /var/log/giinrecord-monitor.log'
ssh "$VPS_SSH_HOST" 'cat ~/monitor/latest.json'   # ubuntu として読める
```

`setup.sh` はパッケージを入れず、nginx・docker・sudoers に触れない。`health.sh` は `/opt/giinrecord` の checkout から root 所有の `/usr/local/lib/giinrecord-monitor/` に**コピー**される（root の cron が他ユーザーの書ける場所を実行しないため。analytics と同じ設計）。`health.sh` を変えたら `setup.sh` をもう一度走らせる。

トークンのローテーション：新しい PAT を同じ手順 3 で上書きするだけ。古い PAT は GitHub 側で revoke。

## 見方・止め方

```sh
# 状態 = open Issue
gh issue list --label monitor --state open
# VPS のログ
ssh "$VPS_SSH_HOST" 'sudo tail -20 /var/log/giinrecord-monitor.log'
# 一時停止（メンテナンスで誤報させたくないとき）
ssh "$VPS_SSH_HOST" 'sudo mv /etc/cron.d/giinrecord-monitor /root/giinrecord-monitor.cron.off'   # 戻すときは逆
#   Actions 側: Actions → Monitor → … → Disable workflow（終わったら Enable）
```

メンテナンス中に作られた Issue は復旧時に自動 close される。手で close しても次の失敗で作り直される（それが仕様）。

## 失敗モード

| 症状 | 原因 | 対応 |
|---|---|---|
| Actions の Monitor が失敗、Issue も立つ | 本当に落ちている | Issue の理由を見て `docs/ops/deploy.md` 失敗モードへ |
| Monitor が失敗したが Issue が無い | 1 回目だけ失敗（2 回目で回復） | 何もしない。続くなら run のログを見る |
| `[monitor] production: tls` | certbot の自動更新失敗 | `sudo certbot renew`、`systemctl list-timers \| grep certbot` |
| `[monitor] production: data` と `[monitor] vps: site-production` が同時 | ETL か deploy-data の失敗（データが届いていない） | Actions の ETL / Deploy data |
| `[monitor] production: data` だけ（vps 側は OK） | rsync は届いたが `fetchedAt` が古い＝ETL は走ったがデータを更新していない、**または意図して止めてある**（#1230） | **まず Issue の理由を読む**（`main も古い … → ETL 側` / `… → 止めてある` / `main は新しい` / `…読めなかった`。上の表）。**`止めてある` なら ETL を見に行かない** |
| `[monitor] production: deploy` | main に `data/` が入って 30 分以上、`deploy-data.yml` が始まっていない | Actions → Deploy data を `workflow_dispatch` で起動 |
| `[monitor] production: deploy` の理由が `測れなかった` | `gh run list` が落ちた（権限・レート・障害） | **「異常なし」ではない。** run の履歴を手で見る |
| `[monitor] <env>: <check>` の本文が `no verdict` | check が判定に届く前に死んだ（probe が途中で落ちた） | **緑ではない。** run のログを見る（#1185） |
| `[monitor] production: etl` | 日次 ETL が **N 晩連続で失敗**（#1286） | **理由の step 名で分かれる。** `Run ETL` → 本物の取得失敗（Actions のログで原因を見る） / `Wait for data PR merge, then deploy` → **ETL は成功していて、データ PR が緑にならない**（PR の赤い check を見る。**ETL を見に行かない**） |
| `[monitor] production: etl` の理由が `測れなかった` | `gh run list` が落ちた／毎晩の run が 0 本（cron が止まった）／窓が N より狭い | **「異常なし」ではない。** `gh run list --workflow etl.yml` を手で見る |
| `[monitor] production: data` は閉じたのに `etl` が鳴っている | **正常な組み合わせ。** 症状（`fetchedAt`）は手当てで消えるが、機構（連続失敗）は残る（#1286） | **`etl` を信じる。** `data` が閉じたことは「ETL が直った」ではない |
| Issue に `escalated` ラベルと `— Nh 継続` | 6 時間以上続いている | **N は「倍々で更新した時点」の経過で、いまの経過とは最大 2 倍ずれる**（10 分ごとの改題で通知に埋もれさせないため。#1286。それ以前は**最初の escalate で凍っていた**ので 111.2h が「9h」と出た実例が在る）。**いまの経過は最新のコメントに在る**。優先して見る |
| log に `note: no token at …` | トークン未設置 | 初回セットアップ 3 |
| log に `note: API … HTTP 401/403` | PAT 失効・権限不足（Issues: write が要る）・リポジトリ指定漏れ | PAT を作り直す |
| log に `note: API … curl failed` | VPS からの outbound が不通 | 監視自体は続く。復旧後に自動で報告される |
| `health.sh: refusing symlinked …` | `~ubuntu/monitor` がシンボリックリンク | 消して `setup.sh` を再実行 |
| 同じ check で Issue が 2 つ | 人が title を編集した／label を外した | 片方を close。title は触らない |
| `[monitor] vps: disk` | 共用 VPS の他サイト・docker ログ・journal | `df -h`、`docker system df`、`journalctl --disk-usage`。他サイトの資産は触らない |
| `[monitor] vps: analytics` | 直近 3 日の PV 集計がぜんぶ 0、または TSV が無い | **設置済みの `daily.sh` が古くないか**を最初に見る（#1184 の実例）。`docs/ops/analytics.md` の「セットアップ／設置し直し」と失敗モード |

## やらないこと

- SaaS・外部エージェント・常駐プロセスを増やさない。VPS 側は cron と curl だけ。
- `ubuntu`（CI deploy 鍵、rrsync 限定）に権限を足さない。`latest.json` は読めるが、監視スクリプトもトークンも root のもの。
- Actions から VPS に ssh しない（deploy 鍵は rrsync 限定のまま）。VPS → GitHub の outbound のみ。
- Issue に IP・ホスト名・ユーザー名・パスを書かない。VPS のログ（パスを含む）は root だけが読める。
- 閾値（48 時間、14 日、85%、2 回連続、ETL の連続失敗 N 晩）はスクリプトの env で変えられるが、変えるなら先にテスト（`deploy/test/monitor-*.test.sh`）を直す。
  **この行に N の値を書かないのは意図的である**——**docs に書き写すと「2 つの数が同じ制約を分担する」形**
  になり、この repo はそれで 2 度壊している（#1264）。**値は `deploy/monitor/etl-streak.sh` の 1 行だけが持つ。**
  （48 時間・30 分は歴史的に散文へ書き写してあるが、**同じ理由で機械が守れていない**。
  **新しく足すものは散文に値を置かない**。）

## 変えるとき

- 外部 check は `deploy/monitor/probe.sh` と `deploy/test/monitor-probe.test.sh`（curl/openssl/gh は stub）。
- VPS check は `deploy/monitor/health.sh` と `deploy/test/monitor-health.test.sh`（docker/systemctl/df/curl は stub）。
- セットアップは `deploy/monitor/setup.sh` と `deploy/test/monitor-setup.test.sh`（`MONITOR_SETUP_PREFIX`）。
- `deploy` check は `deploy/monitor/deploy-started.sh`（同じ `monitor-probe.test.sh` が守る）。**N = 30 分の根拠は
  そのファイルの冒頭に実測（母数つき）で在る。** 変えるなら測り直してそこを書き換える。
- `etl` check は `deploy/monitor/etl-streak.sh`（同じ `monitor-probe.test.sh` が守る）。**N の根拠も
  そのファイルの冒頭に実測（母数つき）で在る。** **しきい値はそこの 1 行だけが持つ**ので、
  docs や workflow に値を書き写さないこと（#1264。`monitor-recovery-close.test.ts` が複製を検出する）。
- スケジュールは `monitor.yml`。**staging の cron を変えたら job の `if:` の文字列も同じにする。**
  **production の job には `if:` を付けないこと**（#1286。cron を選り分けると、
  その firing のぶん「鳴り止んだことに気づく機会」を捨てる。実測で 60 run 中 29 run を捨てていた）。
  **`on: workflow_run` の `workflows:` は `deploy-data.yml` の `name:` と逐語で一致していること**
  ——**綴りが違っても YAML は妥当で actionlint も通り、永久に発火しない**
  （`monitor-recovery-close.test.ts` が両側を突き合わせる）。

### GitHub Actions の cron は「予定どおり」には走らない（実測・#1185）

**閾値や safety net を設計するときの前提になるので、測った値を残す。**

- `monitor.yml`（`*/10`、production）: **直近 300 本の schedule run を見て、窓 612.3h（2026-09-08T17:26Z〜2026-10-04T05:45Z）。
  期待 3,674 本に対して実際 300 本＝実行率 8.2%。** 連続 run の間隔は p50 100.5 分 / p90 266.6 分 / max 456.6 分。
  **1 日あたり 8〜15 本**（期待 144 本）。
- `deploy-data.yml`（`30 21 * * *`、safety net）: **42 本・42 日ぶんを見て、24 時間以内に走らなかった日は 0 日。
  ただし毎回遅れる**——21:30Z からの遅れは p50 約 126 分 / 最大 479 分で、**近日は 2〜3.5 時間遅れて日付をまたいでいる**。

**だから「cron が N 分ごとに鳴る」を前提にした設計は書けない。** 10 分 cron でも**実際には 1〜7 時間空く**ので、
「M 回連続で失敗したら」ではなく **経過時間（Issue の `createdAt` から）**でエスカレーションを決めている。
