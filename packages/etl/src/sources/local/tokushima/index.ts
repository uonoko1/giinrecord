import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { TOKUSHIMA_HOST, TOKUSHIMA_ROSTER_INDEX_URL } from "./site.ts";
import { parseRoster, ROSTER_URLS, type Roster } from "./roster.ts";
import { parseSessionIndex, parseSessionPage, sessionIndexUrl, type SessionLink } from "./sessions.ts";
import { parseVotePdf } from "./votes-pdf.ts";
import { toLocalRollCalls } from "./rollcalls.ts";

export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface TokushimaRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; pdfUrls: string[] }[];
}

/** 取得日時（ISO, UTC）→ 日本時間の日付（ISO date）。 */
export const jstDate = (isoDateTime: string): string => new Date(new Date(isoDateTime).getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * 議員紹介 2 ページ → 定例会の概要 → 直近 N 会期の会期ページ → 採決日ごとの表決 PDF。
 * PoliteFetcher は PDF をキャッシュし、HTML は毎回取る。
 * 名簿に掲載日が無いので as-of は取得日（JST）。
 */
export async function runTokushima(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<TokushimaRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(TOKUSHIMA_HOST);
  const roster = parseRoster({ kaihabetu: await f.text(ROSTER_URLS.kaihabetu), senkyoku: await f.text(ROSTER_URLS.senkyoku) }, { asOf: jstDate(opts.fetchedAt) });
  log(`roster: ${roster.members.length} members (定数 ${roster.seats}, as of ${roster.asOf} = fetch date; the page has no 掲載日)`);

  const { targets, indexUrls } = await latestSessions(f, opts.sessions, log);

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: LocalAssemblyMeta["sessions"] = [];
  const summary: TokushimaRun["summary"] = [];
  const pdfSources: LocalAssemblyMeta["sources"] = [];
  for (const s of targets) {
    const page = parseSessionPage(await f.text(s.url), s.url);
    const expectedId = `${page.year}-${String(page.month).padStart(2, "0")}`;
    if (expectedId !== s.sessionId) throw new Error(`${s.url}: page says ${page.sessionLabel} (${expectedId}) but index says ${s.sessionId}`);
    if (page.pdfs.length === 0) {
      if (sessions.length > 0) throw new Error(`${s.url}: ${page.sessionLabel} has no 各議員の表決態度 PDF, but a newer session does`);
      log(`  ${page.sessionLabel}: no 各議員の表決態度 PDF yet (skip)`);
      continue;
    }
    let rows = 0;
    let unknownCells = 0;
    let members = 0;
    for (const link of page.pdfs) {
      const pdf = await parseVotePdf(await f.bytes(link.url));
      // 月日はリンク文言と、年は toLocalRollCalls が会期ページの h1 と突き合わせる（#695）
      const [, m, d] = pdf.date.split("-").map(Number);
      if (m !== link.month || d !== link.day) throw new Error(`${link.url}: PDF title says ${pdf.date} but the link says ${link.text}`);
      const converted = toLocalRollCalls(pdf, roster.members, { sessionId: s.sessionId, sessionLabel: page.sessionLabel, year: page.year, month: page.month, pdfUrl: link.url });
      rollCalls.push(...converted.rollCalls);
      for (const u of converted.unmatched) {
        const key = `${u.nameText}\t${u.group}`;
        const cur = unmatched.get(key) ?? { nameText: u.nameText, group: u.group, rollCallIds: [] };
        cur.rollCallIds.push(...u.rollCallIds);
        unmatched.set(key, cur);
      }
      rows += converted.rollCalls.length;
      unknownCells += pdf.unknownCells;
      members = pdf.members.length;
      pdfSources.push({ name: `徳島県議会 ${link.text}（${page.sessionLabel}）`, url: link.url, fetchedAt: opts.fetchedAt });
      log(`  ${page.sessionLabel} ${link.text}: ${converted.rollCalls.length} rows × ${pdf.members.length} members, unknown cells ${pdf.unknownCells}, unmatched names ${converted.unmatched.length} (${link.url})`);
    }
    const pdfUrls = page.pdfs.map((p) => p.url);
    sessions.push({ sessionId: s.sessionId, sessionLabel: page.sessionLabel, sourceUrl: s.url, pdfUrl: pdfUrls[0], pdfUrls, rollcalls: rows, unknownCells });
    summary.push({ sessionId: s.sessionId, sessionLabel: page.sessionLabel, members, rows, unknownCells, pdfUrls });
  }
  const sources: LocalAssemblyMeta["sources"] = [
    { name: "徳島県議会 会派別 議員紹介", url: ROSTER_URLS.kaihabetu, fetchedAt: opts.fetchedAt },
    { name: "徳島県議会 選挙区別 議員紹介", url: ROSTER_URLS.senkyoku, fetchedAt: opts.fetchedAt },
    ...indexUrls.map((u) => ({ name: "徳島県議会 定例会の概要", url: u, fetchedAt: opts.fetchedAt })),
    ...pdfSources,
  ];
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, summary };
}

/** 今年の定例会の概要から新しい順に n 会期。足りなければ左ナビの前年ページへ辿る。 */
async function latestSessions(f: Fetcher, n: number, log: (line: string) => void): Promise<{ targets: SessionLink[]; indexUrls: string[] }> {
  const indexUrls: string[] = [];
  const targets: SessionLink[] = [];
  const tally = new SessionTally();
  for (let url: string | undefined = sessionIndexUrl; url && targets.length < n; ) {
    indexUrls.push(url);
    const index = parseSessionIndex(await f.text(url), url, tally);
    targets.push(...index.sessions);
    url = index.previousYearUrl;
  }
  log(`session index: ${tally.line()}`);
  if (targets.length < n) throw new Error(`only ${targets.length} sessions found (wanted ${n})`);
  targets.length = n;
  log(`sessions: ${targets.map((s) => s.sessionId).join(" / ")}`);
  return { targets, indexUrls };
}

export { TOKUSHIMA_ROSTER_INDEX_URL };
