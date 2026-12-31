import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { linkBillPages } from "../src/bill-links.ts";
import { stableJson } from "../src/json.ts";
import type { Bill, BillListItem, fetchBills } from "../src/sources/sangiin-bills.ts";

const page = (n: number) => `https://www.sangiin.go.jp/japanese/joho1/kousei/gian/200/meisai/m${n}.htm`;
const LAW = "法律案（内閣提出）";
const PAGES: { item: BillListItem; decision: string; rollCallIds?: string[] }[] = (
  [
    ["甲法の一部を改正する法律案", LAW, "可決"],
    ["乙法の一部を改正する法律案", LAW, "否決"],
    ["丙法案", LAW, "可決"],
    ["丙法案", LAW, "可決"],
    ["採決の無い法律案", LAW, "可決"],
    ["検査官に丁君を任命することについて同意を求めるの件", "人事案件", "同意", ["200-1101-v004"]],
  ] as const
).map(([title, category, decision, ids], i) => ({ item: { href: page(i), title, category }, decision, rollCallIds: ids && [...ids] }));

const VOTES: Record<string, { title: string; result: string }> = {
  "200-1101-v001": { title: "日程第１　甲法の一部を改正する法律案（内閣提出、衆議院送付）", result: "可決（賛成 2・反対 1）" },
  "200-1101-v002": { title: "日程第２　乙法の一部を改正する法律案（内閣提出、衆議院送付）", result: "可決（賛成 2・反対 1）" },
  "200-1101-v003": { title: "日程第３　丙法案（衆議院提出）", result: "可決（賛成 2・反対 1）" },
  "200-1101-v004": { title: "国家公務員等の任命に関する件「検査官（丁君）」", result: "賛成 2・反対 1" },
};

let dir: string;
let titlesRead: string[];
const file = (id: string) => join(dir, "rollcalls", "200", `${id}.json`);
const read = async (id: string) => JSON.parse(await readFile(file(id), "utf8"));
const results = async () => Object.fromEntries((JSON.parse(await readFile(join(dir, "rollcalls", "index.json"), "utf8")) as { id: string; result: string }[]).map((r) => [r.id, r.result]));

const fetch: typeof fetchBills = async (_, pick = (items) => items) => {
  const picked = new Set(pick(PAGES.map((p) => p.item)));
  const pages = PAGES.filter((p) => picked.has(p.item));
  titlesRead = pages.map((p) => p.item.title);
  return pages.map(({ item, decision, rollCallIds = [undefined] }) => ({ title: item.title, sourceUrl: item.href, plenary: rollCallIds.map((rollCallId) => ({ decision, rollCallId })) }) as Bill);
};

async function seed(ids: string[]): Promise<void> {
  dir = await mkdtemp(join(tmpdir(), "bill-links-"));
  await mkdir(join(dir, "rollcalls", "200"), { recursive: true });
  for (const id of ids) await writeFile(file(id), stableJson({ id, session: 200, title: VOTES[id].title, votes: [{ nameText: "山田 太郎", value: "賛成" }] }));
  await writeFile(join(dir, "rollcalls", "index.json"), stableJson(ids.map((id) => ({ id, session: 200, ...VOTES[id] }))));
  await writeFile(join(dir, "unmatched-bills.json"), stableJson([{ rollCallId: "200-1101-v004" }, { rollCallId: "214-1001-v001" }]));
}
afterEach(() => rm(dir, { recursive: true }));

test("1 件に決まり、議決も公開中の語と同じ採決にだけ URL を付け、ほかの欄は変えない", async () => {
  await seed(Object.keys(VOTES));
  const original = await read("200-1101-v001");
  assert.deepEqual(await linkBillPages(dir, 200, fetch), { rollCalls: 4, linked: 2 });
  assert.equal(await readFile(file("200-1101-v001"), "utf8"), stableJson({ ...original, billUrl: page(0) }));
  assert.equal((await read("200-1101-v002")).billUrl, undefined, "議決の語が公開中のものと違う");
  assert.equal((await read("200-1101-v003")).billUrl, undefined, "同じ件名の議案が 2 つある");
  assert.equal((await read("200-1101-v004")).billUrl, page(5), "件名は違うが、議案ページがこの採決を指している");
});

test("議決の語は、まだ無い採決にだけ足し、照合できていない採決の一覧から外す", async () => {
  await seed(Object.keys(VOTES));
  await linkBillPages(dir, 200, fetch);
  assert.deepEqual(await results(), { ...Object.fromEntries(Object.entries(VOTES).map(([id, v]) => [id, v.result])), "200-1101-v004": "同意（賛成 2・反対 1）" });
  assert.deepEqual(JSON.parse(await readFile(join(dir, "unmatched-bills.json"), "utf8")), [{ rollCallId: "214-1001-v001" }]);
});

test("採決の無い法律案のページは読まない。人事案件などは、件名の合わない採決がある回次でだけ読む", async () => {
  await seed(Object.keys(VOTES));
  await linkBillPages(dir, 200, fetch);
  assert.deepEqual(titlesRead, ["甲法の一部を改正する法律案", "乙法の一部を改正する法律案", "丙法案", "丙法案", "検査官に丁君を任命することについて同意を求めるの件"]);
  await rm(dir, { recursive: true });
  await seed(["200-1101-v001"]);
  await linkBillPages(dir, 200, fetch);
  assert.deepEqual(titlesRead, ["甲法の一部を改正する法律案"]);
});

test("同じ回次の衆議院の記名投票には、参議院の議案ページを付けない", async () => {
  await seed(["200-1101-v001"]);
  const shugiin = stableJson({ id: "200-1101-h001", house: "shugiin", session: 200, title: "甲法の一部を改正する法律案", votes: [] });
  await writeFile(file("200-1101-h001"), shugiin);
  assert.deepEqual(await linkBillPages(dir, 200, fetch), { rollCalls: 1, linked: 1 });
  assert.equal(await readFile(file("200-1101-h001"), "utf8"), shugiin);
});
