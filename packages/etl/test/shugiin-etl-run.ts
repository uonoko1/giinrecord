import { execFile } from "node:child_process";
import { copyFile, cp, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import type { Bill, Member, MemberAssemblyCount, MemberDetail, MemberSpeeches, MemberSummary, Nomination, RollCall, RollCallSummary, Speech } from "@seiji-kiroku/shared";
import { stableJson } from "../src/json.ts";
import type { ListedSession } from "../src/sources/diet-sessions.ts";
import type { CabinetPost } from "../src/sources/kantei-cabinet.ts";
import type { CommitteeMeeting } from "../src/sources/kokkai-attendance.ts";
import type { CommitteeRoster } from "../src/sources/kokkai-committee.ts";
import type { ShugiinRollCall } from "../src/sources/shugiin-votes.ts";

/**
 * `cli.ts` を子プロセスで続けて走らせ、最後の `members/` を見る（#1643 / #1045）。
 * 差し替えるのは取得だけなので、前回出力からの引き継ぎと、公開を止める検査は本物が動く。
 */
const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));

/** 1 回の実行と、そのとき公開されているもの。`dietSessions` の null は会期一覧が読めない日、省略は回次ごとに 1 件の仮の一覧。 */
export interface EtlRun {
  sessions: number[]; roster: Member[]; asOf: string; speeches: Speech[]; bills?: Bill[]; posts?: CabinetPost[];
  rollCalls?: RollCall[]; nominations?: Nomination[]; shugiinVotes?: ShugiinRollCall[]; dietSessions?: ListedSession[] | null;
  attendance?: CommitteeMeeting[]; rosters?: CommitteeRoster[];
  /** 参院の投票結果一覧のページがまだ無い（404 の）回次。 */
  noVoteList?: number[];
  /** 読めない首相の指名の会議録があるときの、その理由。 */
  unreadNomination?: string;
  /** 公式の一覧の、会派略称 → 会派名。null は読めない日、省略は対応表と同じ。 */
  groupNames?: Record<string, string> | null;
  /** 会議録 API が、この回数の取得に答えたあと止まる。 */
  kokkaiStopsAfter?: number;
}

const SANGIIN: Member = {
  id: "m_fixture", name: "一 郎", kana: "いち ろう", house: "sangiin",
  terms: [{ house: "sangiin", group: "自由民主党・無所属の会", district: "東京", from: "", sessionFrom: 221 }],
  sourceUrl: "https://www.sangiin.go.jp/japanese/joho1/kousei/giin/221/giin.htm",
};
const RUN = `import { readFileSync } from "node:fs"; const run = JSON.parse(readFileSync(process.env.ETL_RUN_FIXTURE, "utf8"));`;

/** 会議録の取得。`kokkaiStopsAfter` 回答えたら、停止とみなされた例外にする。 */
const KOKKAI = `${RUN} import { KokkaiOutageError } from ${JSON.stringify(new URL("../src/sources/kokkai-fetch.ts", import.meta.url).href)};
  const kokkai = (rows) => {
    globalThis.kokkaiCalls = (globalThis.kokkaiCalls ?? 0) + 1;
    if (globalThis.kokkaiCalls > (run.kokkaiStopsAfter ?? Infinity)) throw new KokkaiOutageError("HTTP 500");
    return rows ?? [];
  };`;

/** 参院の投票結果一覧。採決と首相の指名は、どちらもこのページから読む。 */
const VOTE_LIST = `${RUN} const listed = (s) => { if (run.noVoteList?.includes(s)) throw new Error("HTTP 404 https://www.sangiin.go.jp/japanese/touhyoulist/" + s + "/vote_ind.htm"); };`;

const STUBS: Record<string, string> = {
  "sources/sangiin-members.ts": `export const fetchMembers = async () => ${JSON.stringify([SANGIIN])};`,
  "sources/shugiin-members.ts": `${RUN} export const fetchShugiinMembers = async () => ({ members: run.roster, asOf: run.asOf });`,
  "sources/shugiin-groups.ts": `${RUN} import { SHUGIIN_GROUPS as TABLE } from ${JSON.stringify(new URL("../src/sources/shugiin-groups.ts", import.meta.url).href)};
    export const fetchOfficialGroupNames = async () => {
      if (run.groupNames === null) throw new Error("会派の一覧が読めない");
      return new Map(Object.entries(run.groupNames ?? TABLE).filter(([abbreviation]) => abbreviation !== "無"));
    };`,
  "sources/kokkai-speeches.ts": `${KOKKAI} export const fetchSpeeches = async (s, house) => kokkai(run.speeches).filter((x) => x.session === s && x.house === house);`,
  "sources/sangiin-votes.ts": `${VOTE_LIST} const all = run.rollCalls ?? [];
    export const listRollCalls = async (s) => (listed(s), all).filter((r) => r.session === s).map((r) => ({ href: r.sourceUrl, title: r.title, dateJa: "" }));
    export const parseRollCall = (_html, url) => all.find((r) => r.sourceUrl === url); export const standingVoteNote = () => undefined;`,
  "sources/shugiin-votes.ts": `${KOKKAI} export const fetchShugiinRollCalls = async (s) => kokkai(run.shugiinVotes).filter((v) => v.rollCall.session === s);`,
  "sources/shugiin-nominations.ts": `${KOKKAI} export const fetchShugiinNominations = async (s, onUnread) => (run.unreadNomination && onUnread(new Error(run.unreadNomination)), kokkai(run.nominations)).filter((n) => n.session === s && n.house === "shugiin");`,
  "sources/sangiin-nominations.ts": `${VOTE_LIST} export const listNominations = async (s) => (listed(s), []);
    export const fetchSangiinNominations = async (s) => (listed(s), run.nominations ?? []).filter((n) => n.session === s && n.house === "sangiin");`,
  "fetch.ts": `export const fetchText = async () => "";`,
  "sources/diet-sessions.ts": `${RUN} export const fetchDietSessions = async () => {
    if (run.dietSessions === null) throw new Error("会期一覧が読めない");
    return run.dietSessions ?? run.sessions.map((session) => ({ session, convened: "2000-01-01" }));
  };`,
  "sources/sangiin-bills.ts": `export const fetchBills = async () => [];`,
  "sources/shugiin-bills.ts": `${RUN} export const fetchShugiinBills = async (s) => (run.bills ?? []).filter((b) => b.session === s);`,
  "sources/shugiin-questions.ts": `export const fetchShugiinQuestions = async () => [];`,
  "sources/sangiin-questions.ts": `export const fetchSangiinQuestions = async () => [];`,
  "sources/kokkai-attendance.ts": `${KOKKAI} export const fetchCommitteeAttendance = async (s) => kokkai(run.attendance).filter((m) => m.session === s);`,
  "sources/kokkai-committee.ts": `${KOKKAI} export const fetchCommitteeRosters = async (s, house) => kokkai(run.rosters).filter((r) => r.session === s && r.house === house);`,
  "sources/kantei-cabinet.ts": `${RUN} export const fetchCabinetPosts = async () => ({ pages: [], posts: run.posts ?? [] });`,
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
  if (!${JSON.stringify(["cli.ts", "session-check-cli.ts"].map((f) => new URL(f, src).href))}.includes(url)) return r;
  const before = r.source.toString();
  const source = before.replace(/new URL\\(\\s*"\\.\\.\\/\\.\\.\\/\\.\\.\\/data\\/"\\s*,\\s*import\\.meta\\.url\\s*\\)/, ${JSON.stringify(JSON.stringify(dataUrl))});
  if (source === before) throw new Error(url + " の DATA を差し替えられなかった");
  return { ...r, source };
}
`);
  const hook = join(work, "hook.mjs");
  await writeFile(hook, `import { register } from "node:module";\nregister("./loader.mjs", import.meta.url);\n`);
  return pathToFileURL(hook).href;
}

export interface EtlResult { members: Record<string, MemberDetail & { speeches: MemberSpeeches["speeches"] }>; index: MemberSummary[]; byAssembly: MemberAssemblyCount[]; rollCalls: RollCallSummary[]; misfiled: { id: string; heldInSession?: number }[]; data: string; log: string }

interface Published { data: string; log: string }
const published = new Map<string, Promise<Published>>();

/** `runs` を順に走らせたあとの `data/`。同じ並びは 1 度しか走らせないので、返した `data/` には書き込まない。 */
function publishedAfter(runs: readonly EtlRun[]): Promise<Published> {
  const key = JSON.stringify(runs);
  const done = published.get(key) ?? (runs.length === 0 ? emptyData() : runOnce(runs.slice(0, -1), runs[runs.length - 1]));
  published.set(key, done);
  return done;
}

async function emptyData(): Promise<Published> {
  const data = await mkdtemp(join(tmpdir(), "giinrecord-etl-empty-"));
  for (const rel of ["rollcalls/index.json", "members/index.json", "assemblies/index.json", "unmatched.json"]) {
    await mkdir(join(data, rel, ".."), { recursive: true });
    await writeFile(join(data, rel), stableJson([]));
  }
  await mkdir(join(data, "cabinets"));
  await copyFile(join(repo, "data/cabinets/history.json"), join(data, "cabinets/history.json"));
  return { data, log: "" };
}

async function runOnce(before: readonly EtlRun[], last: EtlRun): Promise<Published> {
  const previous = await publishedAfter(before);
  const work = await mkdtemp(join(tmpdir(), "giinrecord-etl-run-"));
  const data = join(work, "data");
  await cp(previous.data, data, { recursive: true });
  const hook = await writeHook(work);
  const fixture = join(work, "run.json");
  await writeFile(fixture, JSON.stringify(last));
  const { stdout, stderr } = await run(process.execPath, ["--import", "tsx", "--import", hook, join(repo, "packages/etl/src/cli.ts"), ...last.sessions.map(String)],
    { cwd: join(repo, "packages/etl"), env: { ...process.env, ETL_RUN_FIXTURE: fixture }, timeout: 180_000, maxBuffer: 32 * 1024 * 1024 });
  return { data, log: stdout + stderr };
}

/** `runs` のあとの公開データに、日次の最後の照合（`session-check-cli.ts`）を流した結果。`day` はそのときの相手のサイト。 */
export async function checkAfter(runs: readonly EtlRun[], day: EtlRun): Promise<{ code: number; log: string }> {
  const { data } = await publishedAfter(runs);
  const work = await mkdtemp(join(tmpdir(), "giinrecord-etl-check-"));
  await cp(data, join(work, "data"), { recursive: true });
  const hook = await writeHook(work);
  const fixture = join(work, "run.json");
  await writeFile(fixture, JSON.stringify(day));
  return new Promise((done) => {
    execFile(process.execPath, ["--import", "tsx", "--import", hook, join(repo, "packages/etl/src/session-check-cli.ts")],
      { cwd: join(repo, "packages/etl"), env: { ...process.env, ETL_RUN_FIXTURE: fixture }, timeout: 180_000 },
      (err, stdout, stderr) => done({ code: err ? 1 : 0, log: stdout + stderr }));
  });
}

/** 空の `data/` から順に走らせる。どれかの実行が止まれば、その出力を持つ例外になる。返す `data` は呼び出しごとの写し。 */
export async function runEtl(runs: readonly EtlRun[]): Promise<EtlResult> {
  const { data: shared, log } = await publishedAfter(runs);
  const data = await mkdtemp(join(tmpdir(), "giinrecord-etl-data-"));
  await cp(shared, data, { recursive: true });
  const read = async <T>(rel: string): Promise<T> => JSON.parse(await readFile(join(data, "members", rel), "utf8")) as T;
  const index = await read<MemberSummary[]>("index.json");
  const members: EtlResult["members"] = {};
  for (const m of index) {
    const speeches = m.counts.speeches ? (await read<MemberSpeeches>(`${m.id}/speeches.json`)).speeches : [];
    members[m.name] = { ...(await read<MemberDetail>(`${m.id}.json`)), speeches };
  }
  return { members, index, byAssembly: await read("by-assembly.json"), rollCalls: await read("../rollcalls/index.json"), misfiled: await read("../misfiled-rollcalls.json"), data, log };
}
