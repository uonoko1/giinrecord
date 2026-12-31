import type { House, Speech } from "@seiji-kiroku/shared";
import { NDL_API_INTERVAL_MS, doSleep, lastFetchHitNetwork } from "../fetch.ts";
import { fetchKokkaiJson } from "./kokkai-fetch.ts";

/**
 * 国会会議録検索システム 検索用API（https://kokkai.ndl.go.jp/api.html）。
 * 会議録の公開には約1ヶ月のラグがある（meta.sources[].fetchedAt で明示する）。
 * Verified 2026-08-22（本会議）/ 2026-08-25（委員会・分科会）。
 */
const API = "https://kokkai.ndl.go.jp/api/speech";
export const PAGE_SIZE = 100;
/** 根拠は `NDL_API_INTERVAL_MS`（利用条件が「取得し終えてから数秒程度空けて」と明示。#231）。 */
export const REQUEST_INTERVAL_MS = NDL_API_INTERVAL_MS;
/** 冒頭抜粋の長さ（コードポイント）。要約はしない。 */
export const EXCERPT_CHARS = 200;

const HOUSE_NAME: Record<House, string> = { sangiin: "参議院", shugiin: "衆議院" };

/**
 * `"plenary"` は `nameOfMeeting=本会議`、`"all"` は `nameOfMeeting` を付けない（委員会・分科会・審査会・
 * 連合審査会・公聴会・調査会も返る）。
 *
 * `"all"` が本会議と同じ形で返ることは実測済み: 第221回の衆参全量 70,544 件でキーセットは 21 キー固定の
 * 1 種類（欠損は null。#263）。第221回は特別会で分科会が無いので、第201・204回の分科会でも同一キーセット・
 * 先頭に `speechOrder: 0` の会議録情報・本文は `○話者　` 始まりを確認した（#242。
 * `test/fixtures/kokkai-speech-shugiin-204-bunkakai-p1.json`）。
 * 両院協議会は衆参の第204・208・213回で `numberOfRecords: 0` だった（2026-08-25）。全回次は見ていないので
 * 「この API に載っていない」とは断定しない。
 */
export type SpeechScope = "plenary" | "all";

export function speechPageUrl(session: number, startRecord = 1, house: House = "sangiin", scope: SpeechScope = "plenary", sessionTo = session): string {
  const u = new URL(API);
  u.searchParams.set("nameOfHouse", HOUSE_NAME[house]);
  if (scope === "plenary") u.searchParams.set("nameOfMeeting", "本会議");
  u.searchParams.set("sessionFrom", String(session));
  u.searchParams.set("sessionTo", String(sessionTo));
  u.searchParams.set("recordPacking", "json");
  u.searchParams.set("maximumRecords", String(PAGE_SIZE));
  u.searchParams.set("startRecord", String(startRecord));
  return u.toString();
}

export interface SpeechPage {
  numberOfRecords: number;
  nextRecordPosition: number | null;
  speeches: Speech[];
}

export class SpeechParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeechParseError";
  }
}

/** API の JSON レコードのうち使う項目。null は「値なし」。 */
interface SpeechRecord {
  speechID?: unknown;
  session?: unknown;
  speechOrder?: unknown;
  speaker?: unknown;
  speakerGroup?: unknown;
  speakerPosition?: unknown;
  nameOfMeeting?: unknown;
  issue?: unknown;
  date?: unknown;
  speech?: unknown;
  speechURL?: unknown;
}

/**
 * speechOrder 0（speaker「会議録情報」＝議事日程・付した案件）は発言ではないので除く。
 * speakerGroup（会派）は名寄せに使う。
 * 形が違う・必須項目が無いレスポンスは黙って空にせず例外にする。
 */
export function parseSpeechPage(json: unknown, house: House = "sangiin"): SpeechPage {
  if (!isObject(json)) throw new SpeechParseError("speechRecord がありません（API レスポンスがオブジェクトではありません）");
  const numberOfRecords = num(json.numberOfRecords) ?? fail("numberOfRecords がありません");
  // 会議録がまだ 1 つも無い回次では、API は speechRecord キー自体を返さない（始まる前の第223回で 2027-01-01 確認）
  const records = Array.isArray(json.speechRecord) ? (json.speechRecord as SpeechRecord[]) : numberOfRecords === 0 ? [] : fail("speechRecord がありません（API レスポンスの形が想定と違います）");
  const next = json.nextRecordPosition;
  const nextRecordPosition = num(next) ?? (next == null ? null : fail(`nextRecordPosition を解釈できません: ${String(next)}`));
  const speeches: Speech[] = [];
  for (const rec of records) if (rec.speechOrder !== 0) speeches.push(toSpeech(rec, house));
  return { numberOfRecords, nextRecordPosition, speeches };
}

function toSpeech(rec: SpeechRecord, house: House): Speech {
  const id = str(rec.speechID) ?? fail("speechID がありません");
  const need = (v: unknown, what: string) => str(v) ?? fail(`${id}: ${what} がありません`);
  const { excerpt, chars } = toExcerpt(need(rec.speech, "speech"));
  const group = str(rec.speakerGroup);
  const position = str(rec.speakerPosition);
  return {
    id,
    session: num(rec.session) ?? fail(`${id}: session がありません`),
    speakerText: need(rec.speaker, "speaker"),
    ...(group ? { group } : {}),
    ...(position ? { position } : {}),
    house,
    meeting: [need(rec.nameOfMeeting, "nameOfMeeting"), str(rec.issue)].filter(Boolean).join(" "),
    date: need(rec.date, "date"),
    excerpt, chars,
    sourceUrl: need(rec.speechURL, "speechURL"),
  };
}

/**
 * 本文は「○藤川政人君　本文…」「○議長（関口昌一君）　本文…」で始まる。speakerText と重複する話者表示だけを除き、
 * 空白・改行の連続を半角空白 1 つにまとめる。chars はその本文全体のコードポイント数。言い換えはしない。
 */
export function toExcerpt(speech: string): { excerpt: string; chars: number } {
  const body = speech.replace(/^○[^\s　]+[\s　]+/, "").replace(/[\s　]+/g, " ").trim();
  const cps = [...body];
  return { excerpt: cps.slice(0, EXCERPT_CHARS).join(""), chars: cps.length };
}

/**
 * 回次の発言を全ページ取得する。
 *
 * キャッシュは既定で使わない（会議録は追加公開される）。作り直し（#294）で `ETL_CACHE_CLOSED_SESSIONS=1` を
 * 立てたときだけ、最新回次より古い回次をキャッシュから読む。追加公開を実測で確かめたのは最新回次だけで、
 * 第200〜220回はサンプルした 11 回次すべてが 24 時間で不変だった（2026-08-26。docs/ops/etl.md）。
 * 待つのはリクエストを出したときだけ（命中時は待たない）。
 *
 * scope が "all" だと 1 回次で数百ページになる（第221回は衆院 334・参院 372 ページ。#263）。通常の回次追加は
 * #219 と同じ分割 dispatch にする。`data/` を消してからの作り直しは `planSessions` の carried が前回出力から
 * 作られるので分割できず、全 22 回次を 1 回で渡して上のキャッシュで前進させる（docs/ops/etl.md）。
 */
export async function fetchSpeeches(session: number, house: House = "sangiin", scope: SpeechScope = "plenary"): Promise<Speech[]> {
  const out: Speech[] = [];
  let start: number | null = 1;
  while (start !== null) {
    const page = parseSpeechPage(await fetchKokkaiJson(speechPageUrl(session, start, house, scope), session), house);
    out.push(...page.speeches);
    start = page.nextRecordPosition;
    if (start !== null && lastFetchHitNetwork()) await doSleep(REQUEST_INTERVAL_MS);
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
const fail = (msg: string): never => { throw new SpeechParseError(msg); };
