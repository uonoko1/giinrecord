/**
 * 奈良県議会 ETL の取得部（Issue #202）。名簿（五十音順）→ 会期 index →「…定例会の概要」ページ →
 * 議決日ごとの「議員別の議案等に対する表決結果」PDF。
 * 表決 PDF がまだ無い会期（会期中・議決前）は数えずに飛ばし、表決 PDF のある会期を新しい順に N 会期読む。
 */
import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { NARA_HOST, NARA_ROSTER_URL } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { soleDecisionDate } from "./results-pdf.ts";
import { parseSessionIndex, parseSessionPage, SESSION_INDEX_URL, type SessionLink, type SessionPage } from "./sessions.ts";
import { parseVotePdf, type VotePdf } from "./votes-pdf.ts";
import { toLocalRollCalls, type PdfSource } from "./rollcalls.ts";

export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface NaraRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  /** ログ用 */
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; pdfUrls: string[] }[];
}

/**
 * PDF の見出しに議決日が無ければ、リンク文言の日、それも無ければ「提出議案と議決結果」PDF の日で補う。
 * 見出しとリンクの両方に日があって月日が食い違えば例外。
 */
async function readVotePdf(f: Fetcher, page: SessionPage, pdfUrl: string): Promise<VotePdf> {
  const linkDate = page.linkDates.get(pdfUrl);
  const pdf = await parseVotePdf(await f.bytes(pdfUrl), async () => {
    if (linkDate) return linkDate;
    if (!page.resultsPdfUrl) throw new Error(`${pdfUrl}: 議決日 is in neither the heading nor the link, and the page has no 提出議案と議決結果 PDF`);
    return soleDecisionDate(await f.bytes(page.resultsPdfUrl));
  });
  if (linkDate) {
    const monthDay = `-${String(linkDate.month).padStart(2, "0")}-${String(linkDate.day).padStart(2, "0")}`;
    if (!pdf.date.endsWith(monthDay)) throw new Error(`${pdfUrl}: PDF says ${pdf.date}, the link says ${linkDate.month}月${linkDate.day}日`);
  }
  return pdf;
}

export async function runNara(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<NaraRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(NARA_HOST);
  const source = (name: string, url: string) => ({ name, url, fetchedAt: opts.fetchedAt });

  const roster = parseRoster(await f.text(NARA_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf})`);

  const indexTally = new SessionTally();
  const index = parseSessionIndex(await f.text(SESSION_INDEX_URL), SESSION_INDEX_URL, indexTally);
  log(`session index: ${indexTally.line()}`);
  const targets: { session: SessionLink; page: SessionPage }[] = [];
  for (const session of index) {
    if (targets.length >= opts.sessions) break;
    const page = parseSessionPage(await f.text(session.url), session.url, { sessionLabel: session.sessionLabel });
    if (page.pdfUrls.length > 0) targets.push({ session, page });
    else log(`  ${session.sessionLabel}: no 議員別の議案等に対する表決結果 PDF yet (skip)`);
  }
  if (targets.length === 0) throw new Error("no session with a 議員別の議案等に対する表決結果 PDF found");
  log(`sessions: ${targets.map((t) => `${t.session.sessionId}（${t.session.sessionLabel}）`).join(" / ")}`);

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: NaraRun["sessions"] = [];
  const sources: NaraRun["sources"] = [
    source("奈良県議会 議員名簿（五十音順）", NARA_ROSTER_URL),
    source("奈良県議会 定例（臨時）県議会の概要", SESSION_INDEX_URL),
  ];
  const summary: NaraRun["summary"] = [];
  for (const { session: { sessionId, sessionLabel, url }, page } of targets) {
    const { pdfUrls } = page;
    const pdfs: PdfSource[] = [];
    for (const pdfUrl of pdfUrls) pdfs.push({ pdf: await readVotePdf(f, page, pdfUrl), pdfUrl });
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
    sessions.push({ sessionId, sessionLabel, sourceUrl: url, pdfUrl: pdfUrls[0], pdfUrls, rollcalls: rows, unknownCells });
    sources.push(source(`奈良県議会 ${sessionLabel}の概要`, url));
    for (const p of pdfs) sources.push(source(`奈良県議会 議員別の議案等に対する表決結果（${sessionLabel} ${p.pdf.date}議決分）`, p.pdfUrl));
    summary.push({ sessionId, sessionLabel, members, rows, unknownCells, pdfUrls });
    log(`  ${sessionLabel}: ${rows} roll calls × ${members} members from ${pdfs.length} PDFs, unknown cells ${unknownCells}, unmatched names ${converted.unmatched.length} (${url})`);
  }
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, summary };
}
