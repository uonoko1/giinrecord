import type { DietSession } from "@seiji-kiroku/shared";
import { fetchText } from "./fetch.ts";
import { DIET_SESSIONS_URL, fetchDietSessions } from "./sources/diet-sessions.ts";
import { billListUrl, parseBillList } from "./sources/sangiin-bills.ts";
import { memberListUrl, parseMemberList } from "./sources/sangiin-members.ts";
import { fetchKokkaiJson } from "./sources/kokkai-fetch.ts";
import { speechPageUrl } from "./sources/kokkai-speeches.ts";
import { parseSangiinQuestionList, sangiinQuestionListUrl } from "./sources/sangiin-questions.ts";
import { parseShugiinBillList, shugiinBillListUrl } from "./sources/shugiin-bills.ts";
import { parseShugiinQuestionList, shugiinQuestionListUrl } from "./sources/shugiin-questions.ts";

/** 日次が毎日取り直す回次の数。これより前の回次は前回出力から引き継ぐ（docs/ops/etl.md）。 */
const RECENT = 5;
/** 召集日からこの日数を過ぎても data/ に無い回次は、取り込めていないとみなす。召集の直後は一覧がまだ公開されていない。 */
export const OVERDUE_DAYS = 7;

/** 日次が取り直す回次（昇順）。回次の定義はここと国会会期一覧だけにある（#1643）。 */
export function recentSessions(latest: number): number[] {
  return Array.from({ length: RECENT }, (_, i) => latest - RECENT + 1 + i);
}

/** 今日までに召集された最新の回次。 */
export function latestConvened(sessions: readonly DietSession[], today: string): DietSession | undefined {
  return sessions.filter((s) => s.convened <= today).sort((a, b) => b.session - a.session)[0];
}

/** 召集から OVERDUE_DAYS を過ぎたのに data/ に無い回次（昇順）。`since` より前は、もともと対象にしていない回次。 */
export function overdueSessions(sessions: readonly DietSession[], onDisk: readonly number[], today: string): DietSession[] {
  const since = Math.min(...onDisk);
  const limit = addDays(today, -OVERDUE_DAYS);
  return sessions.filter((s) => s.session >= since && s.convened <= limit && !onDisk.includes(s.session)).sort((a, b) => a.session - b.session);
}

/** 日本時間の今日（ISO）。cron は 21:00 UTC なので UTC の日付では 1 日ずれる。 */
export const todayInJapan = (now = new Date()): string => new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 10);

/**
 * 回次を指定しない実行（日次）で取得する回次。国会会期一覧の最新の回次から決めるので、国会が始まっても人が数字を足さない。
 * 一覧が読めない日と、新しい回次の一覧がまだ公開されていない日は、`data/` に在る最新の回次のまま続ける。
 * そのまま取り込めずにいることは、実行の最後の session-check-cli.ts が赤くする。
 */
export async function defaultSessions(onDisk: readonly number[], today = todayInJapan()): Promise<number[]> {
  const known = Math.max(...onDisk);
  let latest: DietSession | undefined;
  try {
    latest = latestConvened(await fetchDietSessions(), today);
  } catch (err) {
    if (onDisk.length === 0) throw err;
    console.warn(`::warning::国会会期一覧が読めないので、data/ に在る最新の第${known}回までを取り込む（${messageOf(err)}）`);
    return recentSessions(known);
  }
  if (!latest) throw new Error(`召集済みの回次が 1 つも無い: ${DIET_SESSIONS_URL}`);
  if (latest.session <= known) return recentSessions(known);
  const missing = await unreadableLists(latest.session);
  if (missing.length && onDisk.length) {
    console.warn(`::warning::第${latest.session}回（${latest.convened} 召集）はまだ取り込めないので、第${known}回までを取り込む: ${missing.join(" / ")}`);
    return recentSessions(known);
  }
  return recentSessions(latest.session);
}

/**
 * その回次の取り込みに要るもののうち、まだ読めないもの。一覧はどれか 1 つでも 404 や 0 件だと、日次が途中で止まる。
 * 会議録 API が止まっている日も始めない。初めての回次には引き継げる前回の記録が無く、ほかの記録の更新まで止まるため（kokkai.ts）。
 */
async function unreadableLists(session: number): Promise<string[]> {
  const lists: [url: string, encoding: "utf-8" | "shift_jis", parse: (html: string, url: string) => unknown][] = [
    [memberListUrl(session), "utf-8", (html, url) => parseMemberList(html, url, session)],
    [billListUrl(session), "utf-8", parseBillList],
    [sangiinQuestionListUrl(session), "utf-8", parseSangiinQuestionList],
    [shugiinBillListUrl(session), "shift_jis", parseShugiinBillList],
    [shugiinQuestionListUrl(session), "shift_jis", parseShugiinQuestionList],
  ];
  const missing: string[] = [];
  for (const [url, encoding, parse] of lists) {
    try { parse(await fetchText(url, encoding, { noCache: true }), url); } catch (err) { missing.push(messageOf(err)); }
  }
  if (missing.length === 0) {
    try { await fetchKokkaiJson(speechPageUrl(session), session); } catch (err) { missing.push(messageOf(err)); }
  }
  return missing;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
