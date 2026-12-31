import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../../../.github/workflows/link-check.yml", import.meta.url), "utf8");

const BROKEN = "一次資料リンクが 404 を返している（link-check.yml）";
const DOWN = "一次資料のサイトが止まっていて、リンクが開けない（link-check.yml）";
const INCOMPLETE = "一次資料リンクの確認が最後まで終わらなかった（link-check.yml）";

const GONE_LINE = "fail https://www.pref.tokushima.lg.jp/file/attachment/1075652.pdf 404 broken";
const downLine = (n: number) => `fail https://pref.akita.gsl-service.net/doc/${n}/ 503 down`;

interface Posted { title: string; body: string }

/** 失敗 Issue の step の script を取り出し、GitHub を模したものに向けて実際に流す。 */
async function report(log: string[] | undefined, openTitles: string[] = []): Promise<{ created: Posted[]; commented: Posted[] }> {
  const marker = "          script: |\n";
  const script = workflow.slice(workflow.indexOf(marker) + marker.length);
  const created: Posted[] = [];
  const commented: Posted[] = [];
  const github = {
    paginate: async () => openTitles.map((title, number) => ({ title, number })),
    rest: { issues: {
      listForRepo: null,
      createComment: async ({ issue_number, body }: { issue_number: number; body: string }) => { commented.push({ title: openTitles[issue_number], body }); },
      create: async ({ title, body }: Posted) => { created.push({ title, body }); return { data: { number: 1 } }; },
    } },
  };
  const fs = { readFileSync: () => { if (!log) throw new Error("ENOENT"); return log.join("\n"); } };
  const AsyncFunction = (async () => {}).constructor as new (...a: string[]) => (...a: unknown[]) => Promise<void>;
  await new AsyncFunction("github", "context", "core", "require", script)(
    github, { serverUrl: "https://example.test", repo: { owner: "o", repo: "r" }, runId: 7 }, { info: () => {} }, () => fs);
  return { created, commented };
}

test("#1297 サイトの停止が 60 件あっても、リンク切れは別の Issue に載る", async () => {
  const { created } = await report([...Array.from({ length: 60 }, (_, i) => downLine(i)), GONE_LINE, "summary: checked=747 failed=61"]);
  assert.deepEqual(created.map((c) => c.title), [BROKEN, DOWN]);
  assert.match(created[0].body, /1075652\.pdf 404/);
  assert.doesNotMatch(created[0].body, /akita/);
  assert.match(created[1].body, /pref\.akita\.gsl-service\.net: 60 件/);
  assert.match(created[1].body, /ほか 10 件/);
  assert.doesNotMatch(created[1].body, /1075652/);
});

test("#1297 片方だけなら、もう片方の Issue には触らない", async () => {
  const open = [BROKEN, DOWN];
  assert.deepEqual((await report([downLine(1)], open)).commented.map((c) => c.title), [DOWN]);
  assert.deepEqual((await report([GONE_LINE], open)).commented.map((c) => c.title), [BROKEN]);
});

test("#1297 既に開いている Issue には追記し、無いほうは新しく立てる", async () => {
  const { created, commented } = await report([GONE_LINE, downLine(1)], [BROKEN]);
  assert.deepEqual(commented.map((c) => c.title), [BROKEN]);
  assert.match(commented[0].body, /1075652\.pdf 404/);
  assert.deepEqual(created.map((c) => c.title), [DOWN]);
});

test("#1297 種類の読めない fail 行は、リンク切れとして知らせる", async () => {
  const { created } = await report(["fail https://www.pref.tokushima.lg.jp/x.pdf 404"]);
  assert.deepEqual(created.map((c) => c.title), [BROKEN]);
});

test("#1297 一覧が出る前に止まったら、確かめられていないことを知らせる", async () => {
  for (const log of [undefined, [""]]) assert.deepEqual((await report(log)).created.map((c) => c.title), [INCOMPLETE]);
});

test("#1297 確認の step は、job より先に時間切れになる（job の時間切れでは Issue が立たない）", () => {
  const job = Number(workflow.match(/^ {4}timeout-minutes: (\d+)$/m)?.[1]);
  const step = Number(workflow.match(/^ {8}timeout-minutes: (\d+)$/m)?.[1]);
  assert.ok(step > 0 && step + 5 <= job, `step ${step} 分 / job ${job} 分`);
});
