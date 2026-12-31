# 配信の運用（web コンテナ + ホスト nginx、staging / production）

Issue #85・#939。構成と初回セットアップは `deploy/README.md`。ここは日常運用（リリース手順）と障害時の手順。

## 環境とワークフロー（#939）

| 環境 | URL | 配信元 | コード | データ |
|---|---|---|---|---|
| staging | https://staging.giinrecord.jp | `web-staging`（127.0.0.1:8083）← `/var/www/giinrecord/staging` | `main` への push で自動（`deploy-staging.yml`） | 自動（`deploy-data.yml`） |
| production | https://giinrecord.jp | `web`（127.0.0.1:8081）← `/var/www/giinrecord/site` | 手動リリース（`release.yml`、成功時にタグ `released` を更新） | 自動（`deploy-data.yml`：コードは `released`、`data/` は `main`） |

- 3 つとも再利用ワークフロー `deploy-site.yml` を呼ぶだけ。違いは Environment・`SITE_ORIGIN`・rsync 先・（production-data だけ）`data_ref: main` の overlay。
- **`deploy-site.yml` はビルドしない**（#1137）。`build-site.yml`（`pnpm build` → `upload-artifact`）を
  **`secrets:` を 1 つも渡さずに**呼び、`deploy` job が `download-artifact` → `rsync` する（部品の `assets/` を先に置き、残りと古いファイルの削除は後）。
  **`main` に入ったコードは deploy 鍵の無い runner で走る**——`deploy-staging.yml` は `push: branches:[main]` で
  承認なしに走るので、ビルドと鍵が同じ場所に在ると `vite.config.ts` に 1 行入れるだけで鍵が取れた。
- staging ビルド（`SITE_ORIGIN=https://staging.giinrecord.jp`）は `robots.txt` が `Disallow: /`、全ページに `<meta name="robots" content="noindex, nofollow">`（`apps/web/app/lib/seo.ts`）。さらにコンテナの `site.conf` が Host `staging.giinrecord.jp` に `X-Robots-Tag: noindex, nofollow` を付ける。
- GitHub Environment：`staging`、`production`、`production-data`。
  **`DEPLOY_*` 4 件は environment secret ではなく repository secret である**（#1137。2026-09-30 実測:
  `repos/uonoko1/giinrecord/actions/secrets` が 5 件、3 つの environment の `secrets` はすべて `total_count=0`）。
  **ここには以前「3 つとも同じ `DEPLOY_*` secrets」と書いてあり、それを「environment から来る」と読んだ結果、
  #1137 の最初の直しが鍵を遠ざけていなかった。** environment は**デプロイの記録**として付けている。
- **呼び出し元は `secrets: inherit` を使わない**（#1137）。`DEPLOY_*` 4 件を名指しで渡し、
  `deploy-site.yml` 側も `workflow_call.secrets` で 4 件だけを宣言する。`inherit` は
  **宣言していない secret まで**呼び先の全 job に流すので、`build-site.yml` でも鍵が読めてしまう。
- **承認（required reviewers）は 3 つとも置いていない**（#659。2026-09-08 実測。`gh api repos/uonoko1/giinrecord/environments` の `protection_rules` が 3 つとも `[]`）。
  **したがって Release は押した人がそのまま本番に出す**——**承認待ちにはならない。**
  置いていない理由は 3 つ:
  - **承認するのは同じ人**（リポジトリの持ち主）なので、二重チェックにならない
  - **`production-data` は既に承認なしで毎日データを本番に出している。** コードだけ承認を要求する非対称に実質的な意味がない
  - **止める価値があるのは「CI が緑でない ref を出そうとしたとき」だが、`release.yml` は `workflow_dispatch` で任意の ref を取るので承認では防げない**（下の「main の保護設定」のとおり branch protection とは無関係に動く）
  **守りは CI の必須 4 件だけである**——「承認があるから安全」と思って他を緩めないこと。

### リリース手順（production）

1. staging（https://staging.giinrecord.jp/）で確認する。`main` の最新は push 後数分で出ている（Actions → Deploy (staging)）。
2. Release を起動する。**CLI（PO はこちら）:**
   ```sh
   gh workflow run release.yml --ref main -f ref=$(git rev-parse origin/main)
   gh run list --workflow release.yml --limit 1     # run id を見る
   gh run watch <run id>                            # 完了まで見る（実測 1〜2 分）
   ```
   `--ref main` は**ワークフロー定義をどの枝から読むか**、`-f ref=…` が**リリースする ref** で、別物。
   GUI なら Actions → **Release** → Run workflow。`ref` は既定 `main`（タグや **40 桁のフル SHA** も可）→ Run。
   - **短縮 SHA は通らない**（2026-09-05 に実際に失敗）。`actions/checkout` は `ref` を
     `+refs/heads/<ref>*:…` の形で fetch するので、**ブランチ名・タグ名・フル SHA しか解決できない。**
     短縮 SHA を渡すと `The process '/usr/bin/git' failed with exit code 1` で 3 回リトライして落ちる
     （**checkout の失敗なので、原因がリリース内容だと誤読しやすい**）。
     上の `$(git rev-parse origin/main)` は 40 桁を出すので、この罠を踏まない
     （`git rev-parse --short` にしないこと）。**渡す前に `git fetch origin` すること**——
     `origin/main` は手元のリモート追跡枝なので、fetch していなければ古い SHA を出す。
3. **承認待ちにはならない**（上のとおり reviewers は置いていない）。起動するとそのまま本番に出る。
4. 完了後 https://giinrecord.jp/ で確認（title『議員レコード』、`curl -sI https://giinrecord.jp/ | grep -i x-robots-tag` が空、sitemap の `<loc>` が `https://giinrecord.jp/`）。

ロールバックは「前の SHA を `ref` にして Release」（**フル SHA で**。上記のとおり短縮形は通らない）。

## main の保護設定（#521）

`main` は branch protection で守られており、**必須チェック 4 件（`check` / `gitleaks` /
`forbidden-patterns` / `audit`）を通さないと入らない**。2026-09-06 までは `enforce_admins` が
`false` で、**管理者（PO）だけは 1 件も通さずに直 push できていた**。実際にそれで 3 コミット入っている
（#521）。`enforce_admins` を `true` にして塞いだ。

**push が拒否されたかどうかは、`remote:` の行ではなく終了コードで見る。**
素通りできていたときの push は**成功**していて、こう出ていた（拒否ではない）:

```
remote: Bypassed rule violations for refs/heads/main:
remote: - 4 of 4 required status checks are expected.
```

いまは同じ push がこうなる（実測。終了コード 1、`main` は動かない）:

```
remote: error: GH006: Protected branch update failed for refs/heads/main.
remote: - 4 of 4 required status checks are expected.
 ! [remote rejected]   HEAD -> main (protected branch hook declined)
```

### 設定が弱まっていないかの見張り

branch protection は**このリポジトリの中身ではない**ので、弱めても diff にもレビューにも CI にも出ない。
`.github/workflows/branch-protection.yml` が**毎日**（06:23 JST）
`deploy/monitor/branch-protection.sh` を走らせ、弱まっていれば
Issue `[monitor] repo: main の保護設定` を開く（直れば自動で閉じる）。
見張っているのは `enforce_admins` / `strict` / **必須チェック 4 件の名前と、それを報告するアプリ** /
`allow_force_pushes` / `allow_deletions` / `restrictions`（名指しのアカウントに push を許す設定）/
`bypass_pull_request_allowances`。手元で確かめるなら:

```sh
bash deploy/monitor/branch-protection.sh uonoko1/giinrecord main
```

### 緊急時（本番が壊れていて hotfix を急ぐとき）

**まず「main を直す」以外で済まないか見る。** 本番の切り戻しは main を触らずにできる:

- **リリースの巻き戻し**が最短。Actions → Release に**ひとつ前のフル SHA** を渡す（上の「リリース手順」）。
  `release.yml` は `workflow_dispatch` で任意の ref を取るので、**branch protection とは無関係**に動く。
- `deploy/` の反映（`/opt/giinrecord` の `git pull`）も main への push を必要としない。

**それでも main を直す必要があるとき**は、PR を作って**必須チェックが緑になってからマージする**
（`scripts/po/merge-when-green.sh <pr>`）。CI は数分で終わる。

**CI の完了を待てないほど急ぐ場合だけ**、保護を一時的に外す。**外したら必ず戻す**:

```sh
# 1. 外す（管理者のみ）
gh api -X DELETE repos/uonoko1/giinrecord/branches/main/protection/enforce_admins
# 2. 直す・push する
# 3. すぐ戻す（戻し忘れは翌朝の branch-protection.yml が Issue で知らせる）
gh api -X POST   repos/uonoko1/giinrecord/branches/main/protection/enforce_admins
gh api repos/uonoko1/giinrecord/branches/main/protection --jq .enforce_admins.enabled   # → true
```

**戻し忘れても気づける**のがこの手順の要点で、`enforce_admins` が false のまま朝を迎えると
Issue が開く。**「気をつけて戻す」には頼らない。**

なお、この見張りが読めなかったとき（API 障害・権限喪失・保護そのものの消失）は
**必ず落ちる**（「読めない」を ok に倒さない）。そのとき gh のエラー文は
**Issue 本文に転記しない** — 認証情報が混ざりうるため、理由は run のログ側に置く。

### 見張りが「読めない」と言うとき（#540）

**「保護が弱まっている」と「保護を読めなかった」は別の Issue になる。**

| 検査の終了コード | Issue タイトル | 意味 |
|---|---|---|
| 1 | `[monitor] repo: main の保護設定` | **設定が実際に弱い。** 本文に該当の設定が出る |
| 2 | `[monitor] repo: main の保護設定を読めない` | **判定できていない。** 弱いとは限らない |

**失敗の理由は Issue 本文に出さない**（gh の API エラーに認証情報が混ざりうるため）。
**run のログ（stderr）に出る。**

**原因は権限で、`GITHUB_TOKEN` では読めない**（2026-09-06 実測。#521 のマージ直後に Issue #540 が開いた）。

**`permissions:` に `administration: read` を足しても解決しない。** 実測すると GitHub は
ワークフローを**構文として拒否**する:

```
HTTP 422: failed to parse workflow: (Line: 31, Col: 3): Unexpected value 'administration'
```

`administration` は `GITHUB_TOKEN` の `permissions` に**存在しないキー**で、書くと
**この workflow 自体が一切動かなくなる**。**書かないこと。**

**したがって fine-grained PAT が要る（人間の作業）。** 作り方:

1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token
2. **Repository access**: `uonoko1/giinrecord` のみ
3. **Repository permissions**: `Administration: Read-only` と `Issues: Read and write` **だけ**
   （それ以外は No access。**書き込み権限を与えない**）
4. 有効期限を設定し、期限を `docs/ops/board.md` に控える
5. リポジトリの Settings → Secrets and variables → Actions に **`BRANCH_PROTECTION_TOKEN`** として置く

**5. は `gh` でできる**（#790。**画面での操作は 1〜4 だけ**）。手順を読み上げ、置いて、
ワークフローを起動して結果まで見るところまでを 1 コマンドにしてある:

```sh
bash scripts/human-tasks.sh --yes --set-token     # 打ってから、トークンを貼って Enter
```

**トークンは引数では渡せない**（`sudo` と同じ理由で、シェルの履歴と `ps` に残る）。
**標準入力か環境変数 `BRANCH_PROTECTION_TOKEN` だけ。** `gh secret set` にも
**`--body` 系のフラグを一切付けずに**標準入力から渡すので、コマンド行にも出ない
（**`--body-file -` は誤り**。そんなフラグは無く `unknown flag` で失敗する。
**`--body -` も誤り**で、リテラルの `-` が secret として保存される。いずれも #786 で実測）。**`#155` の VPS 監視用 PAT は別物**
（`/etc/gikailog/monitor.token`。`docs/ops/monitoring.md`）。

**ワークフロー側の変更は要らない。** `.github/workflows/branch-protection.yml` は既に
`${{ steps.app.outputs.token || secrets.BRANCH_PROTECTION_TOKEN || secrets.GITHUB_TOKEN }}` を使っており、
secret を置いた次の実行から自動的にそちらを使う。置くまでは `GITHUB_TOKEN` に落ちて
exit 2（読めない）を報告し続ける。

**この PAT の代わりに GitHub App の installation token でも読める**（software-factory 決定 0013。
式の先頭の `steps.app.outputs.token` がその経路で、**App を置いていなければ step ごと飛んで空になり、
この PAT に落ちる**）。**App を置くなら、上の 1〜5 の PAT の作業は要らない**——
置くのは variable `FACTORY_APP_ID` と secret `FACTORY_APP_PRIVATE_KEY` の 2 つだけで、
**ブラウザで PAT を作る作業が消える**。手順は `docs/ops/monitoring.md`「GitHub App でも読める」。
**PAT を置いてある運営は何も変わらない**（App を置くまで PAT が使われ、両方在れば App が勝つ）。

置いたあと `gh workflow run branch-protection.yml` を1回叩き、
`ok branch-protection: main は保護されている` が出ること、
Issue `[monitor] repo: main の保護設定を読めない` が**自動で閉じる**ことを確認する。

**PAT を置くまでの間も、ワークフローは消さないこと。**
「読めない」ことを検出して別の Issue で報告する状態のほうが、**何も見ていない状態より良い**。

**必須チェックの一覧と `.github/workflows` の job 定義の突き合わせ**（#521 → #541 で双方向化）:
`packages/etl/test/branch-protection-jobs.test.ts` が、bash の sed/grep ではなく
YAML のインデント規則で job を数え上げ、**双方向**に突き合わせる:
(A) pull_request で走る job のうち、許容リスト（`docker-web` / `stale-base` /
`stale-base-net-deletions` / branch-protection.yml 自身の `guard`）に無いものは
全部必須チェックに入っている、
(B) 必須チェックの各要素は実在する job に対応している。

**#1162 で 1 つ足した**: **`merge-when-green.sh` が「必須でない」と呼んでいる job 名の本文に、
「赤いなら絶対に通してはいけない」検査の起動が混ざっていないこと。**
**check-run 名は job 名なので、step をどう置くかが `--allow-nonrequired-red` の
効く範囲を決める**——`ci.yml` だけを読んでも、`merge-when-green.sh` だけを読んでも分からない。
job を**改名**しても**丸ごと消して**も、どちらも落ちることを実測済み
（旧 bash 版は「消す」方向だけ通ってしまっていた——消すと突き合わせる側の集合が痩せ、
部分集合の判定が自動的に満たされるため。#521 の review が見つけた）。
許容リストと `deploy/monitor/branch-protection.sh` の `REQUIRED_CHECKS` もハードコードして
固定してあるので、両方を同時に痩せさせる形（#521 review で実際にあった）も落ちる。

## Environment の保護設定（#661）

**`production` / `production-data` / `staging` の `protection_rules` は 3 つとも空**——これが
**記録された意図**（#659 の案A。理由は上の「環境とワークフロー」に書いてある）。

**なぜ見張りが要るか:** Environment の設定は **GitHub の設定**であって、このリポジトリの中身ではない。
**いまは 3 つとも置いていない**が、設定画面で承認ルールを付けるのは 1 クリックで、
**diff にもレビューにも CI にも一切現れない。**
#660 は「承認は置いていない」を文書に書いたが、その担当者自身がこう申告している——
「**誰かが設定画面で承認ルールを付けても、この PR のテストは緑のまま通ります。**」
（**置いていない**という実態そのものは #659 の実測どおり変わっていない。変わりうるのに誰も見ていなかった、という話である。）
branch protection とまったく同じ穴で、同じ形で塞いである。

**両方向を見る**（branch protection と違う点）:

| 起きたこと | 何が困るか |
|---|---|
| ルールが**付いた** | そのデプロイが人の操作を待って**止まる**。`production-data` は日次なので**毎日**止まり、数週間前の設定変更と誰も結びつけられない |
| ルールが**消えた** | 意図が「置く」に変わっていた場合、通すはずの関門が黙って無くなる |

だから「ルールが無ければ良い」ではなく、**`deploy/monitor/environment-protection.sh` の
`EXPECTED_RULES` に書いた意図と一致するか**を見る。

### 見張り（`environment-protection.yml`）

毎日 06:41 JST に `deploy/monitor/environment-protection.sh` が
`gh api repos/{owner}/{repo}/environments` を読み、意図と食い違えば Issue を開く（直れば自動で閉じる）。

| 検査の終了コード | Issue タイトル | 意味 |
|---|---|---|
| 0 | （両方閉じる） | 意図どおり |
| 1 | `[monitor] repo: Environment の保護設定` | **実際に食い違っている。** 本文に該当の environment とルールが出る |
| 2 | `[monitor] repo: Environment の保護設定を読めない` | **判定できていない。** 食い違っているとは限らない |

**失敗の理由は Issue 本文に出さない**（gh の API エラーに認証情報が混ざりうるため）。**run のログ（stderr）に出る。**

**PAT は要らない。** branch protection と違って、この endpoint は**既定の `GITHUB_TOKEN`
（`permissions: contents: read` のみ）で読める**——2026-09-08 に実測した
（run 34218226742: `rc=0` / `total_count 3`）。**人間待ちは無い。**
それでも読めなくなったら（権限が絞られた・API 障害）exit 2 として報告する。**黙って緑にはしない。**

手で走らせるとき:

```sh
gh workflow run environment-protection.yml
gh run list --workflow environment-protection.yml --limit 1
```

### 意図そのものを変えるとき（承認を「置く」に変える）

**#659 は「置かない」と決めたが、変える判断もありうる。** そのときの手順:

1. `deploy/monitor/environment-protection.sh` の `EXPECTED_RULES` を直す
   （**いまは 3 つとも置いていない**ので値は空。置くと決めたなら `[production]="required_reviewers"` の形にする。
   値は API の `type` を空白区切りで並べたもの）
2. GitHub → Settings → Environments で実際の設定を変える
3. **このドキュメントの上の記述を直す**（「3 つとも空」と書いてある箇所と「環境とワークフロー」の節）
4. `deploy/test/environment-protection.test.sh` の `t_table_contents_pinned` が表の中身を
   **別の場所に**固定しているので、そちらも直す（片方だけ痩せさせても通らないようにしてある）

**順番はどれからでもよいが、1 と 2 の間はこの見張りが Issue を開く**（それが正しい振る舞い）。

### 日次データ（`deploy-data.yml`）

起動する経路は 3 つある。

| 起動 | いつ | staging | production-data |
|---|---|---|---|
| `gh workflow run`（`etl.yml` / `districts.yml` / `local-assemblies.yml` が data PR のマージ直後に叩く） | bot のデータ更新 | 配る | 配る |
| `on.push`（`branches: [main]`, `paths: ["data/**"]`、#995） | **人が `data/` を含む PR をマージしたとき** | 配らない（同じ push で `deploy-staging.yml` が配るため） | 配る |
| `schedule`（`30 21 * * *` = 06:30 JST） | 安全網 | 配る | 配る |

**`on.push` は #995 で足した。** それ以前、**人が `data/` を含む PR をマージしても何も起動しなかった**——
bot のマージ（`GITHUB_TOKEN`）は push イベントを起こさないので、
起動していたのは bot の `gh workflow run` と安全網の cron だけだった。
`origin/main` の全履歴で測ると、`data/` を触る 85 コミットのうち **29 本が人のマージ**で、
その 29 本が deploy-data で公開されるまで **中央値 9.70h / p90 21.62h / 最大 27.99h**（29 本中 17 本が 6h 超）待っていた。
**「最悪 24 時間」ではない**——安全網の cron の run が失敗・キャンセルされると 24h を超える。

**二重起動はしない**（実測）。`deploy-staging.yml` は既に `on: push: branches: [main]` を持つので、
その run 履歴が「どのマージが push を起こしたか」の実測になる。
直近 400 run が覆う窓（2026-09-02T20:05Z〜2026-09-24T17:56Z）内の `data/` コミット 47 本のうち、
**bot の 22 本は push run が 0 件、人の 25 本は 25 件**だった。

- **staging** は `main` をそのままビルドする（従来どおり）。
  ただし **push 起動のときだけ skip する**（`if: github.event_name != 'push'`）——
  同じ push で `deploy-staging.yml` が同じ SHA から同じものを配るので、走らせると 2 回ビルドして 2 回 rsync することになる。
  両者は `deploy-site.yml` の concurrency group `deploy-vps` で直列化されるので害は無いが、待ち行列が 1 本ぶん伸びるだけ無駄である（deploy ジョブの実測 73〜106s）。
- **production** は「最後にリリースしたコード + `main` の `data/`」をビルドする（#134）。`main` にマージ済みで未リリースのコードは日次データと一緒に本番へ出ない。
  1. `resolve` ジョブが `scripts/ci/released-ref.sh resolve` で `refs/tags/released` に書かれた SHA を取る（タグが無ければ `main`。初回 Release 前のフォールバック）。
  2. `deploy-site.yml` が `build-site.yml` を呼び、そこがその SHA を checkout し、`data_ref: main` で `released-ref.sh overlay main`（`data/` を丸ごと main のものに置き換える。追加も削除も反映、`data/` 以外は触らない）→ `pnpm build` → artifact。`deploy-site.yml` の `deploy` job がそれを受け取って rsync（#1137）。
- タグ `released` は **Release が成功したときだけ** `release.yml` の `released-tag` ジョブが REST API（`GITHUB_TOKEN`、`contents: write`）で動かす（`production` environment の外で走るので deploy secrets を持たない）。ロールバックで古い SHA を Release すればタグもそこへ戻る。
- タグが指すのは commit ではなく、**SHA（40 桁）を中身に書いた blob**。GitHub は、`.github/workflows/` が main の先頭と違う commit を `GITHUB_TOKEN` が指すのを 403 で拒む。commit を直に指すと、ワークフローの変更をまたぐロールバックでタグだけが新しい版に残り、次の deploy-data がその版を本番に戻してしまう（[2026-12-29 の実例](https://github.com/uonoko1/giinrecord/actions/runs/52504669177)）。
- 手で打ち直すなら次のとおり（次の deploy-data から効く）。`<sha>` は 40 桁で書く。短い SHA や枝の名前だと deploy-data の `resolve` が止まる。

  ```sh
  git push -f origin "$(printf %s <sha> | git hash-object -w --stdin):refs/tags/released"
  ```
- 確認：Actions → Deploy data の Summary に `production code ref: <sha>` と `deployed ref <sha> + data/ from main` が出る。いまのタグの SHA は `git fetch -q origin refs/tags/released && git cat-file -p FETCH_HEAD`。
- 注意：`released` が示す SHA には `scripts/ci/released-ref.sh` が含まれている必要がある（#134 以前の SHA を Release するとタグは動くが次の deploy-data が overlay ステップで失敗する。その場合は新しい SHA を Release し直す）。

### 一次資料リンクの死活（`link-check.yml`、#646）

週1回（月曜 06:00 JST）自動で走る。**手で走らせるとき:**

```sh
gh workflow run link-check.yml --ref main
gh run list --workflow link-check.yml --limit 1
```

入力は無い（`workflow_dispatch:` だけ）。747 件で 20 分あまりかかる見込み。落ちると、種類ごとに別の Issue が立つ。直ったら人が閉じる。

| Issue の件名（末尾はどれも「（link-check.yml）」） | 意味 | することは |
|---|---|---|
| 一次資料リンクが 404 を返している | サイトは答えているが、資料が開けない（404・410・403 など） | 移動先を確かめて ETL を流す |
| 一次資料のサイトが止まっていて、リンクが開けない | 5xx か、届かない | 復旧を待つ |
| 一次資料リンクの確認が最後まで終わらなかった | 時間切れか、スクリプトの失敗 | 実行のログを見る |

**配信ではなくデータの出典を見るもの**なので、サイトの死活を見る `monitor.yml` とは別にしてある。

## 構成の要点

- 静的ファイルは `deploy-site.yml` が `rsync`（`--delete-after`）で `/var/www/giinrecord/site/`（production）と `/var/www/giinrecord/staging/`（staging）に置く（所有者 `ubuntu`）。**ここは変えない**。
- それぞれを `web` / `web-staging` コンテナ（`nginx:alpine`、`deploy/docker-compose.yml`、同じ `site.conf`）が**読み取り専用**で bind mount し、`127.0.0.1:8081` / `127.0.0.1:8083` だけに公開する。
- ホスト nginx（共用。他サイトも同居）は `server_name` ごとの block で TLS を終端し `proxy_pass` するだけ（`deploy/nginx-host-proxy.conf`、`sites-available/giinrecord.conf` と `giinrecord-staging.conf`）。SPA fallback・キャッシュ・セキュリティヘッダ・staging の noindex は全部コンテナ側 `deploy/nginx/site.conf`。
- www→apex：ホスト側 `:80` block は www も apex も `https://giinrecord.jp` へ 301（テンプレートで定義。certbot の `--redirect` は使わない）。`:443` は両ホスト名を proxy し、https の www→apex 301 はコンテナの `site.conf`（#141）。
- 権限：`ubuntu`（CI の rsync 鍵）は docker を触れない。docker のインストールと `docker compose` は人間が sudo／docker 権限で行う。
- デプロイでコンテナの再起動は不要（bind mount なので rsync 直後から新ファイルが配信される）。**ただし `site.conf` / `docker-compose.yml` の変更は `git pull` だけでは反映されない**：bind mount した単一ファイルは `git pull` で inode が変わり、コンテナは古い inode を掴んだまま。必ず `docker compose ... up -d --force-recreate`（setup 系スクリプトは常にこれを付ける、#141）。

## CSP の方針（#168、#194）

`deploy/nginx/site.conf` の `Content-Security-Policy`：

```
default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; script-src 'self' 'unsafe-inline'; connect-src 'self'
```

- **外部ホストはどの directive にも書かない**（#168 でフォントを自サイト配信にして以来。第三者送信ゼロ）。`packages/etl/test/deploy-docker.test.ts` が `https?://` を含まないことを検査する。
- **`script-src` は `'self' 'unsafe-inline'`**（#194）。React Router のプリレンダリング HTML は inline `<script>` を 8 個持つ（hydration context の `window.__reactRouterContext`、`themeInit`、install capture）。`'self'` だけだとこれが全部遮断され、本番でハイドレーションが起きず検索・郵便番号・テーマ切替・比較が動かなかった（2026-08-24 の障害）。
- **ハッシュ方式（`'sha256-…'`）は採らない**：hydration context はページごと（loader data）・ビルドごとに中身が変わるので 1,100 ページ × ビルドごとのハッシュ一覧を nginx に渡すことになり維持できない。nonce は動的サーバが要る（静的配信 + nginx では不可）。ユーザー生成コンテンツが無い静的サイトなので inline 許可の実害は小さい。`'unsafe-eval'` は許可しない。
- **ヘッダだけでは検出できない**ので、CI の `docker-web` ジョブは URL smoke の後に `pnpm --filter web browser-check -- --url http://127.0.0.1:8081`（`apps/web/scripts/browser-check.ts`、Playwright chromium）を実行する：`/`・`/members/`・`/rollcalls/`・議員ページ 1 つを開き、console error と `securitypolicyviolation` が 0、`/members/` の検索入力で行数が減ることを確認。
- **本番反映後の確認（PO）**：VPS で `git pull && docker compose -f deploy/docker-compose.yml up -d --force-recreate` の後、手元で `pnpm --filter web exec playwright install --with-deps chromium`（初回のみ）→ `pnpm --filter web browser-check -- --url https://giinrecord.jp`。

## 改名の移行（gikailog → giinrecord）

VPS 上のパス・conf・cron・compose project はすべて `giinrecord` 名（`/opt/giinrecord`、`/var/www/giinrecord/site`、`sites-available/giinrecord.conf`、`conf.d/giinrecord-noip-log.conf`、`cron.d/giinrecord-analytics`、コンテナ `giinrecord-web-1`）。旧名（`gikailog`）が残っているホストでは `deploy/go-live.sh` の step 0（`migrate_legacy()`）が冪等に移行する。前回の `seiji-kiroku` → `gikailog`（#119）と同じ手口で、扱う旧名は 1 段（`gikailog`）だけ。

**中身ごと `mv` するもの**（新パスが既にあれば旧を残して警告するだけ。上書きも併合もしない）:

| 旧 | 新 |
|---|---|
| `/opt/gikailog` | `/opt/giinrecord` |
| `/var/www/gikailog`（`site` / `staging`） | `/var/www/giinrecord` |
| `/usr/local/lib/gikailog-analytics` | `/usr/local/lib/giinrecord-analytics` |
| `/usr/local/lib/gikailog-monitor` | `/usr/local/lib/giinrecord-monitor` |
| `/usr/local/lib/gikailog-cloudflare-allowlist.sh` | `/usr/local/lib/giinrecord-cloudflare-allowlist.sh` |
| `/etc/gikailog/`（`monitor.token` を含む） | `/etc/giinrecord/` |
| `/var/lib/gikailog-monitor/`（open-issue 状態） | `/var/lib/giinrecord-monitor/` |
| `/var/log/gikailog-monitor.log` / `-analytics.log` | `/var/log/giinrecord-monitor.log` / `-analytics.log` |
| `/var/log/nginx/gikailog{,-staging}.{access,error}.log` | `/var/log/nginx/giinrecord{,-staging}.…` |

**削除するもの**（新名は各 setup スクリプトが書き直す。残すと二重に効く）:

- `conf.d/gikailog-noip-log.conf` — 残すと `log_format noip` が二重定義になり `nginx -t` が "duplicate log_format" で落ちる
- `snippets/gikailog-cloudflare-allow.conf` — 誰も include しない死んだファイルになる
- `cron.d/gikailog-analytics`・`gikailog-monitor`・`gikailog-cloudflare-allowlist` — 残すと新旧が同時に走り、監視 Issue の二重オープン・集計の二重実行になる
- 旧 compose project `gikailog`（ネットワーク `gikailog_default`）が残っていれば `docker compose -p gikailog down --remove-orphans`。落とさないと旧コンテナが 127.0.0.1:8081 / 8083 を掴んだままで `ensure_port_free` が exit 1 する

**`migrate_legacy()` では扱えない手作業**（step 0 が毎回チェックリストとして印字する）:

1. `~ubuntu/.ssh/authorized_keys` — CI の deploy 鍵の `command="/usr/bin/rrsync /var/www/gikailog"` を `/var/www/giinrecord` に、鍵コメント `gikailog github-actions deploy` を `giinrecord github-actions deploy` に書き換える。直さないと **deploy の rsync が rrsync に拒否されて全部失敗**し、さらに `deploy/ops-user-setup.sh:26` の `grep -q 'giinrecord github-actions'` が偽になって rrsync 制限が黙って適用されなくなる。
2. `/etc/giinrecord/monitor.token` — `mv` は自動化されているが、fine-grained PAT なので移行後に `sudo ls -l /etc/giinrecord/monitor.token`（600、root）で存在と権限を確認する。失われると `health.sh` はフェイルソフトし、**無言で監視が効かなくなる**。
3. 本番の nginx conf は certbot 管理 + 手編集で、`vps-setup.sh` は書き換えない設計。`sites-available/giinrecord.conf` への改名と certbot の管理対象名の整合は手作業。
4. Cloudflare ダッシュボード — Access Application 名 `gikailog staging`、Service Token 名 `gikailog-monitor`（`docs/ops/staging-access.md`）。リポジトリからは触れない。Service Token 名の変更はトークン再発行を伴う。
5. OS ユーザー `gikaiops` → `giinops`（**2026-09-01 に完了**、#336）— `ops-user-setup.sh` は冪等に「作る」だけで旧ユーザーを消さないので、そのまま実行すると sudo 可能な運用ユーザーが 2 つ並存する。**実際この移行は途中で止まり、`gikaiops` が `NOPASSWD:ALL` を持ったまま数日生きていた**（しかも同じ鍵でログインできた）。`giinops` をどれだけ絞っても迂回できる状態だったので、`giinops` の allowlist 化（#333）は単体では意味を成していなかった。**新ユーザーを絞ったら、旧ユーザーを消すまでが1つの作業。**「新ユーザー作成 → 鍵移行 → 動作確認 → 旧ユーザー削除 + `/etc/sudoers.d/90-gikaiops` 削除」の 4 段で行う。sudoers は `visudo -cf` で検証し、別セッションで root を開いたまま作業する。

**順序**（1 つ抜けるとデプロイか監視が黙って死ぬ）: `go-live.sh` を実行（step 0 が上表を処理し、compose を落とす）→ `authorized_keys` を書き換え → `deploy/cloudflare-allowlist.sh --install-cron` を新名で実行（先に走らせないと `vps-setup.sh` の `ensure_cf_snippet` が fail-closed で `deny all;` を書き、staging が全 403 になる）→ `go-live.sh` の残り step が `vps-setup.sh` / compose up / analytics を新名で作る → `deploy/monitor/setup.sh` を再実行。

**消さないもの（重要）**: `sites-{available,enabled}/gikailog.conf` と `gikailog-staging.conf`。**ファイル名が旧称なだけで、中身は旧ドメインを 301 する現役の設定**であり、残骸ではない。

```
$ ls /etc/nginx/sites-enabled/          # VPS 実測 2026-08-26
giinrecord.conf          → server_name giinrecord.jp          （現行の配信）
gikailog.conf            → server_name gikailog.jp            （旧ドメインの 301）
giinrecord-staging.conf  → server_name staging.giinrecord.jp
gikailog-staging.conf    → server_name staging.gikailog.jp    （旧ドメインの 301）

$ curl -sSI https://gikailog.jp/members/
HTTP/1.1 301 Moved Permanently
Location: https://giinrecord.jp/members/
```

4 つとも有効で、**`server_name` が違うので重複していない**（同一 `server_name` の 443 が 2 つできるという心配は当たらない）。#192 で旧ドメインは 1 年維持（2027-08 まで）と決めているので、**消すと旧 URL からの転送が止まる**。`migrate_legacy()` はこの 4 つに触れず、`deploy/test/go-live.test.sh` の「旧ドメイン 301 の conf は消さない」が削除の再混入を防ぐ。

> 不揃い: `sites-enabled/gikailog.conf` だけ実ファイルで、他 3 つはシンボリックリンク（実測）。動作に影響はないので本 PR では揃えていない。

**手で触らないもの**: 旧ドメイン `gikailog.jp` の certbot 証明書とコンテナ側の 301（`deploy/nginx/site.conf`。#192 で 1 年維持と決めた。2027-08 までは撤去しない）。`/var/log/nginx/gikailog.access.log.1` 以降の logrotate 済み過去世代（14 日で自然に消える。その間 `daily.sh` の集計対象からは外れ、改名日をまたぐ 1 日分は欠測しうる）。

テストは `bash deploy/test/go-live.test.sh`（`GO_LIVE_PREFIX` で全パスを一時ディレクトリ配下に、docker 等はスタブ）。

## よく使うコマンド（VPS 上、docker 権限のあるユーザー）

```sh
cd /opt/giinrecord
docker compose -f deploy/docker-compose.yml ps                 # State: running (healthy) を確認
docker compose -f deploy/docker-compose.yml logs --tail 50     # コンテナの nginx ログ（IP を含む。共有・保存しない）
docker compose -f deploy/docker-compose.yml up -d --force-recreate   # 設定変更後（git pull 後）。--force-recreate 必須（bind mount の inode）
docker compose -f deploy/docker-compose.yml restart web            # staging は web-staging
docker compose -f deploy/docker-compose.yml pull && docker compose -f deploy/docker-compose.yml up -d   # イメージ更新
curl -sI http://127.0.0.1:8081/ | head -1                      # コンテナ直叩き（staging は 8083）
curl -sI https://DOMAIN/ | grep -i -E "content-security|x-frame" # 外から見たヘッダ（**トップだけ見ても足りない**。下記）
# ヘッダは location ごとに確かめる（#482）。add_header は継承されず、Cache-Control を持つ
# /assets/ /data/ /fonts/ は自前で持っていないと丸腰になる。実際 #482 以前はそうなっていた。
for p in / /data/meta.json "$(curl -sS https://DOMAIN/ | grep -oE '/assets/[A-Za-z0-9._-]+\.js' | head -1)"; do
  echo "== $p"; curl -sSI "https://DOMAIN$p" | grep -icE 'content-security|permissions-policy|x-frame|x-content-type|referrer-policy'
done   # それぞれ 5 が出れば正しい
```

## 設定を変えるとき

1. `packages/etl/test/deploy-docker.test.ts`（ヘッダ・キャッシュの固定値）と `apps/web/app/lib/smoke-url.ts`（URL モード smoke の期待値）を先に直す。
2. `deploy/nginx/site.conf` / `deploy/docker-compose.yml` を変更。CI の `docker-web` ジョブが `compose config → up → smoke --url → browser-check --url`（Playwright）で検証する。
3. マージ後、VPS で反映する（`up -d` だけでは古い `site.conf` のまま）。`/opt/giinrecord` は root 所有なので `sudo` が要る。`giinops` はこの 2 コマンドだけ NOPASSWD 許可されている（#333）ので、手元から非対話で叩ける:

   ```sh
   ssh giinops@<host> 'sudo -n git -C /opt/giinrecord pull \
     && sudo -n docker compose -f /opt/giinrecord/deploy/docker-compose.yml up -d --force-recreate'
   ```

   **`giinops` は `ssh config` の alias ではない**（2026-09-06 に 3 往復した）。
   `Host giinops` を書いていない端末では `ssh giinops@<host>` が
   **`Permission denied (publickey)`** で弾かれる——鍵が無いのではなく、
   **どの鍵を出すかが決まらない**ため。`~/.ssh/config` にこう足しておく:

   ```
   Host giinops
       HostName <VPS の IP>
       User giinops
       IdentityFile ~/.ssh/sakura-vps/id_ed25519
       IdentitiesOnly yes
   ```

   足していない端末では `-i ~/.ssh/sakura-vps/id_ed25519 -o IdentitiesOnly=yes` を明示する。
   **鍵は `ubuntu` と同じもので、ユーザー名だけが違う。**
   **旧ユーザー `gikaiops` は鍵が無効化済み**（2026-09-06 に実測。`Permission denied`。#336 の懸念は解消）。

   `ubuntu` でやる場合はパスワード sudo なので `ssh -t`（TTY）が必要。
4. ホスト側 `deploy/nginx-host-proxy.conf` を変える場合は `vps-setup.sh` の heredoc も同じ内容にする（テストが同一性を検査）。反映は `sudo bash deploy/vps-setup.sh giinrecord.jp`（staging は `staging.giinrecord.jp 8083`）の再実行。**certbot 管理の conf（`# managed by Certbot` を含む、#141 以前に構築したホスト）は書き換えず `proxy_pass` のポートだけ合わせる**ので、そのホストでは `sudo nano /etc/nginx/sites-available/giinrecord.conf` → `sudo nginx -t && sudo systemctl reload nginx`。テンプレートへ移行したいときは `sudo certbot certonly`（既存証明書があるので実際には不要）→ conf を退避して削除 → `vps-setup.sh` 再実行。

## setup スクリプトの冪等性と安全装置（#141）

`deploy/go-live.sh`（production）と `deploy/staging-setup.sh`（staging）は何度実行しても同じ状態に収束する。実行前に必ず先頭の usage を読む（Sprint 7 の事故：staging-setup に本番ドメインを渡した）。

| 装置 | 内容 |
|---|---|
| 引数検証 | `staging-setup.sh` は `staging.` で始まるドメインだけ受け付ける。`go-live.sh` と `vps-setup.sh <domain> 8081` は `staging.*` を拒否、`vps-setup.sh <domain> 8083` は `staging.*` だけ受け付ける。違反時は何も実行せず exit 1 |
| ポート空き検査 | コンテナ起動前に `ss -tln` で `127.0.0.1:8081`／`8083` を確認。自分の compose service（`docker compose ps -q web`）以外が LISTEN していれば exit 1（共用ホストの他サイトを奪わない） |
| `--force-recreate` | `docker compose up -d --wait --force-recreate` を常に使う（上記 inode 問題） |
| certbot | `/etc/letsencrypt/live/<domain>/fullchain.pem` があれば certbot を実行しない（`-0001` の重複証明書を作らない）。無ければ `certbot certonly --nginx -d <domain> [-d www.<domain>] --deploy-hook 'systemctl reload nginx'`（conf は編集させない） |
| ホスト conf の保護 | `vps-setup.sh` は `# managed by Certbot` を含む既存 conf を書き換えない（`proxy_pass` のポートだけ同期）。証明書が無ければ `:80` の proxy block だけ（certbot の challenge 用）、あればテンプレート全体（`:80` 301 + `:443` proxy）を書く。setup スクリプトは certbot の後にもう一度 `vps-setup.sh` を呼ぶ |
| 他サイト | `sites-available/giinrecord*.conf` と `conf.d/giinrecord-noip-log.conf` 以外に書かない |

本番ホストの現状（2026-08-23）：`sites-available/giinrecord.conf` は certbot 管理 + 手編集（`:80` で www も `https://giinrecord.jp` へ、www の 443 block は削除して 1 つの 443 block が両ホスト名を持つ）。テンプレートはこの挙動を再現しており、`go-live.sh giinrecord.jp` の再実行は conf を変えない（no-op）。テストは `bash deploy/test/vps-setup.test.sh`、`go-live.test.sh`、`staging-setup.test.sh`（root・docker・nginx・certbot は不要、全部スタブ）。

## 失敗モード

| 症状 | 原因 | 対応 |
|---|---|---|
| 外から 502 Bad Gateway | コンテナが落ちている／docker が起動していない | `docker compose ps`。`systemctl status docker`。`up -d` |
| 外から 404、コンテナ直叩きも 404 | `/var/www/giinrecord/site` が空（Release / Deploy data が未実行／失敗。staging なら `/var/www/giinrecord/staging` と Deploy (staging)） | Actions の Release / Deploy data / Deploy (staging) を確認。`ls /var/www/giinrecord/site`、`ls /var/www/giinrecord/staging` |
| `up` で `bind source path does not exist` | `/var/www/giinrecord/site` が無い | `vps-setup.sh` を再実行（ディレクトリ作成は冪等） |
| `git pull` したのに `site.conf` の変更が効かない | bind mount の inode 問題 | `docker compose -f deploy/docker-compose.yml up -d --force-recreate` |
| setup スクリプトが `port 8081/8083 は別のプロセスが LISTEN 中` で止まる | 共用ホストの別プロセス（他サイト）がそのポートを使っている | `ss -tlnp` で確認。他サイトなら `docker-compose.yml` と `vps-setup.sh` のポートを変える PBI を切る。自分の古いコンテナなら `docker compose ps` → `down` |
| `https://www.giinrecord.jp` が証明書エラー | 443 block の `server_name` に www が無い（手編集時） | `nginx -T \| grep server_name`。テンプレート（`deploy/nginx-host-proxy.conf`）は両名を持つ |
| ヘルスチェックが unhealthy | `site.conf` の構文エラー | `docker compose logs web`。`docker compose exec web nginx -t` |
| ヘッダが付かない／CSP が違う | `site.conf` の変更漏れ（ホスト側には add_header が無い） | CI の `docker-web` が落ちているはず。`site.conf` を修正して `up -d --force-recreate` |
| ページは表示されるが検索・郵便番号・テーマ切替・比較が動かない | CSP が inline `<script>` を遮断している（#194）。DevTools console に `violates the following Content Security Policy directive 'script-src …'` | `curl -sI https://giinrecord.jp/ \| grep -i content-security` が `script-src 'self' 'unsafe-inline'` か確認。古ければ `git pull && up -d --force-recreate`。`pnpm --filter web browser-check -- --url https://giinrecord.jp` で再確認 |
| `/assets/` に CSP が無い | nginx の仕様（location 内の `add_header` は server の add_header を継承しない）。旧 server block でも同じ挙動 | 仕様どおり（HTML ページには付く）。変えるなら site.conf と smoke-url.ts を同時に |
| アクセス集計 TSV が空 | ホスト block の `access_log … noip` が消えた（手編集時） | `nginx -T \| grep giinrecord.access.log`。`deploy/nginx-host-proxy.conf` と突き合わせる |
| `docker` コマンドで permission denied | そのユーザーに docker 権限が無い | docker 権限のあるユーザーで実行。**`ubuntu` には付与しない** |
| 他サイトが影響を受けた | `vps-setup.sh` は `sites-available/giinrecord.conf`（8083 なら `giinrecord-staging.conf`）と `conf.d/giinrecord-noip-log.conf` しか書かない | 他のファイルを触った形跡があれば手順外の作業。`nginx -T` で差分確認 |

## やらないこと

- コンテナに TLS を持たせない（certbot はホスト nginx の担当。共用ホストで 80/443 を奪わない）。
- `ubuntu` を `docker` グループに入れない。deploy-site.yml から `docker` を呼ばない。
- **ホスト nginx の `http` ブロックに何も書かない**（#386）。共用ホストなので、グローバルな指定は同居サイトの挙動まで変える。`server_tokens off` のような指定も **`server` ブロック内**に置く。
- コンテナからログを外に出さない（IP を含む。集計はホスト側の IP 無しログだけ、`docs/ops/analytics.md`）。

### ホスト nginx のヘッダを反映する（#386 + #387・人の作業・**1回で両方入る**）

`server_tokens off`（#386）と HSTS（#387）はどちらもホスト側の conf なので、
**`vps-setup.sh` の1回の再実行で両方入る**。

```sh
# production と staging の両方を反映する
bash deploy/apply-all.sh   # 3件（#386 / #387 / #375）をまとめて。実行後に自分で確認まで出す
```

> **`ssh -t <host> 'sudo bash -s ...' < script` は動きません。**
> `< script` で標準入力がファイルになるので `-t` が tty を割り当てられず、
> `sudo` がパスワードを読めずに落ちます（`sudo: a terminal is required to read the password`）。
> 以前このドキュメントにその形が書かれていましたが、**元から動かない組み合わせ**でした。
> `deploy/apply-all.sh` は base64 にしてコマンド行で渡し、プロセス置換で実行します
> （標準入力を使わないので tty が生きる。サーバー上にファイルも残さない）。

> **`VPS_SSH_HOST` は2つの意味で使われています。export したまま流さないでください。**
>
> | スクリプト | `VPS_SSH_HOST` の意味 | 既定 |
> |---|---|---|
> | `deploy/apply-all.sh` / `deploy/run-remote.sh` | **ホストの alias**（ユーザーは付けない。ssh config 側の `User` で入る） | `sakura-vps` |
> | `scripts/po/verify-site.sh` | **ユーザー名を含む alias** | `giinops` |
>
> `verify-site.sh` のつもりで `VPS_SSH_HOST=giinops` を export したまま `apply-all.sh` を流すと、
> 最後の確認が `ssh -l giinops giinops` になって失敗します（反映の3本も `giinops` という
> ホストを探しに行きます）。片方を叩くときは `VPS_SSH_HOST=… bash …` とその場で渡してください。
>
> また `apply-all.sh` の最後の確認は `ssh -l giinops "$HOST"` の形で、**alias の
> HostName・鍵・ポートはそのまま使い、ユーザーだけ差し替えます**（#426）。
> これは **`giinops` が alias と同じ鍵・ホスト・ポートで入れる**ことが前提です
> （`deploy/ops-user-setup.sh` は運用者の鍵1本を `giinops` に置くので、通常は成り立ちます）。
> 別の鍵やポートを使っているなら、ssh config に `giinops` 用のエントリを足したうえで
> `ssh giinops@<host> 'sudo -n -l'` で allowlist を直接見てください。
> ホスト名を alias から取り出して表示する形（`ssh -G`）にしていないのは、取り出した値が
> 画面に出ると **IP がそのまま issue に貼られる**からです（#133）。

確認:

```sh
curl -sI https://giinrecord.jp/ | grep -iE '^server:|strict-transport'
#   Server: nginx                                  ← バージョンと OS が消えた
#   Strict-Transport-Security: max-age=86400       ← preload / includeSubDomains は付かない
# HSTS は**ホスト nginx**が付ける（TLS 終端がホストにしか無いため。#387）。だから
# add_header 継承の罠（#482）の外にあり、/assets/ でも消えなかった——**逆に言うと、
# HSTS が出ていることは他のヘッダが出ている証拠にならない**。上の location ごとの確認を使うこと。
```

**2026-09-02 の実測で production の conf は certbot 管理ではない**ので、この再実行だけで入る
（下の「certbot 管理の conf に…」は将来そうなった場合の手順）。

### HSTS の max-age を上げる・下げる（#387・人の作業）

いまは **`max-age=86400`（1日）**。いきなり1年にしない——HTTPS で配信できなくなったとき、
その期間ブラウザが HTTP を拒む。**1日なら実害の上限が読める。**

**上げる**（数週間、問題が無ければ）: `deploy/nginx-host-proxy.conf` と `deploy/vps-setup.sh` の
`max-age=86400` を `max-age=31536000` にして PR → マージ → 下の反映手順。中間段階は要らない。

**下げる・撤去する**（HTTPS で配信できなくなったとき）:

1. `max-age=0` にして反映する。**削除ではなく 0 を送る**——ヘッダを消すと、
   既に受け取ったブラウザは古い値を覚えたままになる。0 を送って初めて忘れる
2. 反映後、**そのブラウザが一度 HTTPS で接続するまで**は古い値のまま。
   だから `max-age` は短く保つ意味がある

**`includeSubDomains` と `preload` は付けない。** `preload` はブラウザに焼き込まれ、
**このリポジトリからは取り消せない**（HSTS preload list からの削除は別途申請が要り、数か月かかる）。
旧ドメイン `gikailog.jp` の 301 が現役なので、巻き込むと戻せない。テストで固定してある。

### certbot 管理の conf に `server_tokens off` を入れる（#386・人の作業）

`vps-setup.sh` は **certbot 管理の conf を書き換えない**（本番の再実行は no-op であることをテストが固定している）。
**まず本番ホストがその形かを確かめる**（そうでなければ `vps-setup.sh` の再実行だけで入り、手編集は要らない）:

```sh
ssh sakura-vps 'grep -c "managed by Certbot" /etc/nginx/sites-available/giinrecord.conf'
```

`0` なら手編集は不要——`vps-setup.sh` を再実行するだけでよい。`1` 以上なら**人が1行足す**:

> **2026-09-02 の実測: production は `0`**（certbot 管理**ではない**）。
> つまり現状は `vps-setup.sh` の再実行だけで入る。下の手編集は、将来 certbot 管理に変わった場合の手順。

```sh
ssh -t sakura-vps 'sudo bash -c "
  grep -q \"server_tokens off;\" /etc/nginx/sites-available/giinrecord.conf ||
    sed -i \"/server_name /a\\    server_tokens off;\" /etc/nginx/sites-available/giinrecord.conf
  nginx -t && systemctl reload nginx"'
```

確認: `curl -sI https://giinrecord.jp/ | grep -i ^server` が `Server: nginx`（バージョン無し）になる。

**`http` ブロックには書かない。** 共用ホストなので、同居サイトの挙動まで変わる。

## 運用ユーザーと鍵の権限（2026-08-23）
- `giinops`：**コマンドを固定した NOPASSWD sudo の allowlist**（`NOPASSWD:ALL` ではない、#333）。鍵は運用者の1本のみ（`deploy/ops-user-setup.sh` が生成。サーバー上で手編集しない）。PO はこのユーザーで許可済みの root 作業を非対話で実行する
  - 中身は `ssh giinops@<host> 'sudo -n -l'` で確認できる。**追加してよいのは引数まで書ききれるコマンドだけ**——`bash /tmp/*.sh` のようなワイルドカードは任意コード実行なので `NOPASSWD:ALL` と変わらない（実際 `91-giinops` にこの形が残っていた、#333）
  - `deploy/` の反映（#325）に必要な 2 つを含む：`git -C /opt/giinrecord pull` と `docker compose -f /opt/giinrecord/deploy/docker-compose.yml up -d --force-recreate`
  - 状態の確認に `docker compose -f ... ps` も許可する（#375）。**`logs` は許可しない**——
    コンテナの nginx ログは IP を含む（`docs/ops/analytics.md`）。ログが要るほどの障害は
    `ubuntu` のパスワード sudo（人間の作業）で見る
  - 検査は `deploy/test/ops-user-setup.test.sh`（CI の `deploy/test/*.test.sh` に入る）。**許可行の集合を完全一致で照合する**ので、許可を1つ足すとテストが落ちる＝レビューを必ず通る

### この allowlist が安全である前提（崩れたら root 昇格しうる、#333）

allowlist は「コマンドを固定したから安全」なのではなく、**次の前提の上で**安全である。前提が崩れれば昇格経路になる。

| 前提 | なぜ必要か | 確認 |
|---|---|---|
| `/opt/giinrecord` 配下を `giinops` が1バイトも書けない（全て root 所有） | 書けると `.git/config` の `core.pager` や `docker-compose.yml` 自体を書き換えて、root で実行させられる | `ssh giinops@<host> 'find /opt/giinrecord ! -user root \| head'` が空 |
| 環境変数が sudo に渡らない（`env_reset` / `!setenv`） | `docker-compose.yml` の `${SITE_DIR:-...}` に `SITE_DIR=/` を渡すと、**ホストの `/` を root 権限のコンテナに mount** できる。`:ro` でも `/etc/shadow` や他サイトのファイルを読める | 生成 sudoers の `Defaults:giinops env_reset, !setenv, use_pty`（テストが検査） |
| `main` への push 権限 = この VPS の root 権限 | `git pull` 自体は実行しないが、pull した `docker-compose.yml` を直後に root で `up` する。**GitHub の書き込み権限が信頼境界**になっている | ブランチ保護 |

- **`giinops` に nginx conf を書く許可（`tee`）は与えない**（#335、2026-09-02 に削除）。nginx master は root で動くので、conf に任意の内容を書ける者は `location /x { root /; }` で任意ファイルを HTTP 公開でき、`ssl_certificate_key` に他サイトの秘密鍵を指定でき、`access_log` の書き込み先を通じて root 権限でファイルを作れる。`nginx -t` はこれらを検査しない＝**実質 root 相当**。共用ホストなので影響は自サイトに閉じない。
  - **消しても誰も困らなかった。** conf を書く作業（`vps-setup.sh` / `cloudflare-allowlist.sh`）は元から `ssh <host> 'sudo bash -s' < script` で root として実行しており、この許可を使っていなかった。**「使っていない強い権限」が一番危ない**（誰も気づかない）
  - `giinops` に残る nginx の許可は `nginx -t` / `systemctl reload nginx` / `systemctl status nginx` の3つだけ。設定を書き換えられないので、reload できても内容は変えられない
  - conf を変えるときは `bash deploy/run-remote.sh deploy/vps-setup.sh <domain> [port]`（`ubuntu` のパスワード sudo）
- `ubuntu` の CI deploy 鍵：`command="/usr/bin/rrsync /var/www/giinrecord"` ＋ `restrict`。rsync で `/var/www/giinrecord` 配下に書くこと以外できない（漏洩しても root 化不可）。`deploy-site.yml` の宛先はこの root 相対（`site/`・`staging/`）
- `ubuntu` のパスワード sudo は変更しない
- **`ubuntu`（uid 1000）は OS 初期アカウントで、共用 VPS の同居サイトも使っている**（2026-09-01 に判明）。
  `deploy/go-live.sh` の `gpasswd -d ubuntu docker`（CI の deploy 鍵に root 相当を渡さないための正しい措置）が、
  **同居サイトの docker デプロイを巻き添えで壊した**（`permission denied ... /var/run/docker.sock`）。
  設計は変えない——共用ホストで `ubuntu` に docker 権限を残す方が危険なので——が、
  **共用ユーザー・共用グループへの変更は、ファイルと同じく「他サイトに触る」行為**だと認識すること。
  自サイト専用のユーザーに権限を付ける方が、干渉しないぶん安全。
  - 調査の型：`/etc/group-` `/etc/passwd-`（変更前のバックアップ）と現在を diff すると、
    「自分がやったか」を推測でなく証拠で答えられる
