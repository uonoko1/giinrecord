import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setCacheDirForTest, setFetchDepsForTest } from "../src/fetch.ts";
import { unreadRollCalls } from "../src/unread-rollcalls.ts";

const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.htm`, import.meta.url), "utf-8");
const url = (id: string) => `https://www.sangiin.go.jp/japanese/touhyoulist/${id.split("-")[0]}/${id}.htm`;
const pdf = (id: string) => url(id).replace(/htm$/, "pdf");
const LIST = `<table><tr><th class="touhyo_date">令和08年12月23日</th><td><a href="222-1223-v001.htm">載っている採決</a></td></tr>
  <tr><td><a href="222-1223-v002.htm">起立採決</a></td></tr><tr><td><a href="222-1223-v003.htm">会期に合わない採決</a></td></tr>
  <tr><td><a href="222-1223-v004.htm">読めなかった採決</a></td></tr>
  <tr><td><a href="222-1223-v005.pdf">内閣総理大臣の指名（１回目の投票）</a></td></tr><tr><td><a href="222-1223-v006.pdf">内閣総理大臣の指名　決選投票</a></td></tr></table>`;
const SITE: Record<string, string> = {
  "https://www.sangiin.go.jp/japanese/touhyoulist/222/vote_ind.htm": LIST,
  [url("222-1223-v002")]: page("216-1224-v001"),
  [url("222-1223-v004")]: page("221-0605-v001"),
};
let dir: string;
const bills = (rows: { session: number; status: string }[]) => writeFile(join(dir, "bills/index.json"), JSON.stringify(rows));

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "giinrecord-unread-"));
  await mkdir(join(dir, "rollcalls"));
  await mkdir(join(dir, "bills"));
  await writeFile(join(dir, "rollcalls/index.json"), JSON.stringify([{ session: 222, sourceUrl: url("222-1223-v001") }]));
  await writeFile(join(dir, "misfiled-rollcalls.json"), JSON.stringify([{ session: 222, sourceUrl: url("222-1223-v003") }]));
  await writeFile(join(dir, "nominations.json"), JSON.stringify([{ session: 222, sourceUrl: pdf("222-1223-v005") }]));
  setCacheDirForTest(join(dir, "cache"));
  setFetchDepsForTest({ sleep: async () => undefined, fetch: async (u) => new Response(SITE[String(u)], { status: SITE[String(u)] ? 200 : 404 }) });
});
after(async () => {
  setCacheDirForTest(undefined);
  setFetchDepsForTest(undefined);
  await rm(dir, { recursive: true });
});

test("一覧に在って data/ に無い採決と首相の指名だけを、件名と URL つきで返す（起立採決と、会期に合わず載せない採決は数えない）", async () => {
  assert.deepEqual(await unreadRollCalls(dir, [222]), [
    { href: pdf("222-1223-v006"), title: "内閣総理大臣の指名　決選投票", dateJa: "令和08年12月23日" },
    { href: url("222-1223-v004"), title: "読めなかった採決", dateJa: "令和08年12月23日" },
  ]);
});

test("始まったばかりの回次は、投票結果一覧のページがまだ無くても、ほかの回次の照合を続ける", async () => {
  await bills([{ session: 222, status: "成立" }, { session: 223, status: "衆議院で審議中" }]);
  assert.deepEqual((await unreadRollCalls(dir, [223, 222])).map((r) => r.href), [pdf("222-1223-v006"), url("222-1223-v004")]);
});

test("成立した議案か、載せた採決が在る回次の一覧が無ければ、採決の前ではないので失敗にする", async () => {
  await bills([{ session: 223, status: "成立" }]);
  await assert.rejects(unreadRollCalls(dir, [223]), /HTTP 404 .*223\/vote_ind/);
  await bills([]);
  await writeFile(join(dir, "nominations.json"), JSON.stringify([{ session: 223, sourceUrl: pdf("223-0110-v001") }]));
  await assert.rejects(unreadRollCalls(dir, [223]), /HTTP 404 .*223\/vote_ind/);
});
