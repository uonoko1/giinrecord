import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { SHIMANE_HOST, SHIMANE_ROSTER_URL } from "./site.ts";
import { DISTRICT_PAGES, parseDistrictIndex, parseRoster, type Roster } from "./roster.ts";
import { parseSessionIndex, parseSessionPage, SESSION_ARCHIVE_URL, SESSION_INDEX_URL } from "./sessions.ts";
import { parseResultsPdf, parseVotePdf, type ResultRow, type VotePdf } from "./votes-pdf.ts";
import { checkDecisionDates, type DecisionDates } from "./decision-dates.ts";
import { parsePetitionIndex, parsePetitionResults, PETITION_INDEX_URL, petitionPdfFor, type PetitionPdf } from "./petitions.ts";
import { toLocalRollCalls } from "./rollcalls.ts";

/**
 * 島根県議会 ETL の取得部（#221）。名簿 → 会期 index → 会期ページ →「議員別採決結果一覧」PDF と「議決結果一覧」PDF。
 * 表決 PDF がまだ無い会期（議決前）は飛ばし、読める会期が N そろうまで新しい順に読む。
 *
 * 読めない表決 PDF は `unreadableSources` に残して先へ進む（佐賀と同じ。#1273）。1 本で止めると、その先の
 * 読める会期が全部出なくなる。議決日を確かめられない採決のある会期も同じ扱いにする（`decision-dates.ts`）。取得の失敗と会期の食い違いは記録せずに止める。
 */

export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface ShimaneRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  unreadableSources: NonNullable<LocalAssemblyMeta["unreadableSources"]>;
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; pdfUrls: string[] }[];
}

/** 会期 → その年度の「請願の議決結果」。同じ PDF は 1 回だけ取る。 */
function petitionReader(f: Fetcher): (session: { year: number; month: number }) => Promise<{ url: string; results: Map<string, ResultRow> } | undefined> {
  let index: PetitionPdf[] | undefined;
  const read = new Map<string, Map<string, ResultRow>>();
  return async (session) => {
    index ??= parsePetitionIndex(await f.text(PETITION_INDEX_URL), PETITION_INDEX_URL);
    const pdf = petitionPdfFor(index, session);
    if (!pdf) return undefined;
    const results = read.get(pdf.url) ?? await parsePetitionResults(await f.bytes(pdf.url));
    read.set(pdf.url, results);
    return { url: pdf.url, results };
  };
}

export async function runShimane(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<ShimaneRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(SHIMANE_HOST);

  const districts = parseDistrictIndex(await f.text(SHIMANE_ROSTER_URL), SHIMANE_ROSTER_URL);
  if (districts.length !== DISTRICT_PAGES.length) {
    throw new Error(`選挙区 index has ${districts.length} districts (expected ${DISTRICT_PAGES.length}); the roster pages changed`);
  }
  const pages: { district: string; url: string; html: string }[] = [];
  for (const d of districts) pages.push({ district: d.district, url: d.url, html: await f.text(d.url) });
  const roster = parseRoster(pages);
  log(`roster: ${roster.members.length} members in ${districts.length} districts (as of ${roster.asOf})`);

  // 「最近」と「過去」の両方に載る会期は「最近」の側を採る。
  const indexTally = new SessionTally();
  const recent = parseSessionIndex(await f.text(SESSION_INDEX_URL), SESSION_INDEX_URL, indexTally);
  const archived = parseSessionIndex(await f.text(SESSION_ARCHIVE_URL), SESSION_ARCHIVE_URL, indexTally);
  log(`session index: ${indexTally.line()}`);
  if (archived.length === 0) throw new Error(`${SESSION_ARCHIVE_URL}: no sessions found`);
  const index = [...recent];
  for (const s of archived) if (!index.some((x) => x.sessionId === s.sessionId)) index.push(s);
  index.sort((a, b) => b.year * 100 + b.month - (a.year * 100 + a.month));

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: LocalAssemblyMeta["sessions"] = [];
  const sources: LocalAssemblyMeta["sources"] = [
    { name: "島根県議会 議員名簿（選挙区別）", url: SHIMANE_ROSTER_URL, fetchedAt: opts.fetchedAt },
    { name: "島根県議会 最近の定例会の概要", url: SESSION_INDEX_URL, fetchedAt: opts.fetchedAt },
    { name: "島根県議会 過去の定例会の概要", url: SESSION_ARCHIVE_URL, fetchedAt: opts.fetchedAt },
  ];
  const unreadableSources: ShimaneRun["unreadableSources"] = [];
  const summary: ShimaneRun["summary"] = [];
  const leaveUnread = (url: string, sessionLabel: string, e: unknown): void => {
    const reason = e instanceof Error ? e.message : String(e);
    unreadableSources.push({ url, reason, sessionLabel });
    log(`  ${sessionLabel}: 読めない PDF（${reason}）: ${url}`);
  };
  const petitionsOf = petitionReader(f);
  for (const s of index) {
    if (sessions.length >= opts.sessions) break;
    const page = parseSessionPage(await f.text(s.url), s.url, { sessionLabel: s.sessionLabel });
    if (page.pdfUrls.length === 0) { log(`  ${s.sessionLabel}: no 議員別採決結果一覧 PDF yet (skip)`); continue; }
    if (page.pdfUrls.length > 1) throw new Error(`${s.url}: expected 1 議員別採決結果一覧 PDF, got ${page.pdfUrls.length}`);
    // 議決日は議員別採決結果一覧に無く「議決結果一覧」からしか取れない（#896）。1MB 超の表決 PDF を取る前に落とす。
    // URL は組み立てず会期ページのリンクを使う。組み立てると 14 本中 4 本で外れ、うち 1 本は HTTP 200 で
    // 表決 PDF そのものが返っていた（`sessions.ts` の `resultsPdfUrl`）。
    const resultsUrl = page.resultsPdfUrl;
    if (!resultsUrl) throw new Error(`${s.url}: 議決結果一覧 PDF link not found (議決日 comes from it)`);
    const pdfUrl = page.pdfUrls[0];
    const bytes = await f.bytes(pdfUrl);
    let pdf: VotePdf;
    try {
      pdf = await parseVotePdf(bytes);
    } catch (e) {
      leaveUnread(pdfUrl, s.sessionLabel, e);
      continue;
    }
    let results: Map<string, ResultRow>;
    try {
      results = await parseResultsPdf(await f.bytes(resultsUrl));
    } catch (e) {
      throw new Error(`${resultsUrl}: cannot read 議決結果一覧 (議決日 comes from it): ${e instanceof Error ? e.message : String(e)}`);
    }
    const petitions = pdf.rows.some((r) => r.kind === "請願") ? await petitionsOf(s) : undefined;
    const dates: DecisionDates = { results, petitions: petitions?.results ?? new Map() };
    try {
      checkDecisionDates(pdf, s.sessionId, dates);
    } catch (e) {
      leaveUnread(pdfUrl, s.sessionLabel, e);
      continue;
    }
    const converted = toLocalRollCalls([{ pdf, pdfUrl }], roster.members, { sessionId: s.sessionId, sessionLabel: s.sessionLabel }, dates);
    rollCalls.push(...converted.rollCalls);
    for (const u of converted.unmatched) {
      const key = `${u.nameText}\t${u.group}`;
      const cur = unmatched.get(key) ?? { nameText: u.nameText, group: u.group, rollCallIds: [], ...(u.candidates ? { candidates: u.candidates } : {}) };
      cur.rollCallIds.push(...u.rollCallIds);
      unmatched.set(key, cur);
    }
    sessions.push({ sessionId: s.sessionId, sessionLabel: s.sessionLabel, sourceUrl: s.url, pdfUrl, rollcalls: converted.rollCalls.length, unknownCells: pdf.unknownCells });
    sources.push({ name: `島根県議会 ${s.sessionLabel}の概要`, url: s.url, fetchedAt: opts.fetchedAt });
    sources.push({ name: `島根県議会 議員別採決結果一覧（${s.sessionLabel}）`, url: pdfUrl, fetchedAt: opts.fetchedAt });
    sources.push({ name: `島根県議会 議決結果一覧（${s.sessionLabel}）`, url: resultsUrl, fetchedAt: opts.fetchedAt });
    if (petitions && !sources.some((x) => x.url === petitions.url)) {
      sources.push({ name: "島根県議会 請願・陳情の審査状況", url: PETITION_INDEX_URL, fetchedAt: opts.fetchedAt });
      sources.push({ name: "島根県議会 請願の議決結果", url: petitions.url, fetchedAt: opts.fetchedAt });
    }
    summary.push({ sessionId: s.sessionId, sessionLabel: s.sessionLabel, members: pdf.members.length, rows: converted.rollCalls.length, unknownCells: pdf.unknownCells, pdfUrls: page.pdfUrls });
    log(`  ${s.sessionLabel}: ${converted.rollCalls.length} roll calls × ${pdf.members.length} members, unknown cells ${pdf.unknownCells}, unmatched names ${converted.unmatched.length} (${s.url})`);
  }
  if (sessions.length === 0) throw new Error("no session with a readable 議員別採決結果一覧 PDF found");
  log(`sessions: 頼んだ ${opts.sessions} / 読めた ${sessions.length} / 読めなかった ${unreadableSources.length}`);
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, unreadableSources, summary };
}
