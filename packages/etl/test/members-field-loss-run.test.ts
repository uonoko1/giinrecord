import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Member, MemberDetail } from "@seiji-kiroku/shared";
import { stableJson } from "../src/json.ts";
import { toSummary } from "../src/sources/sangiin-members.ts";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * `cli.ts` が「議員の個票から項目が消えた」で本当に止まるか（#1283）。`lostMemberFields` の単体テストは、`cli.ts` が
 * 呼ぶのをやめても落ちない。取得を全部塞いだ `cli.ts` を子プロセスで走らせる（bills-field-loss-run.test.ts と同じ技）。
 */

// 実物（第221回の名簿）: 宮出 千慧 [高森 千慧]
const MEMBER: Member = {
  id: "m_025056", name: "宮出 千慧", legalName: "高森 千慧", kana: "みやで ちさと", house: "sangiin",
  terms: [{ house: "sangiin", group: "参政党", district: "大阪", from: "", to: "2031-07-28", sessionFrom: 221 }],
  sourceUrl: "https://www.sangiin.go.jp/japanese/joho1/kousei/giin/221/giin.htm",
};
const { legalName: _dropped, ...WITHOUT_LEGAL_NAME } = MEMBER;
const PREVIOUS: MemberDetail = { ...MEMBER, assemblyId: "diet-sangiin", current: true, terms: [{ ...MEMBER.terms[0], sessionTo: 221 }], timeline: [] };

async function seed(data: string): Promise<void> {
  const files: Record<string, unknown> = {
    "meta.json": { fetchedAt: "2026-12-01T00:00:00.000Z", sessions: [221], sources: [] },
    "members/index.json": [toSummary(PREVIOUS)],
    [`members/${PREVIOUS.id}.json`]: PREVIOUS,
    "bills/index.json": [], "rollcalls/index.json": [], "assemblies/index.json": [], "unmatched.json": [],
    "cabinets/history.json": JSON.parse(await readFile(join(repo, "data/cabinets/history.json"), "utf8")),
  };
  for (const [rel, value] of Object.entries(files)) {
    await mkdir(join(data, rel, ".."), { recursive: true });
    await writeFile(join(data, rel), stableJson(value));
  }
}

/** `cli.ts` からの import だけを差し替える。塞ぎ漏れた取得は `fetchText` の例外で落ちる。 */
const stubs = (roster: readonly Member[]): Record<string, string> => ({
  "sources/sangiin-members.ts": `export const fetchMembers = async (s) => (s === 221 ? ${JSON.stringify(roster)} : undefined);`,
  "sources/shugiin-groups.ts": `export const fetchOfficialGroupNames = async () => new Map();`,
  "sources/shugiin-members.ts": `export const fetchShugiinMembers = async () => ({ members: [], asOf: "2026-12-01" });`,
  "sources/sangiin-votes.ts": `export const listRollCalls = async () => [];`,
  "sources/sangiin-bills.ts": `export const fetchBills = async () => [];`,
  "sources/shugiin-bills.ts": `export const fetchShugiinBills = async () => [];`,
  "sources/sangiin-nominations.ts": `export const fetchSangiinNominations = async () => [];`,
  "sources/kokkai-speeches.ts": `export const fetchSpeeches = async () => [];`,
  "sources/shugiin-questions.ts": `export const fetchShugiinQuestions = async () => [];`,
  "sources/sangiin-questions.ts": `export const fetchSangiinQuestions = async () => [];`,
  "sources/kokkai-attendance.ts": `export const fetchCommitteeAttendance = async () => [];`,
  "session-dates.ts": `export const currentDietSessions = async () => [{ session: 200, convened: "2019-10-04" }];`,
  "sources/kokkai-committee.ts": `export const fetchCommitteeRosters = async () => [];`,
  "sources/kantei-cabinet.ts": `export const fetchCabinetPosts = async () => ({ pages: [], posts: [] });`,
  "fetch.ts": `export const fetchText = async (u) => { throw new Error("塞いでいない取得: " + u); };`,
});

/** `pnpm etl 221` を取得なし・一時ディレクトリで走らせる。非0終了も結果として返す。 */
async function etl(roster: readonly Member[]): Promise<{ code: number; log: string; member: MemberDetail }> {
  const work = await mkdtemp(join(tmpdir(), "giinrecord-1283-"));
  try {
    const data = join(work, "data");
    await seed(data);
    const src = pathToFileURL(join(repo, "packages/etl/src/")).href;
    const map: [string, string][] = [];
    for (const [spec, body] of Object.entries(stubs(roster))) {
      const real = new URL(spec, src).href;
      const file = join(work, `stub${map.length}.mjs`);
      await writeFile(file, `export * from ${JSON.stringify(real)};\n${body}\n`);
      map.push([real, pathToFileURL(file).href]);
    }
    await writeFile(join(work, "loader.mjs"), `
      const MAP = new Map(${JSON.stringify(map)});
      const CLI = ${JSON.stringify(new URL("cli.ts", src).href)};
      export async function resolve(spec, ctx, next) {
        const r = await next(spec, ctx);
        const to = ctx.parentURL === CLI || ctx.parentURL === new URL("kokkai.ts", CLI).href ? MAP.get(r.url) : undefined;
        return to ? { ...r, url: to, shortCircuit: true } : r;
      }
      export async function load(url, ctx, next) {
        const r = await next(url, ctx);
        if (url !== CLI) return r;
        const before = r.source.toString();
        const source = before.replace(/new URL\\(\\s*"\\.\\.\\/\\.\\.\\/\\.\\.\\/data\\/"\\s*,\\s*import\\.meta\\.url\\s*\\)/, ${JSON.stringify(JSON.stringify(pathToFileURL(join(data, "/")).href))});
        if (source === before) throw new Error("cli.ts の DATA を差し替えられなかった");
        return { ...r, source };
      }`);
    const hook = join(work, "hook.mjs");
    await writeFile(hook, `import { register } from "node:module";\nregister("./loader.mjs", import.meta.url);\n`);
    const result = await run(
      process.execPath, ["--import", "tsx", "--import", pathToFileURL(hook).href, join(repo, "packages/etl/src/cli.ts"), "221"],
      { cwd: join(repo, "packages/etl"), timeout: 180_000, maxBuffer: 32 * 1024 * 1024 },
    ).then(
      ({ stdout, stderr }) => ({ code: 0, log: stdout + stderr }),
      (e: { code?: unknown; stdout?: string; stderr?: string }) => ({ code: typeof e.code === "number" ? e.code : -1, log: `${e.stdout ?? ""}${e.stderr ?? ""}` }),
    );
    return { ...result, member: JSON.parse(await readFile(join(data, "members", `${PREVIOUS.id}.json`), "utf8")) as MemberDetail };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

test("#1283 名簿に本名が在れば止まらず、個票に残る", async () => {
  const { code, log, member } = await etl([MEMBER]);
  assert.equal(code, 0, log.slice(-3000));
  assert.match(log, /^done$/m);
  assert.equal(member.legalName, MEMBER.legalName);
});

test("#1283 名簿から本名が消えたら、議員と項目を名指しして data/ を書かずに止まる", async () => {
  const { code, log, member } = await etl([WITHOUT_LEGAL_NAME]);
  assert.equal(code, 1, log.slice(-3000));
  assert.match(log, /member fields lost since the previous output .*: 1 members of 1\n {2}m_025056 \(宮出 千慧\): legalName\n/);
  assert.deepEqual(member, PREVIOUS);
});
