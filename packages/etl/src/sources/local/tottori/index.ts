/**
 * 鳥取県議会 ETL の取得部（Issue #184）。名簿 → 会期 index → 会期ページ →「議案等の議決結果」ページ → 賛否 PDF（会期に複数）。
 * 議決結果ページの無い会期（会期中・議決前）は数えずに飛ばし、議決結果のある会期を新しい順に N 会期読む。
 */
import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { TOTTORI_HOST, TOTTORI_ROSTER_URL } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseResultsPage, parseSessionIndex, parseSessionPage, SESSION_INDEX_URL, type SessionLink } from "./sessions.ts";
import { parseVotePdf } from "./votes-pdf.ts";
import { toLocalRollCalls, type PdfSource } from "./rollcalls.ts";

export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface TottoriRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  /** ログ用 */
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; pdfUrls: string[] }[];
}

export async function runTottori(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<TottoriRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(TOTTORI_HOST);
  const source = (name: string, url: string) => ({ name, url, fetchedAt: opts.fetchedAt });

  const roster = parseRoster(await f.text(TOTTORI_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf})`);

  const indexTally = new SessionTally();
  const index = parseSessionIndex(await f.text(SESSION_INDEX_URL), SESSION_INDEX_URL, indexTally);
  log(`session index: ${indexTally.line()}`);
  const targets: { session: SessionLink; resultsUrl: string }[] = [];
  for (const session of index) {
    if (targets.length >= opts.sessions) break;
    const resultsUrl = parseSessionPage(await f.text(session.url), session.url);
    if (resultsUrl) targets.push({ session, resultsUrl });
    else log(`  ${session.sessionLabel}: no 議決結果 link yet (skip)`);
  }
  if (targets.length === 0) throw new Error("no session with a 議決結果 page found");
  log(`sessions: ${targets.map((t) => `${t.session.sessionId}（${t.session.sessionLabel}）`).join(" / ")}`);

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: TottoriRun["sessions"] = [];
  const sources: TottoriRun["sources"] = [
    source("鳥取県議会 議員名簿（五十音順）", TOTTORI_ROSTER_URL),
    source("鳥取県議会 定例会・臨時会の概要", SESSION_INDEX_URL),
  ];
  const summary: TottoriRun["summary"] = [];
  for (const { session: { sessionId, sessionLabel }, resultsUrl } of targets) {
    const { pdfUrls, undated } = parseResultsPage(await f.text(resultsUrl), resultsUrl);
    if (pdfUrls.length === 0) {
      if (undated) throw new Error(`${resultsUrl}: 議決結果のリンク "${undated}" に議決日が無い`);
      if (sessions.length > 0) throw new Error(`${sessionLabel}: 議決結果 page ${resultsUrl} has no vote PDF links, but a newer session does`);
      log(`  ${sessionLabel}: no vote PDF on the 議決結果 page yet (skip)`);
      continue;
    }
    const pdfs: PdfSource[] = [];
    for (const pdfUrl of pdfUrls) pdfs.push({ pdf: await parseVotePdf(await f.bytes(pdfUrl)), pdfUrl });
    const converted = toLocalRollCalls(pdfs, roster.members, { sessionId, sessionLabel });
    rollCalls.push(...converted.rollCalls);
    for (const u of converted.unmatched) {
      const key = `${u.nameText}\t${u.group}`;
      const cur = unmatched.get(key) ?? { nameText: u.nameText, group: u.group, rollCallIds: [], ...(u.candidates ? { candidates: u.candidates } : {}) };
      cur.rollCallIds.push(...u.rollCallIds);
      unmatched.set(key, cur);
    }
    const rows = converted.rollCalls.length;
    const unknownCells = pdfs.reduce((n, p) => n + p.pdf.unknownCells, 0);
    const members = pdfs[0].pdf.members.length;
    sessions.push({ sessionId, sessionLabel, sourceUrl: resultsUrl, pdfUrl: pdfUrls[0], rollcalls: rows, unknownCells });
    sources.push(source(`鳥取県議会 議案等の議決結果（${sessionLabel}）`, resultsUrl));
    for (const p of pdfs) sources.push(source(`鳥取県議会 議決結果・議員別の賛否の状況（${sessionLabel}、${p.pdf.date}議決分）`, p.pdfUrl));
    summary.push({ sessionId, sessionLabel, members, rows, unknownCells, pdfUrls });
    log(`  ${sessionLabel}: ${rows} roll calls × ${members} members from ${pdfs.length} PDFs, unknown cells ${unknownCells}, unmatched names ${converted.unmatched.length} (${resultsUrl})`);
  }
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, summary };
}
