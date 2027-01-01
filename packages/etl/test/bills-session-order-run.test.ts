import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import iconv from "iconv-lite";
import type { Bill, Member } from "@seiji-kiroku/shared";
import { stableJson } from "../src/json.ts";

/**
 * 過去の回次だけを取り直しても、議案の値が古い回次のものに戻らないこと（#1284）。
 *
 * 第200〜216回だけの取り直し（#1205）で、1,941 件中 18 件の議案が第217〜220回のページの値から
 * 第215・216回のページの値に戻り、次の日次データが入るまで `main` の `data/` に残っていた。
 * `cli.ts` を子プロセスで走らせ、取得だけを差し替えて、書き出された `bills/` を比べる。
 */
const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const GIAN = "https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian";

/** 経過ページの実物（215-衆法-2 の第215・216・220回と、216-衆法-9 の第216・217・220回）。 */
const realPage = (id: string) => iconv.decode(readFileSync(new URL(`./fixtures/shugiin-keika-${id}.htm`, import.meta.url)), "Shift_JIS");

/** `number` が無い議案は、番号の列が無い「決算その他」の表に載る（#1644）。 */
interface Listed { session: number; number?: number; kindText?: string; title?: string; keika: string; status: string; html: string }
const bill215 = (keika: string, status: string): Listed => ({ session: 215, number: 2, keika, status, html: realPage(keika) });
const bill216 = (keika: string, status: string): Listed => ({ session: 216, number: 9, keika, status, html: realPage(keika) });
const property216 = (keika: string, status: string): Listed =>
  ({ session: 216, kindText: "国有財産", title: "令和五年度国有財産増減及び現在額総計算書", keika, status, html: realPage(keika) });

/** 審議回次 → その回次の一覧に載る議案。 */
const LISTS: Record<number, Listed[]> = {
  215: [bill215("1DDD786", "衆議院で閉会中審査")],
  216: [bill215("1DDD7B6", "衆議院で閉会中審査"), bill216("1DDDBA6", "衆議院で閉会中審査"), property216("1DDD8AE", "衆議院で閉会中審査")],
  217: [bill216("1DDDD82", "衆議院で閉会中審査"), property216("1DDDDF6", "衆議院で閉会中審査")],
  220: [
    bill215("1DE0CA6", "未了"),
    bill216("1DE0AEE", "未了"),
    property216("1DE0B86", "未了"),
  ],
};
const ALL = Object.keys(LISTS).map(Number);

const listPage = (bills: Listed[]) =>
  `<table><caption>衆法の一覧</caption><tr><th>提出回次</th><th>番号</th><th>議案件名</th><th>審議状況</th><th>経過情報</th></tr>${bills
    .filter((b) => b.number !== undefined)
    .map((b) => `<tr><td>${b.session}</td><td>${b.number}</td><td>件名</td><td>${b.status}</td><td><a href="./keika/${b.keika}.htm">経過</a></td></tr>`).join("")}</table>
  <table><caption>決算その他</caption><tr><th>種類</th><th>提出回次</th><th>議案件名</th><th>審議状況</th><th>経過情報</th></tr>${bills
    .filter((b) => b.number === undefined)
    .map((b) => `<tr><td>${b.kindText}</td><td>${b.session}</td><td>${b.title}</td><td>${b.status}</td><td><a href="./keika/${b.keika}.htm">経過</a></td></tr>`).join("")}</table>`;

const PAGES: Record<string, string> = Object.fromEntries(Object.entries(LISTS).flatMap(([s, bills]) => [
  [`${GIAN}/kaiji${s}.htm`, listPage(bills)],
  ...bills.map((b) => [`${GIAN}/keika/${b.keika}.htm`, b.html]),
]));

/** 名簿が 0 件だと議案に届く前に止まるので 1 人だけ返す。 */
const MEMBER: Member = {
  id: "m_fixture", name: "一 郎", kana: "いち ろう", house: "sangiin", current: true,
  terms: [{ house: "sangiin", group: "自民", district: "東京", from: "", sessionFrom: 215 }],
  sourceUrl: "https://www.sangiin.go.jp/japanese/joho1/kousei/giin/221/giin.htm",
};

/** 差し替える import（`src/` からの相対）→ stub。衆院議案は `fetchText` だけを差し替え、一覧と経過ページの読み方は本物を使う。 */
const STUBS: Record<string, string> = {
  "fetch.ts": `const PAGES = ${JSON.stringify(PAGES)};
export const fetchText = async (u) => { if (!(u in PAGES)) throw new Error("fixture に無い取得: " + u); console.log("GET " + u); return PAGES[u]; };`,
  "sources/sangiin-members.ts": `export const fetchMembers = async () => ${JSON.stringify([MEMBER])};`,
  "sources/shugiin-groups.ts": `export const fetchOfficialGroupNames = async () => new Map();`,
  "sources/shugiin-members.ts": `export const fetchShugiinMembers = async () => ({ members: [], asOf: "2026-10-01" });`,
  "sources/sangiin-votes.ts": `export const listRollCalls = async () => []; export const standingVoteNote = () => undefined;`,
  "sources/sangiin-bills.ts": `export const fetchBills = async () => [];`,
  "sources/sangiin-nominations.ts": `export const fetchSangiinNominations = async () => [];`,
  "sources/kokkai-speeches.ts": `export const fetchSpeeches = async () => [];`,
  "sources/shugiin-questions.ts": `export const fetchShugiinQuestions = async () => [];`,
  "sources/sangiin-questions.ts": `export const fetchSangiinQuestions = async () => [];`,
  "sources/kokkai-attendance.ts": `export const fetchCommitteeAttendance = async () => [];`,
  "sources/diet-sessions.ts": `export const fetchDietSessions = async () => [{ session: 200, convened: "2019-10-04" }];`,
  "sources/kokkai-committee.ts": `export const fetchCommitteeRosters = async () => [];`,
  "sources/kantei-cabinet.ts": `export const fetchCabinetPosts = async () => ({ pages: [], posts: [] });`,
};

async function writeHook(work: string): Promise<string> {
  const src = pathToFileURL(join(repo, "packages/etl/src/")).href;
  const map: [string, string][] = [];
  for (const [i, [rel, body]] of Object.entries(STUBS).entries()) {
    const real = new URL(rel, src).href;
    const file = join(work, `stub${i}.mjs`);
    await writeFile(file, `export * from ${JSON.stringify(real)};\n${body}\n`);
    map.push([real, pathToFileURL(file).href]);
  }
  const dataUrl = pathToFileURL(join(work, "data", "/")).href;
  await writeFile(join(work, "loader.mjs"), `
const MAP = new Map(${JSON.stringify(map)});
const STUB_FILES = new Set(MAP.values());
export async function resolve(spec, ctx, next) {
  const r = await next(spec, ctx);
  const to = STUB_FILES.has(ctx.parentURL) ? undefined : MAP.get(r.url);
  return to ? { ...r, url: to, shortCircuit: true } : r;
}
export async function load(url, ctx, next) {
  const r = await next(url, ctx);
  if (url !== ${JSON.stringify(new URL("cli.ts", src).href)}) return r;
  const before = r.source.toString();
  const source = before.replace(/new URL\\(\\s*"\\.\\.\\/\\.\\.\\/\\.\\.\\/data\\/"\\s*,\\s*import\\.meta\\.url\\s*\\)/, ${JSON.stringify(JSON.stringify(dataUrl))});
  if (source === before) throw new Error("cli.ts の DATA を差し替えられなかった");
  return { ...r, source };
}
`);
  const hook = join(work, "hook.mjs");
  await writeFile(hook, `import { register } from "node:module";\nregister("./loader.mjs", import.meta.url);\n`);
  return pathToFileURL(hook).href;
}

/** 空の `data/` から `pnpm etl <回次…>` を順に走らせ、最後の `bills/` と最後の実行のログを返す。 */
async function etl(...runs: number[][]): Promise<{ bills: Record<string, Bill>; log: string }> {
  const work = await mkdtemp(join(tmpdir(), "giinrecord-1284-"));
  const data = join(work, "data");
  for (const rel of ["rollcalls/index.json", "members/index.json", "assemblies/index.json", "unmatched.json"]) {
    await mkdir(join(data, rel, ".."), { recursive: true });
    await writeFile(join(data, rel), stableJson([]));
  }
  // 歴代の内閣の役職（#1141）は cli.ts が読むだけのファイル。無ければ cli.ts は止まるので、実物を置く。
  await mkdir(join(data, "cabinets"));
  await copyFile(join(repo, "data/cabinets/history.json"), join(data, "cabinets/history.json"));
  const hook = await writeHook(work);
  let log = "";
  for (const sessions of runs) {
    const { stdout, stderr } = await run(
      process.execPath, ["--import", "tsx", "--import", hook, join(repo, "packages/etl/src/cli.ts"), ...sessions.map(String)],
      { cwd: join(repo, "packages/etl"), timeout: 180_000, maxBuffer: 32 * 1024 * 1024 },
    );
    log = stdout + stderr;
  }
  const bills: Record<string, Bill> = {};
  for (const rel of await readdir(join(data, "bills"), { recursive: true })) {
    if (!/^\d+\/.*\.json$/.test(rel)) continue;
    const bill = JSON.parse(await readFile(join(data, "bills", rel), "utf8")) as Bill;
    bills[bill.id] = bill;
  }
  return { bills, log };
}

const fullRun = etl(ALL);

test("#1284 全回次を読んだとき、後の回次のページが書いた値が残り、書いていない欄だけ前の回次の値が残る", async () => {
  const { bills } = await fullRun;
  assert.deepEqual(Object.keys(bills).sort(), ["215-衆法-2", "216-国有財産-1DDD8AE", "216-衆法-9"]);
  const b = bills["215-衆法-2"];
  assert.equal(b.status, "未了");
  assert.equal(b.submitterText, "階 猛君外五名");
  assert.deepEqual(b.submitterNames, ["階猛", "山井和則", "柚木道義", "中島克仁", "井坂信彦", "早稲田ゆき"]);
  assert.deepEqual(b.received, { shugiin: "2024-11-13" });
  assert.deepEqual(b.referral, { shugiin: { date: "2026-01-23", committee: "厚生労働" } });
  assert.equal(b.result, undefined, "「未了」の議案に、第215回の「閉会中審査」が残っている");
  assert.equal(b.sourceUrl, `${GIAN}/keika/1DE0CA6.htm`);
  const c = bills["216-衆法-9"];
  assert.equal(c.status, "未了");
  assert.deepEqual(c.received, { shugiin: "2024-12-09" });
  assert.equal(c.result, undefined, "「未了」の議案に、第216・217回の「閉会中審査」が残っている");
  assert.deepEqual(c.referral, { shugiin: { date: "2025-01-24", committee: "政治改革に関する特別" } });
  assert.equal(c.sourceUrl, `${GIAN}/keika/1DE0AEE.htm`);
});

test("#1644 番号の無い議案は、回次ごとに id の違うページを 1 件にまとめ、最新の回次の状態にする", async () => {
  const { bills } = await fullRun;
  const b = bills["216-国有財産-1DDD8AE"];
  assert.deepEqual(b.mergedIds, ["216-国有財産-1DDDDF6", "216-国有財産-1DE0B86"]);
  assert.equal(b.status, "未了");
  assert.equal(b.result, undefined, "「未了」の議案に、前の回次の「閉会中審査」が残っている");
  assert.deepEqual(b.received, { shugiin: "2024-11-29" });
  assert.deepEqual(b.referral, { shugiin: { date: "2026-01-23", committee: "決算行政監視" } });
  assert.equal(b.sourceUrl, `${GIAN}/keika/1DE0B86.htm`);
});

for (const [name, runs] of [
  ["全回次のあとに第215・216回だけ取り直す", [ALL, [215, 216]]],
  ["全回次のあとに途中の第217回だけ取り直す", [ALL, [217]]],
  ["第215・217回のあとに、間の第217回を抜かして第216・220回を足す", [[215, 217], [216, 220]]],
  ["新しい回次から順に 1 回次ずつ足す", [[220], [217], [216], [215]]],
  ["回次を飛ばして足し、間を最後に埋める", [[216], [220], [215], [217]]],
] satisfies [string, number[][]][]) {
  test(`#1284 ${name}と、全回次を 1 度に読んだときと同じ議案になる`, async () => {
    const [{ bills }, full] = await Promise.all([etl(...runs), fullRun]);
    assert.deepEqual(bills, full.bills);
  });
}

test("#1284 指定より後の回次では、指定した回次に載り得ない議案（提出回次が後）の経過ページを取りに行かない", async () => {
  const { log } = await etl(ALL, [215]);
  const got = [...log.matchAll(/^GET .*\/(\w+)\.htm$/gm)].map((m) => m[1]);
  assert.deepEqual(got, ["kaiji215", "1DDD786", "kaiji216", "1DDD7B6", "kaiji217", "kaiji220", "1DE0CA6"]);
});
