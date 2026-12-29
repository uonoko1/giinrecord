import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

/**
 * Issue #541（#524 が「そのレイヤでは塞げない」と明記して残した半分）:
 *
 * `deploy/test/branch-protection.test.sh` の `t_required_checks_match_workflows` は
 * **ワークフローの job ⊆ 必須チェック** という片方向の部分集合しか見ていなかった。job を消すと
 * 突き合わせる側の集合が痩せるので、判定は自動的に満たされる（#499「痩せたら落とす」の片側しか
 * カバーしない）。実測（このテストを書く前、origin/main で）:
 *
 *   security.yml の gitleaks: job を改名 → deploy/test/branch-protection.test.sh は 18 passed 1 failed（落ちる）
 *   security.yml から gitleaks: job を丸ごと削除 → 19 passed 0 failed（落ちない）
 *
 * ここでは bash の sed/grep で YAML を読むのをやめ（作業合意「言語の構造は、その言語の実装に解かせる」）、
 * `packages/etl/test/workflow-timeout.test.ts`（#556）と同じ「YAML のインデント規則そのものを使う」
 * 構造的な読み方で job を数え上げ、**双方向**に突き合わせる:
 *
 *   (A) pull_request で走る job のうち、許容リストに無いものは全部 REQUIRED_CHECKS に入っている
 *       ＝ #524 が塞げなかった方向（job を消す／改名すると REQUIRED_CHECKS 側に対応が無くなり検出できる）
 *   (B) REQUIRED_CHECKS の各要素は、pull_request で走るどれかの job に対応している
 *       ＝ #524 が既に塞いでいた方向（すり替え・改名で REQUIRED_CHECKS が浮いたら検出する）
 *
 * 許容リスト（pull_request で走るが意図的に必須にしていない job）は #484/#499 の言う
 * 「allowlist は名指しし、その中身も固定する」形でハードコードする。
 *   ci.yml:stale-base          #536 の検査。#524 のレビューで既に必須外と確認済み
 *   pr-body.yml:pr-closes      #793 の検査。stale-base と同じく「PR の書き方」を見るもの。
 *                              必須に昇格させるには GitHub 側の branch protection への登録が要る。
 *                              **#1039 で ci.yml から分けた**（本文を編集したら測り直させるため。
 *                              ci.yml に edited を足すと、止めた job が conclusion: skipped の
 *                              check run を作り、直前の failure を緑に塗り替える）
 *   ci.yml:docker-web          Issue #541 本文が名指しした例外そのもの
 *   branch-protection.yml:guard  自分自身の検査。paths 限定の pull_request でしか走らない
 *   environment-protection.yml:guard  同上（#661）。paths 限定なので、必須にすると
 *                              その paths を触らない PR が永久に pending でマージできなくなる
 */
const here = dirname(fileURLToPath(import.meta.url));
const wfDir = resolve(here, "../../../.github/workflows");

type Job = { file: string; name: string; onPullRequest: boolean };

/** 行末コメントを落とす（このディレクトリの YAML にクォート内の # は出てこない） */
function stripComment(line: string): string {
  const i = line.indexOf("#");
  return (i < 0 ? line : line.slice(0, i)).trimEnd();
}

const HEAD_LINE = /^(?:"([A-Za-z_][A-Za-z0-9_-]*)"|'([A-Za-z_][A-Za-z0-9_-]*)'|([A-Za-z_][A-Za-z0-9_-]*)):\s*$/;

/**
 * job 名の集合を、YAML のインデント規則で取り出す（#556 の jobsOfText と同じ考え方: 正規表現で
 * 構文を推測するのではなく、`jobs:` の次のより深いインデントのブロックを job のマッピングとして扱う）。
 * ここでは job の「本文」までは見ず、名前と、その workflow がトップレベルで pull_request を
 * トリガーに持つかどうかだけを持ち帰る。job 個別の `if:` 条件（例: stale-base の
 * `if: github.event_name == 'pull_request'`）まではここでは解かない — その区別は下の許容リストが担う。
 */
function jobNamesOfText(text: string): string[] {
  const lines = text.split("\n").map(stripComment);
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  assert.ok(start >= 0, "トップレベルの jobs: が見つからない");

  const body: { i: number; line: string }[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (!/^\s/.test(l)) break;
    body.push({ i, line: l });
  }
  const indentOf = (l: string) => l.length - l.trimStart().length;
  const depth = Math.min(...body.map((b) => indentOf(b.line)));

  return body
    .filter((b) => indentOf(b.line) === depth)
    .map((b) => b.line.trim().match(HEAD_LINE))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => m[1] ?? m[2] ?? m[3]);
}

/** トップレベルの `on:` ブロックが `pull_request:` キーを持つかどうか（インデント規則。正規表現で全文を漁らない）。 */
function hasPullRequestTrigger(text: string): boolean {
  const lines = text.split("\n").map(stripComment);
  const start = lines.findIndex((l) => /^on:\s*$/.test(l));
  assert.ok(start >= 0, "トップレベルの on: が見つからない");
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (!/^\s/.test(l)) break;
    if (/^\s{2}pull_request:\s*$/.test(l)) return true;
  }
  return false;
}

/**
 * トップレベルの `on: pull_request:` が **`paths:` で絞られている**かどうか（#1180）。
 *
 * **なぜ要るか**: `paths:` で絞られた job は、**その paths を触らない PR では
 * check-run がそもそも作られない。** だから `merge-when-green.sh` の
 * 「必須 N 件」に毎回数えることはできず、**出てきたときだけ見ればよい。**
 *
 * **実測（2026-10-04）**: 直近 60 件のマージ済み PR のうち、guard の paths を
 * 触ったのは **PR #1150 の 1 件だけ**で、そのとき **`monitor` が `success` で現れた**
 * （HEAD `c0506cbe`）。**残り 59 件には 1 件も出ていない。**
 *
 * `hasPullRequestTrigger` と同じインデント規則で読む（正規表現で全文を漁らない）。
 * **`pull_request:` ブロックの中に `paths:` か `paths-ignore:` が在るか**だけを見る
 * ——**中身の妥当性は見ない**（それは別の問い）。
 */
function pullRequestIsPathLimited(text: string): boolean {
  const lines = text.split("\n").map(stripComment);
  const start = lines.findIndex((l) => /^on:\s*$/.test(l));
  if (start < 0) return false;
  let prAt = -1;
  let prIndent = -1;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (!/^\s/.test(l)) break;
    const ind = l.length - l.trimStart().length;
    if (prAt < 0 && /^\s{2}pull_request:\s*$/.test(l)) {
      prAt = i;
      prIndent = ind;
      continue;
    }
    if (prAt >= 0) {
      if (ind <= prIndent) break;   // 次のトリガーに入った
      if (ind === prIndent + 2 && /^(paths|paths-ignore):\s*$/.test(l.trim())) return true;
    }
  }
  return false;
}

/**
 * **job 直下の `if:` が、`pull_request` イベントで必ず false になる**か（#1180）。
 *
 * **`/github\.event_name/` に当たるかどうかでは判定できない**——**これは実測で踏んだ。**
 * **`ci.yml` の `stale-base` と `stale-base-net-deletions` の `if:` は**
 * **`github.event_name == 'pull_request'` で、同じ正規表現に当たるが意味は正反対である**
 * （「PR でだけ走る」）。#940 の検査は `issue-secrets` 1 件にしか使っていないので
 * あの緩さで足りていたが、**一般の述語としては使えない。**
 *
 * **ここでは `github.event_name` を `'pull_request'` に束縛して、式を実際に畳む。**
 * **扱う形は `==` / `!=` / `||` / `&&` と括弧の無い単純な連言・選言だけ**で、
 * **それ以外（`github.event.*` を見る・関数呼び出し・括弧）は「判定できない」として
 * `false` を返す**——**分からないものを「PR では走らない」と言わない**（fail-closed）。
 * **実測（2026-10-04）**: この repo の job 直下の `if:` は 6 件あり、全部この形で読める。
 */
function jobIfIsFalseOnPullRequest(cond: string | null): boolean {
  if (cond === null) return false;
  if (/[()]/.test(cond)) return false;                       // 括弧は畳まない（fail-closed）
  const orParts = cond.split("||");
  const evalAtom = (atom: string): boolean | null => {
    const m = /^\s*github\.event_name\s*(==|!=)\s*'([a-z_]+)'\s*$/.exec(atom);
    if (!m) return null;                                     // 読めない項（fail-closed）
    return m[1] === "==" ? m[2] === "pull_request" : m[2] !== "pull_request";
  };
  // `a || b` が false ⟺ すべての選言肢が false。各選言肢は連言 `x && y`。
  for (const orPart of orParts) {
    const andParts = orPart.split("&&");
    const values = andParts.map(evalAtom);
    if (values.some((v) => v === null)) return false;        // 1 つでも読めなければ判定しない
    if (values.every((v) => v === true)) return false;       // この選言肢が true → 式は true
  }
  return true;
}

/**
 * job 直下の `if:` を取り出す（#940）。`jobNamesOfText` と同じ考え方で、`jobs:` の下の
 * job ブロックを見つけ、そのブロック内で**さらに 1 段深い** `if:` を拾う。
 * steps の中の `if:` は 2 段以上深いので拾わない。
 */
function jobIfOf(text: string, jobName: string): string | null {
  const lines = text.split("\n").map(stripComment);
  const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsAt < 0) return null;
  let at = -1;
  let indent = -1;
  for (let i = jobsAt + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (!/^\s/.test(l)) break;
    const ind = l.length - l.trimStart().length;
    const m = HEAD_LINE.exec(l.trim());
    if (indent < 0) indent = ind;
    if (ind === indent && m && (m[1] ?? m[2] ?? m[3]) === jobName) {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    const ind = l.length - l.trimStart().length;
    if (ind <= indent) break; // 次の job に入った
    if (ind === indent + 2) {
      const m = /^if:\s*(.+)$/.exec(l.trim());
      if (m) return m[1].trim();
    }
  }
  return null;
}

/**
 * job の**本文**（その job ブロックの行だけ）を取り出す（#1162）。`jobIfOf` と同じ
 * インデント規則で job の先頭を見つけ、**次の同じ深さの鍵が来るまで**を本文とする。
 * コメントは落とさない——**落とすと `run:` の中の `#` から先が消えて、コマンドが切れる**。
 */
function jobBodyOf(text: string, jobName: string): string | null {
  const raw = text.split("\n");
  const lines = raw.map(stripComment);
  const jobsAt = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsAt < 0) return null;
  let at = -1;
  let indent = -1;
  for (let i = jobsAt + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === "") continue;
    if (!/^\s/.test(l)) break;
    const ind = l.length - l.trimStart().length;
    const m = HEAD_LINE.exec(l.trim());
    if (indent < 0) indent = ind;
    if (ind === indent && m && (m[1] ?? m[2] ?? m[3]) === jobName) {
      at = i;
      break;
    }
  }
  if (at < 0) return null;
  const out: string[] = [];
  for (let i = at + 1; i < raw.length; i++) {
    if (lines[i].trim() === "") { out.push(raw[i]); continue; }
    const ind = lines[i].length - lines[i].trimStart().length;
    if (ind <= indent) break;
    out.push(raw[i]);          // **生の行**（`run:` の中身を壊さないため）
  }
  return out.join("\n");
}

/**
 * job 本文のうち、**実行される行だけ**を返す（#1162 のレビューで見つけた偽陽性）。
 *
 * **`jobBodyOf` は生の行を返す**（`run:` の中身を壊さないための意図的な設計）。
 * そのため `body.includes("--data-freshness")` は**コメント行にも当たる。**
 *
 * **レビュアーの実測（2026-10-04）**: **コードを 1 行も変えず、`--data-freshness` という語を
 * 含むコメントを 1 行足すだけで `fail 1`。しかもメッセージが「`--data-freshness` を
 * 走らせている」と、事実でないことを言う。**
 * **この PR 自身、該当コメントが job ヘッダの上に在るおかげでぎりぎり通っていた**
 * ——**コメントを 1 行動かすと赤くなる。**
 *
 * **向きが逆の同じ型が PR #1142 に在る**（`stripComment` が YAML の `#` を無条件に落として、
 * `run:` ブロック内の `${{ secrets.X }}` を見逃していた）。**あちらは「本文をコメントとして捨てる」、
 * こちらは「コメントを本文として読む」。** **#1142 は未マージなので、そこから import はしない**
 * （main に在るものだけを使う）。
 *
 * ── どう見分けるか ────────────────────────────────────────────────
 * **行頭（インデントのみを除いた先頭）が `#` の行を落とす。** それだけにする。
 * **行中の `#` は落とさない**——`run:` ブロックの中では `#` はシェルのコメントだが、
 * `bash foo.sh --flag "a#b"` のような形もあり、**YAML の層では判定できない。**
 * **ここで要るのは「コメント行だけの行を落とす」ことで、それは行頭だけ見れば足りる**
 * （`ci.yml` の該当箇所は実測で全部この形）。
 * **落としすぎる側（偽陰性）には倒さない**ので、行中の `#` 以降は残す。
 */
function executableLinesOf(jobBody: string): string {
  return jobBody
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");
}

function jobsOf(file: string): Job[] {
  const text = readFileSync(resolve(wfDir, file), "utf8");
  const onPR = hasPullRequestTrigger(text);
  return jobNamesOfText(text).map((name) => ({ file, name, onPullRequest: onPR }));
}

/** GitHub は `.yml` と `.yaml` の両方を実行する（#574）。 */
function listAllJobs(): Job[] {
  return readdirSync(wfDir)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .sort()
    .flatMap(jobsOf);
}

const id = (j: { file: string; name: string }) => `${j.file}:${j.name}`;

/**
 * 意図的に必須チェックにしていない job（#541 本文が名指しした docker-web を含む）。
 * ハードコードする（#499: 期待値はハードコードする。対象から生成すると自己参照になる）。
 * 中身が痩せても入れ替わっても、下のテストで固定する。
 */
const EXEMPT_FROM_REQUIRED: readonly string[] = [
  "ci.yml:stale-base",
  // #1162: `stale-base` から割った `--net-deletions` の job。**GitHub の branch protection は
  // 変えていない**（実測 2026-10-03: `required_status_checks.contexts` は
  // `["check","gitleaks","forbidden-patterns","audit"]` の 4 件で、`stale-base` はもともと入っていない
  // ——`has_stale_base: false`）。**だから割っても GitHub 側の必須は 0 件も動かない。**
  // **区別しているのは `scripts/po/merge-when-green.sh` の `REQUIRED_CHECKS` /
  // `NONREQUIRED_CHECKS` だけで、それは下の #1162 の検査が突き合わせる。**
  "ci.yml:stale-base-net-deletions",
  // #793: stale-base と同じ扱い。どちらも「PR の書き方」を見る検査で、本体の正しさは見ていない。
  // **必須チェックにするかどうかは PO の判断**——REQUIRED_CHECKS に足すだけでは足りず、
  // GitHub 側の branch protection に同じ名前を登録する必要があり、登録されていない必須チェックは
  // **全 PR を永久に pending にしてマージ不能にする**（環境を触れるのは PO だけ）。
  // 必須に昇格させるなら、GitHub 側の登録と同じ PR でここに移すこと。
  // #1039: ci.yml から pr-body.yml に移った。**チェック名（= job 名）は変わっていない**ので
  // REQUIRED_CHECKS も branch protection も変わらない。ここの鍵だけが変わる。
  "pr-body.yml:pr-closes",
  "ci.yml:docker-web",
  // `check` がまとめる 6 job。`check` が全部 success を要求するので、必須に足りないのは名前だけである
  // （下の「check は分けた job の…」の検査が固定する）。
  "ci.yml:shell-tests",
  "ci.yml:lint",
  "ci.yml:test-etl-1",
  "ci.yml:test-etl-2",
  "ci.yml:test-web",
  "ci.yml:site-build",
  "branch-protection.yml:guard",
  // #661: branch-protection.yml:guard と同じ理由。paths 限定の pull_request でしか走らないので、
  // 必須チェックにすると**その paths を触らない PR では永久に pending のまま**マージできなくなる。
  "environment-protection.yml:guard",
  // #786: 上の 2 つとまったく同じ理由。paths 限定の pull_request でしか走らないので、
  // 必須チェックにすると**その paths を触らない PR では永久に pending のまま**になる。
  // そもそもこの job が見るのは「リポジトリ全体の現在のアラート」で、**PR の内容とは無関係**
  // ——他人が入れたアラートで自分の PR が赤くなるべきではない。
  "security-alerts.yml:guard",
  // #940: security.yml は `pull_request` トリガーを持つので、このファイルの job は全部
  // `onPullRequest` と判定される（判定は**ファイル単位**で、job の `if:` を見ていない）。
  // だが issue-secrets は `if: github.event_name == 'schedule' || 'workflow_dispatch'` で
  // 閉じてあるので、PR では**必ず skipped** になる。
  //
  // **実測**（PR #940、commit の check-runs API）: `issue-secrets completed skipped`
  // ——`docker-web completed skipped` とまったく同じ形である。
  //
  // 必須チェックにすると、**全 PR で skipped のまま**になる。GitHub の branch protection は
  // skipped を success として扱わないので、全 PR が永久にマージ不能になる
  // （branch-protection.yml:guard / environment-protection.yml:guard と同じ壊れ方）。
  //
  // Issue は push と無関係に書かれるので、PR ごとに見ても意味が無い。週次で十分である。
  "security.yml:issue-secrets",
];

/**
 * 必須ステータスチェックとして GitHub に登録されている名前（deploy/monitor/branch-protection.sh の
 * REQUIRED_CHECKS と同じ値）。ここでもハードコードする — bash 配列を実行時に読みにいくと、
 * 両者が同じ壊れ方をした場合に気づけない（#521 レビューで実際にあった「両方の集合を同時に痩せさせると
 * 通る」形。本ファイルは branch-protection.sh から独立した第三の場所として存在する）。
 */
const REQUIRED_CHECKS: readonly string[] = ["check", "gitleaks", "forbidden-patterns", "audit"];

const allJobs = listAllJobs();

test("数え上げそのものの検査: allJobs が全 workflow の job を拾えている（拾えていなければ以降は無意味）", () => {
  const found = allJobs.map(id).sort();
  assert.deepEqual(found, [
    "branch-protection.yml:guard",
    "ci.yml:check",
    "ci.yml:shell-tests",
    "ci.yml:lint",
    "ci.yml:test-etl-1",
    "ci.yml:test-etl-2",
    "ci.yml:test-web",
    "ci.yml:site-build",
    "ci.yml:docker-web",
    "ci.yml:stale-base",
    // #1162: `--net-deletions` を `stale-base` から**別の job に割った**。check-run 名は job 名なので、
    // step として同居していると `merge-when-green.sh --allow-nonrequired-red` が
    // 「赤いが通してよい」赤と「絶対に通してはいけない」赤を一緒に通す。
    "ci.yml:stale-base-net-deletions",
    "deploy-data.yml:production",
    "deploy-data.yml:resolve",
    "deploy-data.yml:staging",
    "build-site.yml:build",
    "deploy-site.yml:build",
    "deploy-site.yml:deploy",
    "deploy-staging.yml:staging",
    "districts.yml:districts",
    "environment-protection.yml:guard",
    "etl.yml:etl",
    "link-check.yml:link-check",
    "local-assemblies.yml:local-assemblies",
    "monitor.yml:production",
    "monitor.yml:staging",
    "pr-body.yml:pr-closes",
    "release.yml:production",
    "release.yml:released-tag",
    "security-alerts.yml:guard",
    "security.yml:gitleaks",
    "security.yml:issue-secrets",
    "security.yml:forbidden-patterns",
    "security.yml:audit",
  ].sort());
});

test("数え上げそのものの検査: pull_request トリガーを持つ workflow を正しく識別できている", () => {
  const onPR = [...new Set(allJobs.filter((j) => j.onPullRequest).map((j) => j.file))].sort();
  // #1039: pr-body.yml が増えた（pr-closes を ci.yml から分けた）。
  // 2026-12-08: scrum-monitor.yml が減った（Scrum monitor を止めた。運営者の決定）。
  assert.deepEqual(onPR, [
    "branch-protection.yml",
    "ci.yml",
    "environment-protection.yml",
    "pr-body.yml",
    "security-alerts.yml",
    "security.yml",
  ]);
});

/**
 * (A) #524 が塞げなかった方向: pull_request で走る job のうち、許容リストに無いものは
 * 全部 REQUIRED_CHECKS に入っている。job を削除するとその job 自体がここから消えるので
 * 「消えたことに気づけない」ように見えるが、REQUIRED_CHECKS 側は独立にハードコードされているため、
 * その job 名を要求する行が REQUIRED_CHECKS に残る一方 want には現れなくなり、
 * 差は (B) 側で検出される。ここで直接踏む再現は「改名」（job 名が変わり、
 * 新しい名前が allowlist にも REQUIRED_CHECKS にも無い）。
 */
test("#541 pull_request で走る job のうち許容リストに無いものは、全部 REQUIRED_CHECKS に入っている", () => {
  const onPR = allJobs.filter((j) => j.onPullRequest);
  const mustBeRequired = onPR.filter((j) => !EXEMPT_FROM_REQUIRED.includes(id(j)));
  const missing = mustBeRequired.filter((j) => !REQUIRED_CHECKS.includes(j.name)).map(id);
  assert.deepEqual(
    missing,
    [],
    `pull_request で走る job なのに必須チェックに入っておらず、許容リストにも無い: ${missing.join(", ")}`,
  );
});

/**
 * (B) #524 が既に塞いでいた方向: REQUIRED_CHECKS の各要素は、実在する job に対応している。
 * job を削除しても REQUIRED_CHECKS は変わらないので、対応する job が消えればここで検出できる
 * ——これが (A) と組みになって初めて「削除方向」を捕まえる。
 */
test("#541 REQUIRED_CHECKS の各要素は、実在する pull_request 上の job に対応している", () => {
  const names = new Set(allJobs.filter((j) => j.onPullRequest).map((j) => j.name));
  const dangling = REQUIRED_CHECKS.filter((c) => !names.has(c));
  assert.deepEqual(
    dangling,
    [],
    `REQUIRED_CHECKS に名前があるが、対応する job が無い（job が消えた/改名された可能性）: ${dangling.join(", ")}`,
  );
});

/** 許容リストが痩せても入れ替わっても落ちる（#484/#499）。中身をそのまま固定する。 */
test("#541 許容リスト（意図的に必須外にしている job）は中身が固定されている", () => {
  assert.deepEqual(
    [...EXEMPT_FROM_REQUIRED].sort(),
    [
      "branch-protection.yml:guard",
      "ci.yml:docker-web",
      "ci.yml:shell-tests",
      "ci.yml:lint",
      "ci.yml:test-etl-1",
      "ci.yml:test-etl-2",
      "ci.yml:test-web",
      "ci.yml:site-build",
      "ci.yml:stale-base",
      "ci.yml:stale-base-net-deletions", // #1162: stale-base から割った --net-deletions の job
      "environment-protection.yml:guard",
      "pr-body.yml:pr-closes", // #793 / #1039（ci.yml から分けた）
      "security-alerts.yml:guard", // #786
      "security.yml:issue-secrets", // #940: PR では必ず skipped（実測）。必須にすると全 PR が詰まる
    ].sort(),
  );
});

/**
 * #940: **許容リストに載せた理由が、workflow 側で本当に成り立っているか**を確かめる。
 *
 * `onPullRequest` の判定は**ファイル単位**で、job の `if:` を見ていない。security.yml は
 * `pull_request` トリガーを持つので、その中の issue-secrets も「PR で走る」と判定される。
 * それを必須外にしてよい理由は「`if:` で閉じてあるので PR では必ず skipped になる」であり、
 * **その `if:` が消えたら理由ごと崩れる**。
 *
 * 変異で測った（実測）: 許容リストから issue-secrets を消すと 2 件落ちる。しかし
 * **workflow 側の `if:` を消しても、この検査を足す前は 1 件も落ちなかった**——つまり
 * 「1,364 件の Issue を全 PR で読みに行く」形に変えても誰も気づかなかった。
 * 理由を書いた側（許容リスト）と、理由が成り立つ側（workflow）を突き合わせる。
 */
test("#940 イベントで閉じてあることを理由に必須外にした job は、その `if:` が実在する", () => {
  // 「PR では skipped になるから必須外」と判断した job → その理由が成り立つ条件
  const GATED_BY_EVENT: Record<string, RegExp> = {
    "security.yml:issue-secrets": /github\.event_name/,
  };
  const checked: string[] = [];
  for (const [jobId, want] of Object.entries(GATED_BY_EVENT)) {
    assert.ok(EXEMPT_FROM_REQUIRED.includes(jobId), `${jobId} が許容リストから消えている`);
    const [file, name] = jobId.split(":");
    const cond = jobIfOf(readFileSync(resolve(wfDir, file), "utf8"), name);
    assert.ok(cond, `${jobId} に job 直下の \`if:\` が無い。PR ごとに走るようになっている`);
    assert.match(cond, want, `${jobId} の \`if:\` がイベントで閉じていない: ${cond}`);
    checked.push(jobId);
  }
  // 母数（#757）: 0 件を緑にしない。上の表が空になったらこの検査は何も主張していない。
  assert.ok(checked.length > 0, "GATED_BY_EVENT が空。この検査は何も見ていない");
});

/**
 * 偽陽性が出ないこと: いまの本物の workflow 構成で (A)(B) とも緑になることをこのテスト自身が保証する
 * （上の2テストがまさにそれだが、ここでは「許容リストに載っている job が実在する」ことも確かめる —
 * allowlist が指す先が既に消えた job 名のままだと、許容リストの意味が失われる）。
 */
test("#541 許容リストの各要素は実在する job を指している（消えた job を許し続けない）", () => {
  const ids = new Set(allJobs.map(id));
  const stale = EXEMPT_FROM_REQUIRED.filter((e) => !ids.has(e));
  assert.deepEqual(stale, [], `許容リストが指す job が実在しない（job が消えた/改名された）: ${stale.join(", ")}`);
});

/**
 * #521 のレビューで実際にあった形: 「必須チェックの一覧」を検査する側と、実際に見張る
 * `deploy/monitor/branch-protection.sh` の REQUIRED_CHECKS の両方を**同時に**痩せさせると、
 * どちらも自分の中だけでは矛盾せず通ってしまう。ここは branch-protection.sh の配列を独立に読み、
 * このファイルのハードコード値（REQUIRED_CHECKS 定数）と一致することを確かめる — 一方だけ書き換えると
 * 必ず食い違いが出る。bash の `NAME=(a b c d)` という単純な配列リテラルなので、YAML と違って
 * ネストや複数行を持たず、そのまま安全にトークン分割できる。
 */
/**
 * #1069: **`scripts/po/merge-when-green.sh` の `SKIPPABLE_CHECKS`**（`conclusion: skipped` を
 * 緑として数えてよい検査の名前）**が、`GATED_BY_EVENT` と一致している**ことを固定する。
 *
 * **背景**: merge-when-green.sh は `skipped` を一律 pass として数えていたので、
 * **必須 5 件が全部 `skipped` の PR を「all 5 checks green」でマージした**（再現済み）。
 * **`skipped` は「0 件（問題なし）」ではなく「数えていない」である**（#757）。
 *
 * **直し方**: `skipped` を緑と数えるのは、**その job が PR では構造的に走らない**と
 * 分かっている名前だけに限る。**その「構造的に走らない」の根拠は、この上の
 * `GATED_BY_EVENT` が workflow の `if:` を実際に読んで確かめている。**
 *
 * **ここで突き合わせる理由**: 根拠（`if:` がイベントで閉じている）と、
 * それを使う側（merge-when-green.sh の一覧）が**別のファイルに在る**ので、
 * 片方だけが増えても誰も気づかない。**`SKIPPABLE_CHECKS` に名前を足すと、
 * ここで `GATED_BY_EVENT` にも足すことを強いられ、`GATED_BY_EVENT` に足すと
 * workflow の `if:` の実在を #940 の検査が確かめる。**
 *
 * **`docker-web` を入れてはいけない**（#1069 で測った。当時は `needs: check`、いまは `needs: site-build`）: `needs` だけで
 * **job 直下の `if:` を持たない**ので、その `skipped` は「走る必要が無かった」ではなく
 * **「上流の `check` が赤くて巻き添えになった」**である（実測: docker-web が skipped の
 * PR {1084, 1092, 1103} と check が failure の PR {1084, 1092, 1103} が 3/3 で一致）。
 * **この検査は、それを足そうとすると落ちる**——`docker-web` に `if:` は無いので
 * `GATED_BY_EVENT` に入れられず、入れなければここで食い違う。
 */
test("#1069 merge-when-green.sh の SKIPPABLE_CHECKS は、イベントで閉じた job だけである", () => {
  const shPath = resolve(here, "../../../scripts/po/merge-when-green.sh");
  const sh = readFileSync(shPath, "utf8");
  const m = sh.match(/^SKIPPABLE_CHECKS=\(([^)]*)\)\s*$/m);
  assert.ok(m, "scripts/po/merge-when-green.sh に SKIPPABLE_CHECKS=(...) が見つからない");
  const fromShell = m[1].trim().split(/\s+/).filter(Boolean).sort();

  // 母数（#757）: 空の一覧を緑にしない。空なら「skipped を緑と数える名前が 1 つも無い」で、
  // **`issue-secrets` が全 PR に出る以上、この道具は全 PR で止まる**。
  assert.ok(fromShell.length > 0, "SKIPPABLE_CHECKS が空。issue-secrets が全 PR で赤になる");

  // `GATED_BY_EVENT`（上のテストが workflow の `if:` の実在を確かめている集合）の job 名。
  // **ここをハードコードせず上のテストと同じ根拠から作る**のではなく、
  // **両方を独立にハードコードする**（#499/#521: 同時に痩せたら気づけない形を避ける）。
  const GATED_JOB_NAMES = ["issue-secrets"];

  assert.deepEqual(
    fromShell,
    [...GATED_JOB_NAMES].sort(),
    "SKIPPABLE_CHECKS と、イベントで閉じてあると確かめた job の一覧が食い違っている",
  );

  // その名前が本当に `if:` を持ち、イベントで閉じていること（#940 と同じ根拠をここでも引く）。
  // **一覧に名前を足しただけでは通らない**——workflow 側に `if:` が無ければここで落ちる。
  const GATED_SOURCE: Record<string, string> = { "issue-secrets": "security.yml" };
  for (const name of fromShell) {
    const file = GATED_SOURCE[name];
    assert.ok(file, `${name} がどの workflow の job か決まっていない`);
    const cond = jobIfOf(readFileSync(resolve(wfDir, file), "utf8"), name);
    assert.ok(cond, `${file}:${name} に job 直下の \`if:\` が無い。PR で必ず skip されるとは言えない`);
    assert.match(
      cond,
      /github\.event_name/,
      `${file}:${name} の \`if:\` がイベントで閉じていない: ${cond}`,
    );
  }
});

/**
 * #1162: **`stale-base` という 1 つの check-run 名に、性質の違う検査が同居していた。**
 *
 * **check-run 名は job 名である。** step がいくつ在っても check run は 1 本なので、
 * `scripts/po/merge-when-green.sh --allow-nonrequired-red` を 1 回使うと
 * **同じ job の step が全部一緒に通る。**
 *
 * **`stale-base` が `NONREQUIRED_CHECKS` に在った理由は `--net-deletions`（#836）だけ**である
 * ——関数やブロックを移動するたびに鳴り、**`scripts/ci/stale-base.sh` 自身が「赤いまま人が
 * PR 本文を読んで判断する契約」だと明記している**（先例 #794 は赤のまま main に在る）。
 * **だが同じ job の他の step はそうではない**: 既定モード（#536、main が足した行の消失）と
 * `--data-freshness`（#1156、`data/` の巻き戻し）は、**赤いなら絶対に通してはいけない。**
 *
 * **実測（PO、2026-10-03）**: #1154 のマージでこのフラグを初めて使った。そのときの
 * job の step 単位の結論は `step 3 success`（既定）/ `step 4 failure`（`--net-deletions`）で、
 * **通ったのは `--net-deletions` の赤 1 件だけ**だったが、**それを確かめたのは人であって、
 * 道具は区別していなかった。** #1161（`--data-freshness`）は必須側の `stale-base` job に置かれ、
 * この allowlist が「必須でない側に混ざっていないこと」を機械で押さえている。
 *
 * **ここで突き合わせるもの**: **`merge-when-green.sh` が「必須でない」と呼んでいる job 名の
 * 本文に、「通してはいけない」検査の起動が混ざっていないこと。** これは**別のファイル同士**の
 * 突き合わせである——`ci.yml` だけを読んでも、`merge-when-green.sh` だけを読んでも分からない。
 *
 * **`stale-base.sh` のモード一覧をここに持つ理由**: `--verify` は CI では走らない
 * （失敗メッセージが案内する手元向けのモード）。**CI で走るモードだけを分類する。**
 */
test("#1162 必須でない job の本文に、通してはいけない検査が混ざっていない", () => {
  const shPath = resolve(here, "../../../scripts/po/merge-when-green.sh");
  const sh = readFileSync(shPath, "utf8");
  const nonreq = sh.match(/^NONREQUIRED_CHECKS=\(([^)]*)\)\s*$/m);
  assert.ok(nonreq, "merge-when-green.sh に NONREQUIRED_CHECKS=(...) が見つからない");
  const nonrequired = nonreq[1].trim().split(/\s+/).filter(Boolean);
  // 母数（#757）: 空なら下のループが 0 回まわって「問題なし」になる。
  assert.ok(nonrequired.length > 0, "NONREQUIRED_CHECKS が空。この検査は何も見ていない");

  // **「赤いまま人が読んで通す契約」の検査**（#836）。**これだけが必須外 job に在ってよい。**
  const PASSABLE_WHEN_RED = ["--net-deletions"];

  // ── なぜ denylist ではなく allowlist なのか（#1162 のレビューで実測した偽陰性）────────
  //
  // **2026-10-04 まで、ここは「通してはいけないモードの綴りを列挙する」denylist だった:**
  //
  //     const NEVER_PASSABLE_WHEN_RED = ["--data-freshness"];
  //     const DEFAULT_MODE_CALL = /stale-base\.sh\s+"refs\/remotes\//;
  //
  // **既定モード（#536）はフラグを持たないので、起動の綴り 1 通りで見分けていた。**
  // **だから `BASE="refs/remotes/origin/$BASE_REF"` と括り出して渡すだけで素通りした。**
  //
  // **実測（2026-10-04、このファイルの変異で確認）**: 必須外 job の中に
  //     BASE="refs/remotes/origin/$BASE_REF"
  //     bash scripts/ci/stale-base.sh "$BASE" "$HEAD_SHA"     ← **既定モード（#536）**
  // を足すと、**このファイルは 10/10 緑**だった。
  // **つまり「main の行の消失を必須外 job に移す」ことを、この検査は止められなかった**
  // ——**この PR が塞いだはずの穴そのもの**（`--allow-nonrequired-red` が #536 の赤も通す）。
  //
  // **denylist は列挙漏れがそのまま穴になる**（#333）。**モードは今後も増える**し、
  // **綴りは `"$BASE"` のように自由に変えられる。** 両方を先読みで列挙するのは不可能である。
  //
  // **反転する**: **必須外 job の `stale-base.sh` の起動は、
  // `--net-deletions` を逐語で持つものだけが許される。** それ以外が 1 件でも在れば落とす。
  // **新しいモードを足した人は、何も書かなくても安全側（必須側）に倒れる**
  // ——必須外 job に置けば、allowlist に無いので落ちる。
  // **これは #1136 で「付託先を denylist → allowlist に変えた」のと同じ型であり、
  // このリポジトリの方針でもある。**
  const INVOCATION = /^.*bash\s+scripts\/ci\/stale-base\.sh.*$/gm;

  const ciText = readFileSync(resolve(wfDir, "ci.yml"), "utf8");
  let checkedJobs = 0;
  let allowedCalls = 0;
  for (const jobName of nonrequired) {
    const rawBody = jobBodyOf(ciText, jobName);
    if (rawBody === null) continue;   // ci.yml 以外の job（将来 workflow が増えたとき）
    checkedJobs++;
    // **コメント行は落とす**（偽陽性。`executableLinesOf` の上に実測を書いた）。
    const body = executableLinesOf(rawBody);
    const calls = body.match(INVOCATION) ?? [];
    const notAllowed = calls.filter((c) => !PASSABLE_WHEN_RED.some((m) => c.includes(m)));
    assert.deepEqual(
      notAllowed.map((c) => c.trim()),
      [],
      `ci.yml:${jobName} は merge-when-green.sh の NONREQUIRED_CHECKS に在るのに、` +
        `\`${PASSABLE_WHEN_RED.join(" / ")}\` 以外の stale-base.sh を走らせている。` +
        `--allow-nonrequired-red がその赤も一緒に通す（#1162）。` +
        `**必須外 job に置いてよいのは「赤いまま人が読んで通す契約」の検査だけ**で、` +
        `既定モード（#536 main の行の消失）も --data-freshness（#1156 data/ の巻き戻し）も` +
        `そうではない——**必須側の job に置くこと**`,
    );
    allowedCalls += calls.length;
  }
  // 母数: `ci.yml` の job を 1 つも見ていなければ、上の assert は 1 件も走っていない。
  assert.ok(checkedJobs > 0, `NONREQUIRED_CHECKS の中に ci.yml の job が 1 つも無い: ${nonrequired.join(", ")}`);
  // 母数（#757）: allowlist は「1 件も無い」を無条件に許す。**起動が 0 件なら何も見ていない。**
  assert.ok(allowedCalls > 0, `必須外 job の中に stale-base.sh の起動が 1 件も無い（この検査は空回りしている。#1162）`);

  // **逆向き**: 「赤いまま通してよい」検査が、**必須でない job の中に在る**こと。
  // これが無いと、`--net-deletions` を必須側に移して**抜け道そのものを消しても**上は緑になる
  // （#858 が解いた #856 の詰まりに戻る。**痩せたら落とす**、#499）。
  for (const mode of PASSABLE_WHEN_RED) {
    const jobsRunningIt = nonrequired.filter((n) => executableLinesOf(jobBodyOf(ciText, n) ?? "").includes(mode));
    assert.deepEqual(
      jobsRunningIt.length,
      1,
      `\`${mode}\`（赤いまま人が読んで通す契約の検査）を走らせる「必須でない」job が ` +
        `${jobsRunningIt.length} 件。1 件であるべき（0 件なら #856 の詰まりに戻り、` +
        `2 件以上なら同じ赤が 2 か所から出る）`,
    );
  }

  // **`stale-base.sh` の起動が、必須側と必須外に分かれて在ること**を母数で押さえる。
  // ci.yml 全体での起動件数と、必須外の job での起動件数が**同数**なら、
  // **必須側に 1 件も残っていない**＝割れていない。
  // **コメント行を数えない**（この行数が偽陽性で膨らむと、下の `<` が意味を失う）。
  const allCalls = (executableLinesOf(ciText).match(/bash scripts\/ci\/stale-base\.sh/g) ?? []).length;
  const nonrequiredCalls = nonrequired
    .map((n) => (executableLinesOf(jobBodyOf(ciText, n) ?? "").match(/bash scripts\/ci\/stale-base\.sh/g) ?? []).length)
    .reduce((a, b) => a + b, 0);
  assert.ok(allCalls >= 2, `ci.yml の stale-base.sh の起動が ${allCalls} 件。割れていない（#1162）`);
  assert.ok(
    nonrequiredCalls >= 1 && nonrequiredCalls < allCalls,
    `stale-base.sh の起動 ${allCalls} 件のうち、必須でない job に在るのは ${nonrequiredCalls} 件。` +
      `1 件以上かつ全部ではない（全部なら必須側が空＝#1162 の穴が全開）`,
  );
});

test("#541 branch-protection.sh の REQUIRED_CHECKS と、このファイルの REQUIRED_CHECKS が一致する", () => {
  const shPath = resolve(here, "../../../deploy/monitor/branch-protection.sh");
  const sh = readFileSync(shPath, "utf8");
  const m = sh.match(/^REQUIRED_CHECKS=\(([^)]*)\)\s*$/m);
  assert.ok(m, "deploy/monitor/branch-protection.sh に REQUIRED_CHECKS=(...) が見つからない");
  const fromShell = m[1].trim().split(/\s+/).filter(Boolean).sort();
  assert.deepEqual(
    fromShell,
    [...REQUIRED_CHECKS].sort(),
    "branch-protection.sh の REQUIRED_CHECKS と packages/etl 側の REQUIRED_CHECKS が食い違っている",
  );
});

/**
 * #1180: **`merge-when-green.sh` の 3 つの配列と、workflow の job 名を突き合わせる。**
 *
 * ## 何が問題だったか（実測）
 *
 * **マージの門が毎回・必ずこう鳴っていた**（実測 4 回。2026-10-03 に 2 回、10-04 に 2 回）:
 *
 *     note: 知らない検査があります（必須として扱います。…）: issue-secrets stale-base-net-deletions
 *
 * **毎回鳴る警告は読まれなくなる**ので、**本当に新しい job が増えたときの同じ文面が埋もれる**
 * ——**#1185（93 時間正しく鳴っていた監視を誰も見なかった）の前段階そのものである。**
 *
 * **そして実害は警告だけではなかった**: どちらの配列にも無い名前は
 * `is_required_check` の fail-closed で**必須に数えられる**。**`EXEMPT_FROM_REQUIRED`
 * （このファイルの上の allowlist）は、まさにその job たちを「必須にしてはいけない」と
 * 明記している**——必須にすると全 PR が永久に pending になるからである。
 * **2 つのファイルが逆のことを言っていた。**
 *
 * ## 受け入れ条件 4 への答え: **完全な導出はできない。できない理由を書く**
 *
 * **「`ci.yml` から 3 つの配列を導出する」は、`REQUIRED` と `NONREQUIRED` の**
 * **境目については原理的にできない。** 理由は 2 つある:
 *
 * **(1) 「赤いが通してよい」は YAML に書かれていない。**
 * `stale-base`（必須）と `stale-base-net-deletions`（必須でない）は、**YAML の上では
 * 同じ形をした 2 つの job である**——`if:` も `needs:` も `runs-on:` も同じで、
 * 違うのは `run:` が渡すフラグだけ。**両者を分けているのは
 * 「`--net-deletions` は移動・整理で正常に赤くなる（4 件中 2 件が本物）」という
 * 人間の判断**であって、**機械が読める標識ではない**（#836 / #858 / #1162）。
 * **導出すると、この判断が消える。**
 *
 * **(2) 必須かどうかの最終的な権限は GitHub 側に在り、リポジトリの中に無い。**
 * `required_status_checks.contexts` は **4 件**（実測 2026-10-03:
 * `["check","gitleaks","forbidden-patterns","audit"]`）で、**`ci.yml` には書かれていない。**
 * **この道具はそれより厳しくしてよいが、緩めてはいけない**（#858 の但し書き）。
 * **`ci.yml` から導出すると、GitHub 側の 4 件との関係が切れる。**
 *
 * **＝ だから「導出」ではなく「突き合わせ」にした。** **値は 3 つとも人が書く**（#499:
 * 期待値はハードコードする）**が、「どれかに載っていること」は機械が確かめる。**
 * **人が忘れられるのは「足すこと」だけで、「足し忘れ」は必ず落ちる。**
 *
 * **導出できる部分はある**: **`PR_GATED_CHECKS` の中身は workflow から判定できる**
 * （`if:` がイベントで閉じている / `pull_request:` が `paths:` で絞られている）。
 * **下の 2 本目がそれを実際に判定して、人が書いた一覧と突き合わせる。**
 *
 * ## 走査が縮退したら落ちる（#1147 / #1118 で 2 回踏んだ型）
 *
 * **母数を 3 つとも assert する**: job が 0 件・配列が読めない・配列が空、のどれでも落ちる。
 */
function shellArrayOf(sh: string, name: string): string[] {
  const m = sh.match(new RegExp(`^${name}=\\(([^)]*)\\)\\s*$`, "m"));
  assert.ok(m, `scripts/po/merge-when-green.sh に ${name}=(...) が見つからない`);
  return m[1].trim().split(/\s+/).filter(Boolean);
}

test("#1180 PR に現れうる job は、merge-when-green.sh の 3 つの配列のどれかに載っている", () => {
  const shPath = resolve(here, "../../../scripts/po/merge-when-green.sh");
  const sh = readFileSync(shPath, "utf8");

  const required = shellArrayOf(sh, "REQUIRED_CHECKS");
  const nonrequired = shellArrayOf(sh, "NONREQUIRED_CHECKS");
  const prGated = shellArrayOf(sh, "PR_GATED_CHECKS");

  // 母数（#757）: 3 つとも空でないこと。**空なら下の差集合が「全部載っている」に見える**
  // ——いや、逆に全部落ちる向きだが、**`prGated` が空のときだけは
  // 「#1180 の前に戻った」ことが差集合に出ない場合がある**ので明示的に見る。
  assert.ok(required.length > 0, "REQUIRED_CHECKS が空（配列を読めていない。#1147 の縮退）");
  assert.ok(nonrequired.length > 0, "NONREQUIRED_CHECKS が空（配列を読めていない）");
  assert.ok(prGated.length > 0, "PR_GATED_CHECKS が空（#1180 の前に戻っている）");

  // **check-run 名は job 名である**（workflow の名前ではない）。`guard` は 3 つの
  // workflow に在るが、check-run としては 1 つの名前にしかならない。
  const onPRJobNames = [...new Set(allJobs.filter((j) => j.onPullRequest).map((j) => j.name))].sort();

  // 母数（#757）: **glob が 0 件 / YAML が読めない**と、ここが空になって下の差集合が
  // 空になり「全部載っている」という嘘の緑になる（#1147 / #1118 で 2 回踏んだ型）。
  assert.ok(
    onPRJobNames.length >= 8,
    `pull_request で走る job が ${onPRJobNames.length} 件しか見つからない（実測 2026-10-04 は 11 件）。` +
      `走査が縮退している（#1147 / #1118）`,
  );

  const known = new Set([...required, ...nonrequired, ...prGated]);
  const missing = onPRJobNames.filter((n) => !known.has(n));
  assert.deepEqual(
    missing,
    [],
    `PR の check-run として現れうる job が merge-when-green.sh のどの配列にも無い: ${missing.join(", ")}。` +
      `**この道具は毎回「知らない検査があります」と鳴り、かつ fail-closed で必須に数える**` +
      `（paths 限定の guard なら、赤いとき --allow-nonrequired-red でも通せなくなる）。` +
      `REQUIRED_CHECKS / NONREQUIRED_CHECKS / PR_GATED_CHECKS のどれかに足すこと（#1180）`,
  );

  // **逆向き（痩せたら落とす。#499）**: 配列にある名前は、実在する job に対応している。
  // **これが無いと、job を消しても改名しても配列が浮いたまま緑になる。**
  const allJobNames = new Set(allJobs.map((j) => j.name));
  const dangling = [...known].filter((n) => !allJobNames.has(n)).sort();
  assert.deepEqual(
    dangling,
    [],
    `merge-when-green.sh の配列に名前があるが、対応する job が実在しない（消えた/改名された）: ${dangling.join(", ")}`,
  );
});

/**
 * #1180: **`PR_GATED_CHECKS` に載せてよい条件が、workflow 側で本当に成り立っているか。**
 *
 * **#940 が `EXEMPT_FROM_REQUIRED` に対してやったことの、`PR_GATED_CHECKS` 版である**
 * ——**理由を書いた側（配列）と、理由が成り立つ側（workflow）を突き合わせる。**
 *
 * **載せてよい条件は 2 つだけ**（どちらも「PR の内容と無関係に走らないことがある」）:
 *   (a) job 直下の `if:` が `github.event_name` で閉じている（PR では必ず skipped）
 *   (b) `on: pull_request:` が `paths:` で絞られている（触らない PR では check-run が出ない）
 *
 * **これが #1180 の受け入れ条件 3 が言う「2 層目」である。**
 * **1 層目**（`EXEMPT_FROM_REQUIRED` との一致、下）は**「必須にしてはいけない job と
 * 一致しているか」**を見る。**2 層目**（ここ）は**「なぜ必須にしてはいけないのか」**を
 * **workflow の実ファイルで**確かめる。**相補的である**: 1 層目は
 * `EXEMPT_FROM_REQUIRED` 自身が腐ったら一緒に腐るが、**2 層目は workflow を読むので
 * 腐らない。** 逆に 2 層目は「条件を満たす job を配列から落とす」のを検出しないが、
 * **1 層目が検出する。**
 */
test("#1180 PR_GATED_CHECKS の各名前は、`if:` で閉じているか paths で絞られている", () => {
  const shPath = resolve(here, "../../../scripts/po/merge-when-green.sh");
  const prGated = shellArrayOf(readFileSync(shPath, "utf8"), "PR_GATED_CHECKS");
  assert.ok(prGated.length > 0, "PR_GATED_CHECKS が空。この検査は何も見ていない（#757）");

  let gatedByIf = 0;
  let gatedByPaths = 0;
  for (const name of prGated) {
    // **その名前を持つ job が在る workflow を全部見る**（`guard` は 3 ファイルに在る）。
    const owners = allJobs.filter((j) => j.name === name);
    assert.ok(owners.length > 0, `PR_GATED_CHECKS の \`${name}\` に対応する job が実在しない`);
    for (const owner of owners) {
      const text = readFileSync(resolve(wfDir, owner.file), "utf8");
      const cond = jobIfOf(text, name);
      // **`/github\.event_name/` に当たるかでは判定しない**（`stale-base` の
      // `if: github.event_name == 'pull_request'` が当たってしまう。実測で踏んだ）。
      // **式を `pull_request` で畳んで、必ず false になることを確かめる。**
      const byIf = jobIfIsFalseOnPullRequest(cond);
      const byPaths = pullRequestIsPathLimited(text);
      assert.ok(
        byIf || byPaths,
        `${owner.file}:${name} は PR_GATED_CHECKS に在るのに、job 直下の \`if:\` が` +
          `イベントで閉じてもおらず、\`on: pull_request:\` が \`paths:\` でも絞られていない。` +
          `**つまりこの job は PR で必ず走る**ので、走らなかったら異常である（#1180）`,
      );
      if (byIf) gatedByIf++;
      else gatedByPaths++;
    }
  }
  // 母数（#757）: **2 つの条件がどちらも実在していること。** 片方が 0 件なら、
  // その枝は 1 度も踏まれていない＝**条件を 1 つしか検査していない。**
  assert.ok(gatedByIf > 0, `\`if:\` で閉じた job が 0 件（(a) の枝が空回りしている）`);
  assert.ok(gatedByPaths > 0, `paths で絞られた job が 0 件（(b) の枝が空回りしている）`);
});

/**
 * #1180: **`PR_GATED_CHECKS` と `EXEMPT_FROM_REQUIRED` が同じものを指している**こと。
 *
 * **これが「2 つのファイルが逆のことを言っていた」を塞ぐ 1 層目である。**
 * `EXEMPT_FROM_REQUIRED` は「**必須にしてはいけない** job」の一覧で、
 * `PR_GATED_CHECKS` は「merge-when-green.sh が**必須に数えない** job」の一覧。
 * **同じことを 2 つのファイルで言っているので、ずれたら落とす**（#1056 / #1189 と同じ型）。
 *
 * **`stale-base` / `stale-base-net-deletions` / `docker-web` / `pr-closes` は
 * `EXEMPT_FROM_REQUIRED` に在るが `PR_GATED_CHECKS` には**入らない**:
 * **あれらは PR で必ず走る**（`if:` はイベントで閉じておらず、`paths:` でも絞られていない）。
 * **「GitHub の必須に登録していない」と「PR で走らないことがある」は別の問いである。**
 * **その差は下で明示的に固定する**——**差が消えたら落ちる。**
 */
test("#1180 PR_GATED_CHECKS は、必須外 allowlist のうち「PR で走らないことがある」ものと一致する", () => {
  const shPath = resolve(here, "../../../scripts/po/merge-when-green.sh");
  const prGated = [...shellArrayOf(readFileSync(shPath, "utf8"), "PR_GATED_CHECKS")].sort();

  // `EXEMPT_FROM_REQUIRED` のうち、**workflow が「PR で走らないことがある」と言っている**もの。
  // **ここは導出する**（workflow の実ファイルから判定する）——**この一覧だけは
  // 人が書かなくてよい部分である。**
  const gatedFromWorkflows = [
    ...new Set(
      EXEMPT_FROM_REQUIRED.filter((jobId) => {
        const [file, name] = jobId.split(":");
        const text = readFileSync(resolve(wfDir, file), "utf8");
        const cond = jobIfOf(text, name);
        return jobIfIsFalseOnPullRequest(cond) || pullRequestIsPathLimited(text);
      }).map((jobId) => jobId.split(":")[1]),
    ),
  ].sort();

  // 母数（#757）: 0 件なら下の deepEqual は「両方空」で緑になりうる。
  assert.ok(
    gatedFromWorkflows.length > 0,
    "必須外 allowlist に「PR で走らないことがある」job が 1 件も無い（判定が縮退している）",
  );

  assert.deepEqual(
    prGated,
    gatedFromWorkflows,
    `merge-when-green.sh の PR_GATED_CHECKS と、workflow から導いた「PR で走らないことがある job」が食い違っている。` +
      `**片方だけ直すと、門が毎回鳴るか（足りない）、走るはずの job を数えなくなる（多い）**（#1180）`,
  );

  // **差を固定する**（#499: allowlist は中身も固定する）。**`EXEMPT_FROM_REQUIRED` に
  // 在るが `PR_GATED_CHECKS` に無い＝「PR で必ず走るが、GitHub の必須には登録していない」job。**
  // **この差が空になったら、上の deepEqual は「全部 gated」でも通ってしまう。**
  const alwaysRunsOnPR = [...new Set(EXEMPT_FROM_REQUIRED.map((e) => e.split(":")[1]))]
    .filter((n) => !prGated.includes(n))
    .sort();
  assert.deepEqual(
    alwaysRunsOnPR,
    ["docker-web", "lint", "pr-closes", "shell-tests", "site-build", "stale-base", "stale-base-net-deletions", "test-etl-1", "test-etl-2", "test-web"],
    "「PR で必ず走るが必須にしていない」job の顔ぶれが変わった（#1180）",
  );
});

/**
 * **`check` は分けた job のまとめ役である。** 必須の検査は `check` という名前しか見ないので、
 * 分けた job が success 以外で終わったとき、または job を `needs` に入れ忘れたときに
 * `check` が緑になると、検査が落ちたまま main に入る。
 */
const CI = readFileSync(resolve(wfDir, "ci.yml"), "utf8");
/** `check` に入れない job。どれも自分の名前で合否を出す（上の EXEMPT_FROM_REQUIRED に理由が在る） */
const NOT_UNDER_CHECK = ["check", "docker-web", "stale-base", "stale-base-net-deletions"];

function checkNeeds(): string[] {
  const m = /^ {4}needs: \[([^\]]+)\]$/m.exec(jobBodyOf(CI, "check") ?? "");
  assert.ok(m, "ci.yml の check に needs: [...] が見つからない");
  return m[1].split(",").map((s) => s.trim());
}

test("check は分けた job を 1 つ残らず needs に持つ", () => {
  const split = allJobs.filter((j) => j.file === "ci.yml" && !NOT_UNDER_CHECK.includes(j.name)).map((j) => j.name);
  assert.ok(split.length > 0, "分けた job が 1 つも見つからない（走査が縮退している）");
  assert.deepEqual(checkNeeds().sort(), split.sort(), "check の needs と、ci.yml の job が食い違っている。needs に無い job は落ちても check が緑になる");
});

test("check は必ず走る（skipped の必須検査を GitHub は合格と数える）", () => {
  assert.equal(jobIfOf(CI, "check"), "always()");
  // 失敗を success に見せる書き方を ci.yml に持ち込ませない
  assert.doesNotMatch(executableLinesOf(CI), /continue-on-error/);
});

test("check の判定は、全部 success のときだけ通る（failure / cancelled / skipped / 欠けは落ちる）", () => {
  const body = jobBodyOf(CI, "check") ?? "";
  const run = body.split(/^ {8}run: \|\n/m);
  assert.equal(run.length, 2, "check の run: は 1 つの想定");
  const names = checkNeeds();
  const exitOf = (needs: Record<string, { result: string }>) => {
    const r = spawnSync("bash", ["-e", "-c", run[1].replace(/^ {10}/gm, "")], {
      encoding: "utf8",
      env: { ...process.env, NEEDS: JSON.stringify(needs) },
    });
    assert.equal(r.error, undefined);
    return r.status;
  };
  const all = Object.fromEntries(names.map((n) => [n, { result: "success" }]));
  assert.equal(exitOf(all), 0, "全部 success なら通る");
  for (const n of names) {
    for (const result of ["failure", "cancelled", "skipped", ""]) {
      assert.equal(exitOf({ ...all, [n]: { result } }), 1, `${n} が「${result}」なのに check が通る`);
    }
    const { [n]: _dropped, ...rest } = all;
    assert.equal(exitOf(rest), 1, `needs から ${n} が欠けているのに check が通る`);
  }
  assert.equal(exitOf({}), 1, "needs が空なのに check が通る");
});
