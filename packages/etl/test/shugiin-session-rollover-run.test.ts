import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Member, MemberDetail, MemberSpeeches, Speech } from "@seiji-kiroku/shared";
import { stableJson } from "../src/json.ts";

/**
 * 新しい回次が始まっても、前の回次の衆院の記録が消えないこと（#1643）。
 *
 * 衆院の名簿は「現在」の 1 枚しか公開されない。最新回次が第221回から第222回に進むと名簿は第222回だけを覆い、
 * 第221回の衆院の発言 34,261 件・委員会 2,048 件が在職未確認で落ちるところだった。
 * `cli.ts` を子プロセスで走らせ、取得だけを差し替えて、2 回目の実行のあとの `members/` を見る。
 */
const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const SRC = "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm";

const shugiin = (id: string, name: string, group: string, session: number): Member => ({
  id, name, kana: "かな", house: "shugiin", sourceUrl: SRC,
  terms: [{ house: "shugiin", group, district: "岡山1", from: "", sessionFrom: session }],
});
/** 最新回次 → そのとき公開されている「現在」の名簿。第222回には乙が居らず、丙が居て、甲の会派は改称している。 */
const ROSTERS: Record<number, Member[]> = {
  221: [shugiin("h_kou", "甲", "中道改革連合・無所属", 221), shugiin("h_otsu", "乙", "日本維新の会", 221)],
  222: [shugiin("h_kou", "甲", "中道", 222), shugiin("h_hei", "丙", "日本維新の会", 222)],
};
const speech = (session: number, speakerText: string, speakerGroup: string): Speech => ({
  id: `1${session}05254X00120260301_${speakerText}`, session, memberId: "", speakerText, speakerGroup, house: "shugiin",
  meeting: "本会議 第1号", date: session === 221 ? "2026-03-01" : "2026-11-01", excerpt: "抜粋", chars: 10,
  sourceUrl: `https://kokkai.ndl.go.jp/txt/1${session}05254X00120260301/1`,
} as Speech);
/** 丙の第221回の発言は、当時の名簿に丙が居ないので紐づけない（#230）。 */
const SPEECHES: Record<number, Speech[]> = {
  221: [speech(221, "甲", "中道改革連合・無所属"), speech(221, "乙", "日本維新の会"), speech(221, "丙", "日本維新の会")],
  222: [speech(222, "甲", "中道"), speech(222, "丙", "日本維新の会")],
};
const SANGIIN: Member = {
  id: "m_fixture", name: "一 郎", kana: "いち ろう", house: "sangiin",
  terms: [{ house: "sangiin", group: "自由民主党・無所属の会", district: "東京", from: "", sessionFrom: 221 }],
  sourceUrl: "https://www.sangiin.go.jp/japanese/joho1/kousei/giin/221/giin.htm",
};

const STUBS: Record<string, string> = {
  "sources/sangiin-members.ts": `export const fetchMembers = async () => ${JSON.stringify([SANGIIN])};`,
  "sources/shugiin-members.ts": `const R = ${JSON.stringify(ROSTERS)}; export const fetchShugiinMembers = async (s) => ({ members: R[s], asOf: "2026-12-28" });`,
  "sources/kokkai-speeches.ts": `const S = ${JSON.stringify(SPEECHES)}; export const fetchSpeeches = async (s, house) => house === "shugiin" ? S[s] : [];`,
  "sources/sangiin-votes.ts": `export const listRollCalls = async () => []; export const standingVoteNote = () => undefined;`,
  "sources/sangiin-bills.ts": `export const fetchBills = async () => [];`,
  "sources/shugiin-bills.ts": `export const fetchShugiinBills = async () => [];`,
  "sources/shugiin-questions.ts": `export const fetchShugiinQuestions = async () => [];`,
  "sources/sangiin-questions.ts": `export const fetchSangiinQuestions = async () => [];`,
  "sources/kokkai-attendance.ts": `export const fetchCommitteeAttendance = async () => [];`,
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

interface Kept { name: string; current: boolean | undefined; terms: [string, number, number | undefined][]; speeches: number[] }

/** 空の `data/` から `pnpm etl <回次…>` を順に走らせ、最後の衆院議員と最後の実行のログを返す。 */
async function etl(...runs: number[][]): Promise<{ members: Record<string, Kept>; log: string }> {
  const work = await mkdtemp(join(tmpdir(), "giinrecord-1643-"));
  const data = join(work, "data");
  for (const rel of ["rollcalls/index.json", "members/index.json", "assemblies/index.json", "unmatched.json"]) {
    await mkdir(join(data, rel, ".."), { recursive: true });
    await writeFile(join(data, rel), stableJson([]));
  }
  await mkdir(join(data, "cabinets"));
  await copyFile(join(repo, "data/cabinets/history.json"), join(data, "cabinets/history.json"));
  const hook = await writeHook(work);
  let log = "";
  for (const sessions of runs) {
    ({ stdout: log } = await run(process.execPath, ["--import", "tsx", "--import", hook, join(repo, "packages/etl/src/cli.ts"), ...sessions.map(String)],
      { cwd: join(repo, "packages/etl"), timeout: 180_000, maxBuffer: 32 * 1024 * 1024 }));
  }
  const read = async <T>(rel: string, fallback: T): Promise<T> => {
    try { return JSON.parse(await readFile(join(data, "members", rel), "utf8")) as T; } catch { return fallback; }
  };
  const out: Record<string, Kept> = {};
  for (const id of ["h_kou", "h_otsu", "h_hei"]) {
    const m = await read<MemberDetail | undefined>(`${id}.json`, undefined);
    if (!m) continue;
    const { speeches } = await read<MemberSpeeches>(`${id}/speeches.json`, { id, speeches: [] });
    out[m.name] = { name: m.name, current: m.current, terms: m.terms.map((t) => [t.group, t.sessionFrom, t.sessionTo]), speeches: speeches.map((s) => s.session) };
  }
  return { members: out, log };
}

const AFTER: Record<string, Kept> = {
  甲: { name: "甲", current: true, terms: [["中道", 222, 222], ["中道改革連合・無所属", 221, 221]], speeches: [222, 221] },
  乙: { name: "乙", current: false, terms: [["日本維新の会", 221, 221]], speeches: [221] },
  丙: { name: "丙", current: true, terms: [["日本維新の会", 222, 222]], speeches: [222] },
};

for (const [name, runs] of [
  ["第221回を取り直しながら第222回を足す（日次）", [[221], [221, 222]]],
  ["第222回だけを足す（第221回は引き継ぎ）", [[221], [222]]],
  ["第222回が始まった次の日も同じ", [[221], [221, 222], [221, 222]]],
] satisfies [string, number[][]][]) {
  test(`#1643 ${name}: 第221回の衆院の発言は、当時の名簿に居た人に紐づいたまま残る`, async () => {
    assert.deepEqual((await etl(...runs)).members, AFTER);
  });
}

test("#236 過去の回次だけの実行でも、最新回次の衆院の発言を取得する。名簿の無い第216回は取らない", async () => {
  const { members, log } = await etl([221], [222], [216]);
  assert.deepEqual(members, AFTER);
  assert.deepEqual([...log.matchAll(/^session (\d+): \d+ shugiin speeches/gm)].map((m) => Number(m[1])), [222]);
});
