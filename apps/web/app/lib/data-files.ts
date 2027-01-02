/**
 * Build-time readers for `data/` (docs/DATA_CONTRACT.md). Node only; never shipped to the browser.
 * An absent file (ENOENT) reads as empty so the site builds before the ETL has run. Any other
 * failure throws: a broken `data/` must fail the build, not silently drop pages.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Assembly, Bill, LawAbbreviations, LocalRollCall, LocalRollCallSummary, Nomination, ShugiinGroupStance } from "@seiji-kiroku/shared";
import type { SangiinVoteLinkStats, ShugiinBillNameStats, UnmatchedSpeechStats } from "./coverage";
// #451: `coverage.ts` touches `import.meta.glob`, so it may only be imported for types.
import { type LinkedRecordCounts, linkedRecordCounts } from "./linked-counts";
import { billOfRollCall, billTitle, decisionOf, districtInSession, districtOn } from "./rollcall";
import { LEAVES_RESULT_OUT } from "./bill-number";
import { MOVED_DIET_ROLL_CALLS, MOVED_ROLL_CALLS } from "./moved-roll-calls";
import { DIET_ASSEMBLIES, type AssemblySession, type DatasetMeta, type LocalAssemblyMeta, type LocalRollCallSubject, type MemberDetail, type MemberSpeeches, type MemberSummary, type RollCall, type RollCallSummary, type TimelineEntry } from "./data-contract";

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/** `data/` at the repo root; override with SEIJI_DATA_DIR. cwd is apps/web during build. */
export function defaultDataDir(): string {
  return process.env.SEIJI_DATA_DIR ?? path.resolve(process.cwd(), "../../data");
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === "ENOENT";
}

async function readJson<T>(file: string): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  return JSON.parse(text) as T;
}

function readMemberIndex(dataDir: string): Promise<MemberSummary[] | null> {
  return readJson<MemberSummary[]>(path.join(dataDir, "members", "index.json"));
}

/**
 * Every `{root}/{session}/*.json`, read in parallel (#538: serial awaits took seconds on a loaded
 * host; the callers only sum, so read order does not matter). Null when `root` does not exist.
 */
async function readSessionFiles<T>(root: string): Promise<(T | null)[] | null> {
  let dirs: string[];
  try {
    dirs = (await readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory() && SAFE_ID.test(e.name)).map((e) => e.name);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
  const perDir = await Promise.all(
    dirs.map(async (dir) => {
      const files = (await readdir(path.join(root, dir))).filter((f) => f.endsWith(".json"));
      return Promise.all(files.map((file) => readJson<T>(path.join(root, dir, file))));
    }),
  );
  return perDir.flat();
}

/** `/members` (exists even without data) and one page per member in index.json. */
export async function memberPaths(dataDir: string): Promise<string[]> {
  const index = await readMemberIndex(dataDir);
  return ["/members", ...(index ?? []).map((m) => `/members/${m.id}`)];
}

export async function readMemberDetail(dataDir: string, id: string): Promise<MemberDetail | null> {
  if (!SAFE_ID.test(id)) return null;
  return readJson<MemberDetail>(path.join(dataDir, "members", `${id}.json`));
}

/** 質問主意書を出した議員の記録。 */
export async function readQuestioners(dataDir: string): Promise<MemberDetail[]> {
  const asked = ((await readMemberIndex(dataDir)) ?? []).filter((m) => (m.counts.questions ?? 0) > 0);
  return (await Promise.all(asked.map((m) => readMemberDetail(dataDir, m.id)))).filter((m) => m !== null);
}

/**
 * Only the count from `members/{id}/speeches.json` (#242), so prerendered HTML never embeds the
 * speeches. A missing file is 0: the ETL writes no file for a member with no speeches.
 */
export async function readMemberSpeechCount(dataDir: string, id: string): Promise<number> {
  if (!SAFE_ID.test(id)) return 0;
  const file = await readJson<MemberSpeeches>(path.join(dataDir, "members", id, "speeches.json"));
  return file?.speeches?.length ?? 0;
}

/**
 * `/rollcalls`, one `/rollcalls/{session}` per session (ascending), then every
 * `/rollcalls/{session}/{id}` in index order. Empty without roll calls, so the list route is
 * prerendered only when its loader can load.
 */
export async function rollCallPaths(dataDir: string): Promise<string[]> {
  const index = await readRollCallIndex(dataDir);
  if (index.length === 0) return [];
  const sessions = [...new Set(index.map((r) => r.session))].sort((a, b) => a - b);
  return [
    "/rollcalls",
    ...sessions.map((s) => `/rollcalls/${s}`),
    ...index.map((r) => `/rollcalls/${r.session}/${r.id}`),
  ];
}

/** 内閣総理大臣の指名の投票。ファイルが無ければ空。 */
export async function readNominations(dataDir: string): Promise<Nomination[]> {
  return (await readJson<Nomination[]>(path.join(dataDir, "nominations.json"))) ?? [];
}

export async function readRollCallIndex(dataDir: string): Promise<RollCallSummary[]> {
  return (await readJson<RollCallSummary[]>(path.join(dataDir, "rollcalls", "index.json"))) ?? [];
}

/** `laws/abbreviations.json`（e-Gov法令検索の略称）。無ければ、略称では見つからないだけ。 */
export function readLawAbbreviations(dataDir: string): Promise<LawAbbreviations | null> {
  return readJson<LawAbbreviations>(path.join(dataDir, "laws", "abbreviations.json"));
}

export async function readRollCall(dataDir: string, session: string, id: string): Promise<RollCall | null> {
  if (!SAFE_ID.test(session) || !SAFE_ID.test(id)) return null;
  const listed = await readJson<RollCall>(path.join(dataDir, "rollcalls", session, `${id}.json`));
  const movedTo = MOVED_DIET_ROLL_CALLS[id];
  if (listed || !movedTo) return listed;
  return readJson<RollCall>(path.join(dataDir, "rollcalls", movedTo.split("-")[0], `${movedTo}.json`));
}

export type VoteWithDistrict = RollCall["votes"][number] & { district?: string };
/** 議員ごとの票に、投票の日の選挙区を添えたもの。 */
export type WithDistricts<T extends { votes: unknown[] }> = Omit<T, "votes"> & { votes: (T["votes"][number] & { district?: string })[] };
export type RollCallWithDistricts = WithDistricts<RollCall>;

const memberTerms = new Map<string, Promise<MemberDetail["terms"]>>();

/** 同じ議員が数百の採決に出て、議員のファイルは大きいので、読むのは 1 人 1 回にする。 */
function readTerms(dataDir: string, id: string): Promise<MemberDetail["terms"]> {
  const key = path.join(dataDir, id);
  const terms = memberTerms.get(key) ?? readMemberDetail(dataDir, id).then((m) => m?.terms ?? []);
  memberTerms.set(key, terms);
  return terms;
}

/** 名簿と照合できていない票と、採決の日の選挙区が決まらない票には、`district` を付けない。 */
export async function withDistricts<T extends RollCall | Nomination>(dataDir: string, rollCall: T): Promise<WithDistricts<T>> {
  const districtOf = (terms: MemberDetail["terms"]) => (rollCall.house === "shugiin" ? districtInSession(rollCall.session, terms) : districtOn(rollCall.date, terms));
  const votes = rollCall.votes.map(async (v) => {
    const district = v.memberId ? districtOf(await readTerms(dataDir, v.memberId)) : undefined;
    return district ? { ...v, district } : v;
  });
  return { ...rollCall, votes: await Promise.all(votes) };
}

export type RollCallBill = Pick<Bill, "session" | "kind" | "kindText" | "number" | "submitterText" | "referral" | "result" | "status" | "sourceUrl">;

/** What the vote decided (公表の原文) and the bill it was taken on. Each is absent when `data/` does not settle it. */
export interface RollCallOutcome {
  decision?: string;
  bill?: RollCallBill;
  /** 衆議院の記名投票にかかった議案。まとめて採決することがある */
  votedBills?: VotedBill[];
  /** 衆議院の記名投票のとき、その日に議決された議案の会派の態度。まとめて採決した議案で食い違えば持たない */
  groupStance?: Pick<ShugiinGroupStance, "yes" | "no">;
}

export type VotedBill = RollCallBill & Pick<Bill, "title">;

export async function readRollCallOutcome(dataDir: string, rollCall: RollCall): Promise<RollCallOutcome> {
  const summary = (await readRollCallIndex(dataDir)).find((r) => r.id === rollCall.id);
  if (!summary) return {};
  if (rollCall.house === "shugiin") {
    const read = await Promise.all((rollCall.billIds ?? []).map((id) => readJson<Bill>(path.join(dataDir, "bills", String(rollCall.session), `${id}.json`))));
    const bills = read.filter((b) => b !== null);
    return { decision: decisionOf(summary.result), votedBills: bills.map((b) => ({ title: b.title, ...forPage(b) })), groupStance: sharedStance(bills, rollCall.date) };
  }
  const title = billTitle(summary.title);
  const index = (await readJson<Bill[]>(path.join(dataDir, "bills", "index.json"))) ?? [];
  const sameTitle = await Promise.all(index.filter((b) => b.title.trim() === title).map((b) => readJson<Bill>(path.join(dataDir, "bills", String(b.session), `${b.id}.json`))));
  const bill = billOfRollCall(summary, sameTitle.filter((b) => b !== null));
  return { decision: decisionOf(summary.result), ...(bill ? { bill: forPage(bill) } : {}) };
}

function sharedStance(bills: readonly Bill[], date: string): RollCallOutcome["groupStance"] {
  const [first, ...others] = bills.map(({ shugiinGroupStance: s }) => (s?.date === date ? { yes: s.yes, no: s.no } : undefined));
  return others.every((s) => JSON.stringify(s) === JSON.stringify(first)) ? first : undefined;
}

/** 審議状況だけでは可否の分からない議案の、衆議院の審議結果（billId → 原文）。 */
export async function readUnstatedResults(dataDir: string, timeline: readonly TimelineEntry[]): Promise<Map<string, string>> {
  const ids = new Set(timeline.flatMap((e) => ((e.kind === "bill" || e.kind === "stance") && e.status === LEAVES_RESULT_OUT ? [e.billId] : [])));
  const bills = await Promise.all([...ids].map((id) => readJson<Bill>(path.join(dataDir, "bills", id.split("-")[0]!, `${id}.json`))));
  return new Map(bills.flatMap((b) => (b?.result?.shugiin ? [[b.id, b.result.shugiin]] : [])));
}

/** `bills/index.json` の全議案の本体。新しい提出回次から。 */
export async function readBills(dataDir: string): Promise<Bill[]> {
  const index = (await readJson<Bill[]>(path.join(dataDir, "bills", "index.json"))) ?? [];
  const bills = await Promise.all(index.map((b) => readJson<Bill>(path.join(dataDir, "bills", String(b.session), `${b.id}.json`))));
  return bills.filter((b) => b !== null);
}

/** Everything returned here is embedded in the prerendered HTML, so the names and 会派態度 stay out (one 記名投票 carries a single `groupStance`). */
function forPage({ session, kind, kindText, number, submitterText, referral, result, status, sourceUrl }: Bill): RollCallBill {
  return { session, kind, kindText, number, submitterText, referral, result, status, sourceUrl };
}

/** `assemblies/index.json` (#156). Null for data older than #156. */
export async function readAssemblies(dataDir: string): Promise<Assembly[] | null> {
  return readJson<Assembly[]>(path.join(dataDir, "assemblies", "index.json"));
}

/** `assemblies/{id}/meta.json` (#158): a local assembly's own sources, shown on its members' pages (#346). */
export async function readLocalAssemblyMeta(dataDir: string, assemblyId: string): Promise<LocalAssemblyMeta | null> {
  if (!assemblyId) return null;
  return readJson<LocalAssemblyMeta>(path.join(dataDir, "assemblies", assemblyId, "meta.json"));
}

/**
 * Every local assembly's `meta.json` (#800), skipping assemblies without one. Null, not `[]`, when
 * `assemblies/index.json` is missing: nothing was read, which is not the same as zero (#757).
 * `/coverage` needs this at build time because `assemblies/{id}/meta.json` is never served under `/data/`.
 */
export async function readLocalAssemblyMetas(dataDir: string): Promise<LocalAssemblyMeta[] | null> {
  const assemblies = await readAssemblies(dataDir);
  if (!assemblies) return null;
  const out: LocalAssemblyMeta[] = [];
  for (const a of assemblies) {
    const meta = await readLocalAssemblyMeta(dataDir, a.id);
    if (meta) out.push(meta);
  }
  return out;
}

/** `/assemblies` and one page per assembly (#158); the two Diet houses when index.json is missing. */
export async function assemblyPaths(dataDir: string): Promise<string[]> {
  const assemblies = (await readAssemblies(dataDir)) ?? DIET_ASSEMBLIES;
  return ["/assemblies", ...assemblies.map((a) => `/assemblies/${a.id}`)];
}

/** `assemblies/{id}/sessions.json` (#158). */
export async function readAssemblySessions(dataDir: string, assemblyId: string): Promise<AssemblySession[] | null> {
  if (!SAFE_ID.test(assemblyId)) return null;
  return readJson<AssemblySession[]>(path.join(dataDir, "assemblies", assemblyId, "sessions.json"));
}

function readLocalRollCallIndexFile<T>(dataDir: string, assemblyId: string): Promise<T[] | null> {
  if (!SAFE_ID.test(assemblyId)) return Promise.resolve(null);
  return readJson<T[]>(path.join(dataDir, "assemblies", assemblyId, "rollcalls", "index.json"));
}

/** `assemblies/{id}/rollcalls/index.json`, only the fields member pages join onto their timeline (#204). */
export async function readLocalRollCallIndex(dataDir: string, assemblyId: string): Promise<LocalRollCallSubject[] | null> {
  return readLocalRollCallIndexFile<LocalRollCallSubject>(dataDir, assemblyId);
}

/** `assemblies/{id}/rollcalls/index.json` in full, for the local roll-call pages (#791). */
export async function readLocalRollCallSummaries(dataDir: string, assemblyId: string): Promise<LocalRollCallSummary[] | null> {
  return readLocalRollCallIndexFile<LocalRollCallSummary>(dataDir, assemblyId);
}

/**
 * One local roll call (#791). The session directory comes from `rollcalls/index.json`, never from
 * splitting the id: some session ids contain `-` (Saga `2026-06-teirei-list06680`). An id missing
 * from the index is null, unless it is the former id of a listed one (#1024).
 */
export async function readLocalRollCall(dataDir: string, assemblyId: string, id: string): Promise<LocalRollCall | null> {
  if (!SAFE_ID.test(assemblyId) || !isSafeFileName(id)) return null;
  const index = await readLocalRollCallSummaries(dataDir, assemblyId);
  const summary = index?.find((r) => r.id === id) ?? index?.find((r) => r.id === MOVED_ROLL_CALLS[id]);
  if (!summary || !isSafeFileName(summary.sessionId)) return null;
  return readJson<LocalRollCall>(path.join(dataDir, "assemblies", assemblyId, "rollcalls", summary.sessionId, `${summary.id}.json`));
}

/**
 * Local ids contain Japanese, so this is a denylist against directory escape (empty, separators,
 * `..`, NUL), not an allowlist. Only names listed in the ETL's index ever reach it.
 */
function isSafeFileName(id: string): boolean {
  return id !== "" && !/[/\\\0]/.test(id) && !id.includes("..");
}

/**
 * Per local assembly with a non-empty `rollcalls/index.json` (#791): the list page and every roll
 * call. An assembly without one gets no list page, because an empty list would read as "zero
 * roll calls" when the truth is "not fetched yet" (#757).
 */
export async function localRollCallPaths(dataDir: string): Promise<string[]> {
  const assemblies = await readAssemblies(dataDir);
  if (!assemblies) return [];
  const paths: string[] = [];
  for (const a of assemblies) {
    const index = await readLocalRollCallSummaries(dataDir, a.id);
    if (!index || index.length === 0) continue;
    paths.push(`/assemblies/${a.id}/rollcalls`);
    for (const r of index) paths.push(`/assemblies/${a.id}/rollcalls/${r.id}`);
  }
  return paths;
}

/** The former URLs of roll calls whose id changed (#1024). Prerendered, but not in the sitemap. */
export async function movedRollCallPaths(dataDir: string): Promise<string[]> {
  const current = new Set([...(await rollCallPaths(dataDir)), ...(await localRollCallPaths(dataDir))]);
  const dietPath = (id: string) => `/rollcalls/${id.split("-")[0]}/${id}`;
  const diet = Object.entries(MOVED_DIET_ROLL_CALLS).filter(([from, to]) => current.has(dietPath(to)) && !current.has(dietPath(from))).map(([from]) => dietPath(from));
  const local = Object.entries(MOVED_ROLL_CALLS).flatMap(([from, to]) => {
    const list = `/assemblies/${from.split("-", 2).join("-")}/rollcalls`;
    return current.has(`${list}/${to}`) ? [`${list}/${from}`] : [];
  });
  return [...diet, ...local];
}

/**
 * Per house, the records actually shown on member pages (#251), counted at build time so the
 * browser never downloads the full roster (#441). The arithmetic lives in `linked-counts.ts` (#451).
 */
export async function readLinkedRecordCounts(dataDir: string): Promise<{ sangiin: LinkedRecordCounts | null; shugiin: LinkedRecordCounts | null }> {
  const index = (await readMemberIndex(dataDir)) ?? [];
  return { sangiin: linkedRecordCounts(index, "sangiin"), shugiin: linkedRecordCounts(index, "shugiin") };
}

/** 回次 → 召集された年。収録している回次だけ。 */
export async function readSessionYears(dataDir: string, sessions: readonly number[] = []): Promise<Record<number, string>> {
  const rows = (await readJson<{ session: number; convened: string }[]>(path.join(dataDir, "diet-sessions.json"))) ?? [];
  return Object.fromEntries(rows.filter((r) => sessions.includes(r.session)).map((r) => [r.session, r.convened.slice(0, 4)]));
}

export async function readMeta(dataDir: string): Promise<DatasetMeta | null> {
  return readJson<DatasetMeta>(path.join(dataDir, "meta.json"));
}

/**
 * Speeches in `data/unmatched.json` (Issue 370), grouped by the row's own `session`, never one
 * derived from speechId. Null when there are no speech rows.
 */
export async function readUnmatchedSpeechStats(dataDir: string): Promise<UnmatchedSpeechStats | null> {
  const rows = await readJson<{ speechId?: string; nameText?: string; session?: number }[]>(path.join(dataDir, "unmatched.json"));
  if (!rows) return null;
  const speeches = rows.filter((r) => typeof r.speechId === "string");
  if (speeches.length === 0) return null;

  const bySession = new Map<number, number>();
  const speakers = new Set<string>();
  for (const r of speeches) {
    if (r.nameText) speakers.add(r.nameText);
    if (typeof r.session === "number") bySession.set(r.session, (bySession.get(r.session) ?? 0) + 1);
  }
  return {
    speeches: speeches.length,
    speakers: speakers.size,
    sessions: [...bySession.entries()].map(([session, n]) => ({ session, speeches: n })).sort((a, b) => b.speeches - a.speeches || b.session - a.session),
  };
}

/** Must match the ETL's `normalizeName` (packages/etl/src/match-votes.ts), or "in roster" drifts from the ETL's links. */
const NAME_VARIANTS: Readonly<Record<string, string>> = { 髙: "高", 﨑: "崎", 德: "徳", 濵: "浜", 邊: "辺", 邉: "辺" };

function normalizeName(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[\s　]+/g, "")
    .replace(/[髙﨑德濵邊邉]/g, (c) => NAME_VARIANTS[c] ?? c);
}

type BillNames = {
  house?: string;
  session?: number;
  submitterNames?: string[];
  supporterNames?: string[];
  submitters?: string[];
  supporters?: string[];
};

/**
 * Submitter and supporter names on Shugiin bills (#251), read from each `bills/{session}/{id}.json`
 * because `bills/index.json` has no names. `names` counts every name, `linked` the memberIds, and each
 * session counts its distinct names and how many are in the current roster. Null without `bills/`.
 */
export async function readShugiinBillNameStats(dataDir: string): Promise<ShugiinBillNameStats | null> {
  const bills = await readSessionFiles<BillNames>(path.join(dataDir, "bills"));
  if (!bills) return null;

  const rosterNames = ((await readMemberIndex(dataDir)) ?? []).filter((m) => m.house === "shugiin" && m.current !== false).map((m) => normalizeName(m.name));
  const roster = new Set(rosterNames);

  let names = 0;
  let linked = 0;
  const bySession = new Map<number, Set<string>>();
  for (const bill of bills) {
    if (!bill || bill.house !== "shugiin" || typeof bill.session !== "number") continue;
    const billNames = [...(bill.submitterNames ?? []), ...(bill.supporterNames ?? [])];
    names += billNames.length;
    linked += (bill.submitters?.length ?? 0) + (bill.supporters?.length ?? 0);
    const set = bySession.get(bill.session) ?? new Set<string>();
    for (const n of billNames) set.add(normalizeName(n));
    bySession.set(bill.session, set);
  }

  return {
    names,
    linked,
    sessions: [...bySession.entries()]
      .map(([session, set]) => ({ session, names: set.size, inRoster: [...set].filter((n) => roster.has(n)).length }))
      .sort((a, b) => a.session - b.session),
    rosterMembers: rosterNames.length,
    rosterDuplicateNames: rosterNames.length - roster.size,
  };
}

type RollCallVotes = { house?: "shugiin"; session?: number; votes?: { memberId?: string }[] };

/**
 * Sangiin votes linked to a member, per session (#274), read from each `rollcalls/{session}/{id}.json`.
 * An empty `memberId` is the ETL's own verdict that the vote is not on any member page. Null without `rollcalls/`.
 */
export async function readSangiinVoteLinkStats(dataDir: string): Promise<SangiinVoteLinkStats | null> {
  const rollCalls = await readSessionFiles<RollCallVotes>(path.join(dataDir, "rollcalls"));
  if (!rollCalls) return null;

  let votes = 0;
  let linked = 0;
  const bySession = new Map<number, { votes: number; linked: number }>();
  for (const rollCall of rollCalls) {
    if (!rollCall || rollCall.house === "shugiin" || typeof rollCall.session !== "number") continue;
    const rows = rollCall.votes ?? [];
    const hit = rows.filter((v) => !!v.memberId).length;
    votes += rows.length;
    linked += hit;
    const acc = bySession.get(rollCall.session) ?? { votes: 0, linked: 0 };
    bySession.set(rollCall.session, { votes: acc.votes + rows.length, linked: acc.linked + hit });
  }

  return {
    votes,
    linked,
    sessions: [...bySession.entries()].map(([session, c]) => ({ session, ...c })).sort((a, b) => a.session - b.session),
  };
}
