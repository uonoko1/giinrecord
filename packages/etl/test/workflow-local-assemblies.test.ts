import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// 地方議会 ETL のワークフロー（Issue #157）。選挙区 ETL（districts.yml）と同じ data PR の流れを月次で流す（議会は会期単位で更新される）。
const here = dirname(fileURLToPath(import.meta.url));
const workflow = readFileSync(resolve(here, "../../../.github/workflows/local-assemblies.yml"), "utf8");
const districts = readFileSync(resolve(here, "../../../.github/workflows/districts.yml"), "utf8");
const daily = readFileSync(resolve(here, "../../../.github/workflows/etl.yml"), "utf8");
const pkg = JSON.parse(readFileSync(resolve(here, "../package.json"), "utf8")) as { scripts: Record<string, string> };

function stepBlock(name: string): string {
  const start = workflow.indexOf(`- name: ${name}`);
  assert.ok(start >= 0, `step "${name}" not found`);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n\s*- (name|uses|run|id):/);
  return rest.slice(0, next < 0 ? undefined : next);
}

test("local-assemblies.yml: 月 1 回の schedule と workflow_dispatch で動く", () => {
  assert.match(workflow, /schedule:\s*\n\s*- cron: "\d+ \d+ \d+ \* \*"/, "monthly cron (fixed day of month)");
  assert.match(workflow, /workflow_dispatch:/);
});

test("local-assemblies.yml: 日次と同じイメージで local-cli.ts を ASSEMBLIES（miyagi=pref-04 tokushima=pref-36 tottori=pref-31 mie=pref-24 nara=pref-29 shimane=pref-32 kochi=pref-39 shiga=pref-25 aomori=pref-02 akita=pref-05 saga=pref-41 yamanashi=pref-19 okinawa=pref-47 oita=pref-44 kumamoto=pref-43 gunma=pref-10）の順に、県ごとに独立して走らせる（#1207）", () => {
  assert.match(workflow, /ASSEMBLIES: "miyagi=pref-04 tokushima=pref-36 tottori=pref-31 mie=pref-24 nara=pref-29 shimane=pref-32 kochi=pref-39 shiga=pref-25 aomori=pref-02 akita=pref-05 saga=pref-41 yamanashi=pref-19 okinawa=pref-47 oita=pref-44 kumamoto=pref-43 gunma=pref-10"/, "三重（#203）・奈良（#202）・島根（#221）・高知（#220）も同じループで走る");
  // ループ・pipefail・コンテナの引数は scripts/ci/test/etl-local-each.test.sh が実際に流して見る
  assert.match(stepBlock("Run local assemblies ETL"), /^\s*run: bash scripts\/ci\/etl-local-each\.sh$/m);
});

test("local-assemblies.yml: data PR は別ブランチ名・別の失敗 Issue タイトル・ワークフロー固有の concurrency group（#201）", () => {
  assert.match(workflow, /DATA_BRANCH: data\/local-assemblies/);
  // Sprint 10 レトロ: 日次（バックフィル）と group を共有していたためキャンセルされた。3本の group は互いに別名。
  assert.match(workflow, /concurrency:\s*\n\s*group: etl-local-assemblies\b/);
  const groupOf = (w: string) => w.match(/concurrency:\s*\n\s*group: (\S+)/)?.[1];
  const groups = [workflow, districts, daily].map(groupOf);
  assert.ok(groups.every(Boolean));
  assert.equal(new Set(groups).size, 3, "concurrency group はワークフローごとに別名");
  const title = workflow.match(/FAILURE_ISSUE_TITLE: "([^"]+)"/)?.[1];
  const others = [districts, daily].map((w) => w.match(/FAILURE_ISSUE_TITLE: "([^"]+)"/)?.[1]);
  assert.ok(title);
  assert.match(title, /local-assemblies\.yml/);
  assert.ok(!others.includes(title));
  // 他の ETL と同じ: マージ待ち → deploy-data.yml 起動、失敗 Issue の dedupe
  assert.match(workflow, /gh workflow run deploy-data\.yml --ref main/);
  assert.match(workflow, /Open failure Issue \(deduped by title\)/);
});

test("local-assemblies.yml: Summary に不明セル（推定せず「不明」にした数）と名寄せできなかった氏名の数を出す", () => {
  const block = stepBlock("Job summary");
  assert.match(block, /unknownCells/);
  assert.match(block, /unmatchedNames/);
  assert.match(block, /data\/assemblies\/"\+process\.argv\[2\]\+"\/meta\.json/); // 議会ごとに meta.json を読む
  assert.match(block, /for pair in \$ASSEMBLIES; do/);
});

test("#1207 落ちた県があれば、公開まで終えてから job を失敗にする", () => {
  const names = [...workflow.matchAll(/^      - name: (.+)$/gm)].map((m) => m[1]);
  const at = (name: string): number => {
    assert.ok(names.includes(name), `step "${name}" not found`);
    return names.indexOf(name);
  };
  assert.ok(at("Wait for data PR merge, then deploy") < at("Fail if any assembly failed"));
  assert.ok(at("Fail if any assembly failed") < at("Open failure Issue (deduped by title)"));
  const block = stepBlock("Fail if any assembly failed");
  assert.match(block, /if: steps\.etl\.outputs\.failed != ''/);
  assert.match(block, /^\s*exit 1$/m);
  assert.match(workflow, /- name: Run local assemblies ETL\n\s*id: etl\n/);
  // PR を作る step は既定の if（前の step が成功したときだけ）。全県失敗のときに走らせない
  assert.doesNotMatch(stepBlock("Open / update data PR"), /^\s*if:/m);
});

/** 失敗 Issue の step の script を取り出し、GitHub を模したものに向けて実際に流す。 */
async function openFailureIssue(failures: string | undefined, openIssues: { number: number; title: string }[], HELD_PR = ""): Promise<string> {
  const script = workflow.slice(workflow.indexOf("          script: |\n") + "          script: |\n".length);
  const bodies: string[] = [];
  const github = {
    paginate: async () => openIssues,
    rest: { issues: {
      listForRepo: null,
      createComment: async ({ body }: { body: string }) => { bodies.push(body); },
      create: async ({ body }: { body: string }) => { bodies.push(body); return { data: { number: 1 } }; },
    } },
  };
  const fs = { existsSync: () => failures !== undefined, readFileSync: () => failures };
  const env = { FAILURE_ISSUE_TITLE: "T", HELD_PR };
  const AsyncFunction = (async () => {}).constructor as new (...a: string[]) => (...a: unknown[]) => Promise<void>;
  await new AsyncFunction("github", "context", "core", "require", "process", script)(
    github, { serverUrl: "https://example.test", repo: { owner: "o", repo: "r" }, runId: 7 }, { info: () => {} }, () => fs, { env });
  assert.equal(bodies.length, 1);
  return bodies[0];
}

test("#1207 失敗 Issue に、落ちた県の名前と理由が載る（新しい Issue でも、既にある Issue への追記でも）", async () => {
  const reason = "shimane (pref-32): Error: fetch failed after 3 attempt(s) (`other side closed`)\n";
  for (const open of [[], [{ number: 5, title: "T" }]]) {
    const body = await openFailureIssue(reason, open);
    assert.match(body, /actions\/runs\/7/);
    assert.match(body, /```\nshimane \(pref-32\): Error: fetch failed after 3 attempt\(s\) \('other side closed'\)\n```/);
  }
});

test("#1207 県の失敗ではないとき（PR やマージ待ちの失敗）は、県の欄を出さない", async () => {
  for (const failures of [undefined, ""]) assert.doesNotMatch(await openFailureIssue(failures, []), /失敗した県/);
});

test("門（exit 10）が PR を止めた月は、job が緑でも同じ Issue で知らせる", async () => {
  const block = stepBlock("Open failure Issue (deduped by title)");
  assert.match(block, /^\s*if: failure\(\) \|\| steps\.pr\.outputs\.gate == '10'$/m);
  assert.match(block, /HELD_PR: \$\{\{ steps\.pr\.outputs\.gate == '10' && steps\.pr\.outputs\.number \|\| '' \}\}/);
  for (const open of [[], [{ number: 5, title: "T" }]]) {
    const body = await openFailureIssue("", open, "1900");
    assert.match(body, /公開が止まっ/);
    assert.match(body, /データ PR #1900 は/);
    assert.doesNotMatch(body, /失敗しました|再度失敗/);
    assert.doesNotMatch(await openFailureIssue("", open), /データ PR|止まって/);
  }
});

test("package.json: `pnpm etl:local miyagi` が local-cli.ts を起動する", () => {
  assert.equal(pkg.scripts["etl:local"], "tsx src/local-cli.ts");
});
