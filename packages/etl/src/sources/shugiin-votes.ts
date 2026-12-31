import type { RollCall, VoteValue } from "@seiji-kiroku/shared";
import { lastFetchHitNetwork, doSleep } from "../fetch.ts";
import { fetchKokkaiJson } from "./kokkai-fetch.ts";
import { REQUEST_INTERVAL_MS } from "./kokkai-speeches.ts";

/**
 * 衆議院本会議の記名投票。会議録に、議長の報告（投票総数・可・否）と、可・否の議員全員の氏名が載る。
 * 起立採決と異議なし採決には氏名が無い。第200〜222回の 24 件すべてがこの形（2026-12-31 確認）。
 */
const API = "https://kokkai.ndl.go.jp/api/";
/** 記名投票の宣言。氏名の一覧だけで探すと、一覧の見出しの書き方が変わったときに黙って見落とす。 */
const PHRASE = "記名投票をもって";
const ANNOUNCED = /[採表]決は、?記名投票をもって行います/;
const SIDE = /([可否])とする議員の氏名$/;
const RESULT = /右の結果、(.+)は(?:委員長報告のとおり)?(\p{Script=Han}{2,6})(?:され|いたし)ました/u;

export interface ShugiinRollCall {
  rollCall: RollCall;
  /** 議長の宣言の語（可決・否決・議決）。 */
  decision: string;
  /** 採決にかかった議案の件名。「外二案」は、議長が一括して議題とした件名に開く。 */
  subjects: string[];
}

export class ShugiinVoteParseError extends Error {
  constructor(message: string, sourceUrl: string) {
    super(`${message} (${sourceUrl})`);
    this.name = "ShugiinVoteParseError";
  }
}

interface ApiSpeech { issueID?: string; speechOrder: number; speech: string; speechURL: string }
interface ApiMeeting { issueID: string; session: number; nameOfHouse: string; nameOfMeeting: string; date: string; speechRecord: ApiSpeech[] }

export function voteSearchUrl(session: number, sessionTo = session, phrase = PHRASE): string {
  return apiUrl("speech", { nameOfHouse: "衆議院", nameOfMeeting: "本会議", any: phrase, sessionFrom: session, sessionTo, maximumRecords: 100 });
}

const meetingUrl = (issueId: string): string => apiUrl("meeting", { issueID: issueId });

/** 会議録は数日から数週間遅れて載るので、毎回探し直す。読めない会議録は載せずに `onUnread` へ渡し、残りを返す。 */
export async function fetchShugiinRollCalls(session: number, onUnread: (e: ShugiinVoteParseError) => void): Promise<ShugiinRollCall[]> {
  const found = await readMeetings(session, voteSearchUrl(session), parseMeeting, onUnread);
  const ids = idsByDay(found.map((r) => r.rollCall), "h");
  return found.map((r, i) => ({ ...r, rollCall: { ...r.rollCall, id: ids[i] } }));
}

/** 検索に当たった会議録を 1 つずつ読む。 */
export async function readMeetings<T>(session: number, searchUrl: string, parse: (json: unknown, sourceUrl: string) => T[], onUnread: (e: ShugiinVoteParseError) => void): Promise<T[]> {
  const out: T[] = [];
  for (const issue of parseVoteSearch(await fetchJson(searchUrl, session), searchUrl)) {
    const json = await fetchJson(meetingUrl(issue), session);
    try {
      out.push(...parse(json, meetingUrl(issue)));
    } catch (e) {
      if (!(e instanceof ShugiinVoteParseError)) throw e;
      onUnread(e);
    }
  }
  return out;
}

async function fetchJson(url: string, session: number): Promise<unknown> {
  const json = await fetchKokkaiJson(url, session);
  if (lastFetchHitNetwork()) await doSleep(REQUEST_INTERVAL_MS);
  return json;
}

/** 記名投票の宣言がある会議録の id。 */
export function parseVoteSearch(json: unknown, sourceUrl: string): string[] {
  const { numberOfRecords, speechRecord = [] } = json as { numberOfRecords?: number; speechRecord?: ApiSpeech[] };
  if (numberOfRecords !== speechRecord.length) throw new ShugiinVoteParseError(`検索の件数 ${numberOfRecords} と読めた件数 ${speechRecord.length} が違います`, sourceUrl);
  return [...new Set(speechRecord.map((r) => r.issueID ?? ""))].sort();
}

/** 1 つの会議録の記名投票すべて。 */
export function parseMeeting(json: unknown, sourceUrl: string): ShugiinRollCall[] {
  return splitVotes(json, sourceUrl, ANNOUNCED, SIDE).map(({ meeting, before, during }) => parseVote(meeting, before, during));
}

/** 会議録を、宣言から氏名の一覧までの投票 1 回分ずつに分ける。宣言の数と氏名の一覧の数が違えば、読み落としなので例外。 */
export function splitVotes(json: unknown, sourceUrl: string, announced: RegExp, listHead: RegExp): { meeting: ApiMeeting; before: ApiSpeech[]; during: ApiSpeech[] }[] {
  const meeting = (json as { meetingRecord?: ApiMeeting[] }).meetingRecord?.[0];
  if (meeting?.nameOfHouse !== "衆議院" || meeting.nameOfMeeting !== "本会議") throw new ShugiinVoteParseError("衆議院本会議の会議録ではありません", sourceUrl);
  const speeches = meeting.speechRecord;
  const starts = indexesOf(speeches, (s) => announced.test(s.speech));
  const lists = indexesOf(speeches, (s) => linesOf(s.speech).some((l) => listHead.test(l)));
  if (starts.length !== lists.length || starts.some((start, i) => start >= lists[i] || (i > 0 && start < lists[i - 1]))) {
    throw new ShugiinVoteParseError(`記名投票の宣言 ${starts.length} 件と、氏名の一覧 ${lists.length} 件が対応しません`, sourceUrl);
  }
  return starts.map((start, i) => ({ meeting, before: speeches.slice(0, start), during: speeches.slice(start, lists[i] + 1) }));
}

function parseVote({ session, date }: ApiMeeting, before: readonly ApiSpeech[], during: readonly ApiSpeech[]): ShugiinRollCall {
  const { speech, speechURL: sourceUrl } = during[during.length - 1];
  const fail = (message: string): never => { throw new ShugiinVoteParseError(message, sourceUrl); };
  const [, title, decision] = RESULT.exec(speech) ?? fail("議長の宣言（右の結果、…）が読めません");
  // 委員長の報告が否決なら「報告のとおり決するに賛成」は議案への反対になる
  if (/委員長報告のとおり決する/.test(speech) && !/委員長の報告は(?:いずれも)?(?:可決|修正|承認)/.test(during[0].speech)) fail("委員長の報告が可決・修正・承認と読めません");

  const totals = parseTally(during.map((s) => s.speech).join("\n"), fail);
  const names = parseNames(speech);
  if (names.可.length !== totals.yes || names.否.length !== totals.no) {
    fail(`議長の報告（可 ${totals.yes}・否 ${totals.no}）と氏名の数（可 ${names.可.length}・否 ${names.否.length}）が違います`);
  }
  const votes = (list: string[], value: VoteValue) => list.map((nameText) => ({ memberId: "", nameText, group: "", value }));
  return {
    rollCall: { id: "", house: "shugiin", session, date, title, totals, groups: [], votes: [...votes(names.可, "賛成"), ...votes(names.否, "反対")], sourceUrl },
    decision,
    subjects: subjectsOf(title, before),
  };
}

/** 「投票総数　四百六十 / 可とする者（白票）　百九 / 否とする者（青票）　三百五十一 / ほかに無効　一」。 */
function parseTally(text: string, fail: (message: string) => never): RollCall["totals"] {
  const count = (label: string): number | undefined => {
    const found = new RegExp(`^　*${label}　+([一二三四五六七八九十百千]+)$`, "m").exec(text.replace(/\r/g, ""));
    return found ? kanjiCount(found[1]) : undefined;
  };
  const [total, yes, no] = [count("投票総数"), count("可とする者（白票）") ?? 0, count("否とする者（青票）") ?? 0];
  if (total === undefined) return fail("議長の報告に投票総数がありません");
  const invalid = count("(?:ほかに)?無効") ?? 0;
  if (yes + no + invalid !== total) fail(`投票総数 ${total} が、可 ${yes}・否 ${no}・無効 ${invalid} の合計と違います`);
  return { total, yes, no };
}

/** 「赤羽　　一嘉君　　　有田　　芳生君」。氏名に「君」を含む人（畑野君枝）がいるので、後ろが空白か行末の「君」で切る。 */
export const namesOf = (line: string): string[] => line.split(/(?<=君)　+/).map((n) => n.replace(/君$/, "").replace(/　+/g, " "));

function parseNames(speech: string): Record<"可" | "否", string[]> {
  const names: Record<"可" | "否", string[]> = { 可: [], 否: [] };
  let side: "可" | "否" | undefined;
  for (const line of linesOf(speech)) {
    const head = SIDE.exec(line);
    if (head) { side = head[1] as "可" | "否"; continue; }
    if (!side) continue;
    if (!/君$/.test(line)) break;
    names[side].push(...namesOf(line));
  }
  return names;
}

/** 「令和八年度一般会計予算外二案」は、直前の「A、B、C、右三案を一括して議題といたします」で開く。件数が合わなければ開かない。 */
function subjectsOf(title: string, before: readonly ApiSpeech[]): string[] {
  const bundle = /^(.+)外([一二三四五六七八九十]+)[案件]$/.exec(title);
  if (!bundle) return [title];
  const [, head, others] = bundle;
  for (const { speech } of [...before].reverse()) {
    const agenda = /^○\S+　(.+)、右\S+?を一括して議題と/m.exec(speech);
    if (!agenda) continue;
    const titles = agenda[1].split("、").map((t) => t.replace(/^日程第\S+?　/, ""));
    return titles[0] === head && titles.length === 1 + kanjiCount(others) ? titles : [];
  }
  return [];
}

/** 同じ日の投票を会議録の順に数えた id。参院の `v001` と重ならない字を付ける。 */
export function idsByDay(rows: readonly { session: number; date: string }[], letter: string): string[] {
  const seen = new Map<string, number>();
  return rows.map(({ session, date }) => {
    const n = (seen.get(date) ?? 0) + 1;
    seen.set(date, n);
    return `${session}-${date.slice(5).replace("-", "")}-${letter}${String(n).padStart(3, "0")}`;
  });
}

/** 三百五十一 → 351。 */
export function kanjiCount(s: string): number {
  let total = 0;
  let digit = 0;
  for (const c of s) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[c];
    if (unit) { total += (digit || 1) * unit; digit = 0; } else digit = "〇一二三四五六七八九".indexOf(c);
  }
  return total + digit;
}

export const linesOf = (speech: string): string[] => speech.split(/\r?\n/).map((l) => l.replace(/^　+|　+$/g, ""));

const indexesOf = (speeches: readonly ApiSpeech[], test: (s: ApiSpeech) => boolean): number[] => speeches.flatMap((s, i) => (test(s) ? [i] : []));

function apiUrl(path: "speech" | "meeting", params: Record<string, string | number>): string {
  const u = new URL(path, API);
  for (const [k, v] of Object.entries({ ...params, recordPacking: "json" })) u.searchParams.set(k, String(v));
  return u.toString();
}
