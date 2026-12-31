import { doSleep, lastFetchHitNetwork } from "../fetch.ts";
import { fetchKokkaiJson } from "./kokkai-fetch.ts";
import { REQUEST_INTERVAL_MS } from "./kokkai-speeches.ts";

/**
 * 委員会会議録の冒頭「出席者」欄の「発議者」（#109、調査は docs/research/sangiin-cosponsors.md §5）。
 *
 * 分かるのは「その日の委員会に発議者として出席した」ことだけで、参法の発議者全員ではない
 * （217 参法 7 は「外2名」＝3 人に対し出席は 2 人）。だから Bill.submitters / bill 行には入れず、
 * 別の timeline 行（kind: "attendance"）にする。
 * 案件に参法が複数ある日は、どの参法の発議者として出たかが出席者欄から分からないので、その日の参法を全部 bills に残す（推定しない）。
 * API の形は 2026-08-23 に確かめた。
 */
const API = "https://kokkai.ndl.go.jp/api/speech";
export const PAGE_SIZE = 100;

export function attendancePageUrl(session: number, startRecord = 1): string {
  const u = new URL(API);
  u.searchParams.set("nameOfHouse", "参議院");
  u.searchParams.set("speaker", "会議録情報");
  u.searchParams.set("any", "発議者");
  u.searchParams.set("sessionFrom", String(session));
  u.searchParams.set("sessionTo", String(session));
  u.searchParams.set("recordPacking", "json");
  u.searchParams.set("maximumRecords", String(PAGE_SIZE));
  u.searchParams.set("startRecord", String(startRecord));
  return u.toString();
}

export interface Attendee { role: "発議者"; nameText: string }

export interface CommitteeMeeting {
  /** 会議録情報の speechID（例 "122115007X01420260709_000"）。 */
  id: string;
  session: number;
  /** 会議名＋号（例「農林水産委員会 第14号」）。 */
  meeting: string;
  date: string;
  attendees: Attendee[];
  /** 「本日の会議に付した案件」の参法。title は案件の原文から（参第N号）を除いたもの。 */
  bills: { billId: string; title: string }[];
  sourceUrl: string;
}

export interface AttendancePage {
  numberOfRecords: number;
  nextRecordPosition: number | null;
  meetings: CommitteeMeeting[];
}

export class AttendanceParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttendanceParseError";
  }
}

interface SpeechRecord {
  speechID?: unknown;
  speechOrder?: unknown;
  nameOfMeeting?: unknown;
  issue?: unknown;
  date?: unknown;
  speech?: unknown;
  speechURL?: unknown;
}

/** 参法が案件に無い会議録（衆法・憲法審査会など）と、参議院側の発議者が 0 人の会議録は残さない。 */
export function parseAttendancePage(json: unknown, session: number): AttendancePage {
  if (!isObject(json)) throw new AttendanceParseError("API レスポンスがオブジェクトではありません");
  const numberOfRecords = typeof json.numberOfRecords === "number" ? json.numberOfRecords : fail("numberOfRecords がありません");
  const next = json.nextRecordPosition;
  const nextRecordPosition = typeof next === "number" ? next : next == null ? null : fail(`nextRecordPosition を解釈できません: ${String(next)}`);
  // 0 件のとき API は speechRecord キー自体を返さない（第218回で確認）。1 件以上で無ければ形が違うので例外
  const records = Array.isArray(json.speechRecord) ? (json.speechRecord as SpeechRecord[]) : numberOfRecords === 0 ? [] : fail("speechRecord がありません（API レスポンスの形が想定と違います）");
  const meetings: CommitteeMeeting[] = [];
  for (const rec of records) {
    if (rec.speechOrder !== 0) continue; // 0 が会議録の冒頭情報（出席者欄と案件）。他は発言本文
    const id = str(rec.speechID) ?? fail("speechID がありません");
    const need = (v: unknown, what: string) => str(v) ?? fail(`${id}: ${what} がありません`);
    const { attendees, bills } = parseMeetingHeader(need(rec.speech, "speech"), session);
    if (bills.length === 0 || attendees.length === 0) continue;
    meetings.push({
      id, session,
      meeting: [need(rec.nameOfMeeting, "nameOfMeeting"), str(rec.issue)].filter(Boolean).join(" "),
      date: need(rec.date, "date"),
      attendees, bills,
      sourceUrl: need(rec.speechURL, "speechURL"),
    });
  }
  return { numberOfRecords, nextRecordPosition, meetings };
}

/** 出席者欄の見出し行（全角空白 3 つ＋見出し。例「衆議院議員」「国務大臣」「委員以外の議員」）。委員長・理事・委員は 4 つなので見出しではない。 */
const SECTION = /^　{3}([^　\s].*?)\s*$/;
/** 例「　　　　　　　発議者　　　　　　舟山　康江君」 */
const PROPOSER = /^　+発議者　+(.+?)君\s*$/;
/**
 * 例「○主要農作物の…法律案（参第一一号）」。末尾の（衆議院送付）などは参法には付かないが、念のため後続を許す。
 * 十・百も拾うのは、kanjiNumber に読めないと言わせるため（黙って落とさない）。
 */
const SANPOU = /^○(.+?)（参第([〇一二三四五六七八九十百]+)号）/;

/**
 * 採る発議者は、見出しより前か「委員以外の議員」の下、連合審査会の委員会名の下にいる者だけ。「衆議院議員」の下は衆法の発議者。
 * 他の見出し（国務大臣・政府参考人 …）の下に発議者は載らないが、載っても採らない（出席者欄の構造を信用しない）。
 */
export function parseMeetingHeader(speech: string, session: number): { attendees: Attendee[]; bills: CommitteeMeeting["bills"] } {
  const attendees: Attendee[] = [];
  const agenda: string[] = [];
  let where: "before" | "attendees" | "agenda" = "before";
  let section: string | undefined;
  for (const line of speech.split(/\r?\n/)) {
    if (where === "before") {
      if (line.includes("出席者は左のとおり")) where = "attendees";
      continue;
    }
    if (line.includes("本日の会議に付した案件")) { where = "agenda"; continue; }
    if (where === "attendees") {
      const head = SECTION.exec(line);
      if (head) { section = head[1]; continue; }
      const m = PROPOSER.exec(line);
      if (!m) continue;
      if (isSangiinSection(section)) attendees.push({ role: "発議者", nameText: m[1].replace(/[\s　]+/g, "") });
      continue;
    }
    // 第216回の会議録は案件の途中で改行していて、続きの行は全角空白 1 つで始まる。
    if (/^　[^　]/.test(line) && agenda.length > 0) agenda[agenda.length - 1] += line.slice(1);
    else agenda.push(line);
  }
  const bills = agenda.flatMap((item) => {
    const b = SANPOU.exec(item);
    return b ? [{ billId: `${session}-参法-${kanjiNumber(b[2])}`, title: b[1].trim() }] : [];
  });
  return { attendees, bills };
}

const isSangiinSection = (section: string | undefined): boolean => section === undefined || section === "委員以外の議員" || section.endsWith("会");

const DIGITS = "〇一二三四五六七八九";

/** 参第一一号 → 11。位取りなしの漢数字を桁ごとに読む。十・百は解釈せず例外（推測しない）。 */
export function kanjiNumber(s: string): number {
  let n = 0;
  for (const c of s) {
    const d = DIGITS.indexOf(c);
    if (d < 0) throw new AttendanceParseError(`議案番号の漢数字を解釈できません: ${s}（${c}）`);
    n = n * 10 + d;
  }
  return n;
}

/** 会議録は後から追加公開されるので noCache で取る。 */
export async function fetchCommitteeAttendance(session: number): Promise<CommitteeMeeting[]> {
  const out: CommitteeMeeting[] = [];
  let start: number | null = 1;
  while (start !== null) {
    const page = parseAttendancePage(await fetchKokkaiJson(attendancePageUrl(session, start), session), session);
    out.push(...page.meetings);
    start = page.nextRecordPosition;
    // 間隔を空けるのはリクエストの間。キャッシュ命中（#294）は出していないので待たない
    if (start !== null && lastFetchHitNetwork()) await doSleep(REQUEST_INTERVAL_MS);
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const fail = (msg: string): never => { throw new AttendanceParseError(msg); };
