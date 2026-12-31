import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatasetMeta, DatasetSource, House, MisfiledRollCall, Nomination, Speech } from "@seiji-kiroku/shared";
import { readNominations } from "./nominations.ts";
import { carriedMisfiled } from "./session-dates.ts";
import { readCarried, type Carried } from "./sessions.ts";
import { fetchCommitteeAttendance, type CommitteeMeeting } from "./sources/kokkai-attendance.ts";
import { fetchCommitteeRosters, type CommitteeRoster } from "./sources/kokkai-committee.ts";
import { KokkaiOutageError } from "./sources/kokkai-fetch.ts";
import { fetchSpeeches, type SpeechScope } from "./sources/kokkai-speeches.ts";
import { fetchShugiinNominations } from "./sources/shugiin-nominations.ts";
import { fetchShugiinRollCalls, type ShugiinRollCall } from "./sources/shugiin-votes.ts";
import { readUnmatched, type UnmatchedRow } from "./unmatched.ts";

/** 会議録 API から取る回次。院と種別で違う理由は cli.ts。 */
export interface KokkaiPlan { sangiin: readonly number[]; shugiin: readonly number[]; shugiinVotes: readonly number[]; scope: SpeechScope }

/** 会議録 API から取った記録。 */
export interface KokkaiRecords {
  shugiinVotes: [session: number, ShugiinRollCall[]][];
  nominations: Nomination[];
  speeches: Record<House, [session: number, Speech[]][]>;
  attendance: [session: number, CommitteeMeeting[]][];
  rosters: [session: number, house: House, CommitteeRoster[]][];
}

/** 公開中の記録のうち、会議録から作った分。出典の取得日時も前回のまま。 */
export interface PreviousKokkai extends Pick<Carried, "rollCalls" | "matchedVotes" | "entries"> {
  nominations: Nomination[];
  unmatched: UnmatchedRow[];
  misfiled: MisfiledRollCall[];
  sources: DatasetSource[];
}

const noRecords = (): KokkaiRecords => ({ shugiinVotes: [], nominations: [], speeches: { sangiin: [], shugiin: [] }, attendance: [], rosters: [] });

async function fetchRecords({ sangiin, shugiin, shugiinVotes, scope }: KokkaiPlan): Promise<KokkaiRecords> {
  const out = noRecords();
  const skip = (e: Error) => console.warn(`skip: ${e.message}`);
  for (const s of shugiinVotes) {
    out.shugiinVotes.push([s, await fetchShugiinRollCalls(s, skip)]);
    out.nominations.push(...(await fetchShugiinNominations(s, skip)));
  }
  for (const [house, sessions] of [["sangiin", sangiin], ["shugiin", shugiin]] as const) {
    for (const s of sessions) out.speeches[house].push([s, await fetchSpeeches(s, house, scope)]);
  }
  for (const s of sangiin) out.attendance.push([s, await fetchCommitteeAttendance(s)]);
  for (const [house, sessions] of [["sangiin", sangiin], ["shugiin", shugiin]] as const) {
    for (const s of sessions) {
      out.rosters.push([s, house, await fetchCommitteeRosters(s, house, (u) => console.warn(`unread committee roster: ${u.date} ${u.meeting} ${u.sourceUrl}`))]);
    }
  }
  return out;
}

/**
 * 会議録の記録をすべて取る。1 つでも停止で取れなければ、取れた分も捨て、`targets` の全部を前回の記録で返す。
 * 新旧を混ぜないので、二重行も欠けも起きず、会議録の記録の取得日時は 1 つで済む。
 */
export async function loadKokkai(dir: string, targets: readonly number[], plan: KokkaiPlan): Promise<{ records: KokkaiRecords; previous?: PreviousKokkai }> {
  try {
    return { records: await fetchRecords(plan) };
  } catch (err) {
    if (!(err instanceof KokkaiOutageError)) throw err;
    const previous = await readPrevious(dir, targets, err);
    console.warn(`::warning::会議録からの記録（発言・委員会・衆議院の記名投票と首相の指名）は、${previous.sources[0].fetchedAt} に取得した前回の分を引き継ぐ。${err.message}`);
    return { records: noRecords(), previous };
  }
}

async function readPrevious(dir: string, targets: readonly number[], outage: KokkaiOutageError): Promise<PreviousKokkai> {
  const meta = await readMeta(dir);
  const missing = targets.filter((s) => !meta?.sessions.includes(s));
  const sources = meta?.sources.filter((s) => isKokkai(s.url)) ?? [];
  // 取れなかった記録を「無かった」と公開しない
  if (missing.length || sources.length === 0) {
    throw new Error(`第${(missing.length ? missing : targets).join("・")}回は、引き継げる前回の会議録の記録が無いので公開しない。${outage.message}`, { cause: outage });
  }
  const { rollCalls, matchedVotes, entries } = await readCarried(dir, targets);
  const votes = rollCalls.filter((rc) => isKokkai(rc.sourceUrl));
  return {
    rollCalls: votes,
    matchedVotes: new Map(votes.map((rc) => [rc.id, matchedVotes.get(rc.id) ?? 0])),
    entries: entries.filter((e) => isKokkai(e.entry.sourceUrl)),
    nominations: (await readNominations(dir)).filter((n) => targets.includes(n.session) && isKokkai(n.sourceUrl)),
    unmatched: (await readUnmatched(dir)).filter((u) => "speechId" in u || "meetingId" in u),
    misfiled: (await carriedMisfiled(dir, targets)).filter((r) => isKokkai(r.sourceUrl)),
    sources,
  };
}

/** 公開中の会議録の記録が、ほかの記録より古いなら、その取得日時。 */
export async function staleKokkaiSince(dir: string): Promise<string | undefined> {
  const meta = await readMeta(dir);
  return meta?.sources.find((s) => isKokkai(s.url) && s.fetchedAt !== meta.fetchedAt)?.fetchedAt;
}

const isKokkai = (url: string): boolean => url.startsWith("https://kokkai.ndl.go.jp/");

async function readMeta(dir: string): Promise<DatasetMeta | undefined> {
  try {
    return JSON.parse(await readFile(join(dir, "meta.json"), "utf8")) as DatasetMeta;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}
