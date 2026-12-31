import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { SAGA_HOST, SAGA_INDEX_URL, SAGA_ROSTER_URL } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { articleTitle, parseCategoryPage, parseGianPage, parseIndex, parseSessionPage, parseYearPage, type SessionLink } from "./sessions.ts";
import { parseVotePdf, type VotePdf } from "./votes-pdf.ts";
import { toLocalRollCalls, type PdfSource } from "./rollcalls.ts";

/**
 * 佐賀県議会 ETL の取得部（#768）。
 *   議員一覧 → 議案等の審議結果（年の一覧）→ 年ページ → 種別ページ → 会期ページ
 *   → 議案件名一覧表 → 賛否 PDF（1 会期に 1 本）。
 * HTML は UTF-8。PDF はキャッシュ、HTML は毎回取得。
 *
 * 読めない PDF で会期ごと落とさない。賛否 PDF のリンク 67 本のうち取れるのは 64 本で、読めないのは次の本（実測 2026-09-13）:
 *   - 文字を取り出せない 32 本（#689）。このうち字が輪郭の図形だけの 5 本（令和6年6月・9月・11月、令和7年6月・11月）は、
 *     2026-12-29 から形の対応表で読む（`outlined-text.ts`）。残りは今の任期より前で、対応表に無い形か、文字コードから字に戻せない字がある
 *   - `/Rotate 90` の 16 本（平成27年2月〜平成29年11月。表の作りも違う。`votes-pdf.ts`）
 *   - リンクはあるのにファイルが無い 3 本（平成28年9月定・平成29年9月定・平成29年4月臨の 2 本目。HTTP 404）
 * どれも「賛否が公表されていない」ではなく「機械では読めない」なので、`unreadableSources` に URL と理由を残して先へ進む。
 *
 * PDF の表題と会期の名前を突き合わせる（#689 の罠 7）。2026-09-09 には令和8年9月定例会のページに
 * 令和8年2月の議案件名一覧表が出た。2026-09-13 には出ない（空の一覧ページに変わった）が、
 * サイドバーを読まない（`sessions.ts`）だけではサイトの作りが戻ったときに黙って別会期の票が出るので、突き合わせは残す。
 */
export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface SagaRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  /** meta.json の unreadableSources */
  unreadableSources: NonNullable<LocalAssemblyMeta["unreadableSources"]>;
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; pdfUrls: string[] }[];
}

type Sources = LocalAssemblyMeta["sources"];

export function sameSession(pdf: Pick<VotePdf, "year" | "month" | "kind">, link: Pick<SessionLink, "year" | "month" | "kind">): boolean {
  return pdf.year === link.year && pdf.month === link.month && pdf.kind === link.kind;
}

const yearMonth = (s: Pick<SessionLink, "year" | "month">): number => s.year * 100 + s.month;

/** 会期ページ → 議案件名一覧表（`next` を辿る）→ 賛否 PDF の URL。一覧表は `sources` に載せる。 */
async function findPdfUrls(f: Fetcher, t: SessionLink, fetchedAt: string): Promise<{ pdfUrls: string[]; sources: Sources }> {
  const pdfUrls: string[] = [];
  const sources: Sources = [];
  const visited = new Set<string>();
  const queue = parseSessionPage(await f.text(t.sessionUrl), t.sessionUrl);
  while (queue.length > 0) {
    const url = queue.shift()!;
    if (visited.has(url)) continue;
    visited.add(url);
    const html = await f.text(url);
    const { pdfs, next } = parseGianPage(html, url);
    if (pdfs.length === 0) { queue.push(...next); continue; }
    for (const p of pdfs) if (!pdfUrls.includes(p)) pdfUrls.push(p);
    sources.push({ name: `佐賀県議会 ${articleTitle(html) || t.sessionLabel}`, url, fetchedAt });
  }
  return { pdfUrls, sources };
}

/** 読めない PDF・表題が会期と食い違う PDF は `unreadable` に落とし、例外で止めない。 */
async function readPdfs(
  f: Fetcher, t: SessionLink, urls: string[], seenPdf: Set<string>,
  unreadable: SagaRun["unreadableSources"], log: (line: string) => void,
): Promise<PdfSource[]> {
  const pdfs: PdfSource[] = [];
  for (const url of urls) {
    // 同じ PDF が 2 つの URL で配られる（#670）
    if (seenPdf.has(url)) continue;
    seenPdf.add(url);
    try {
      const pdf = await parseVotePdf(await f.bytes(url));
      if (!sameSession(pdf, t)) {
        unreadable.push({ url, sessionLabel: t.sessionLabel, reason: `PDF の表題「${pdf.headingText}」が会期「${t.sessionLabel}」と食い違う（#689 の罠 7）` });
        log(`  ${t.sessionLabel}: 表題が食い違う PDF（${pdf.headingText}）: ${url}`);
        continue;
      }
      pdfs.push({ pdf, pdfUrl: url });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      unreadable.push({ url, sessionLabel: t.sessionLabel, reason });
      log(`  ${t.sessionLabel}: 読めない PDF（${reason}）: ${url}`);
    }
  }
  return pdfs;
}

export async function runSaga(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<SagaRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(SAGA_HOST);
  const roster = parseRoster(await f.text(SAGA_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf}, ${roster.termText})`);

  const yearPages = parseIndex(await f.text(SAGA_INDEX_URL));
  const targets: SessionLink[] = [];
  const indexTally = new SessionTally();
  let yearCursor = 0;
  /**
   * 索引を 1 年ぶん下りて、新しく足せた会期の本数を返す（#901）。
   * 年をまたいで会期が混ざる（令和8年4月臨時会は令和8年6月定例会より古い）ので、`targets` は毎回まるごと並べ直す。
   */
  const nextYear = async (): Promise<number> => {
    if (yearCursor >= yearPages.length) return 0;
    const yearUrl = yearPages[yearCursor++];
    const before = targets.length;
    for (const catUrl of parseYearPage(await f.text(yearUrl), yearUrl)) {
      for (const s of parseCategoryPage(await f.text(catUrl), catUrl, indexTally)) {
        if (!targets.some((t) => t.sessionUrl === s.sessionUrl)) targets.push(s);
      }
    }
    targets.sort((a, b) => yearMonth(b) - yearMonth(a) || (a.sessionId < b.sessionId ? 1 : -1));
    return targets.length - before;
  };
  // 年が替わって最初の会期までは、今年のページに会期が無い
  while (targets.length === 0 && yearCursor < yearPages.length) await nextYear();
  if (targets.length === 0) throw new Error("会期が 1 つも見つからない");

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: LocalAssemblyMeta["sessions"] = [];
  const sources: Sources = [
    { name: "佐賀県議会 議員一覧", url: SAGA_ROSTER_URL, fetchedAt: opts.fetchedAt },
    { name: "佐賀県議会 議案等の審議結果", url: SAGA_INDEX_URL, fetchedAt: opts.fetchedAt },
  ];
  const unreadableSources: SagaRun["unreadableSources"] = [];
  const summary: SagaRun["summary"] = [];
  const seenPdf = new Set<string>();
  /**
   * 見た会期（読めたかどうかに関わらず）。添字では数えない（#901）: `nextYear` が `targets` を並べ直すので、
   * 新しく足した年に見た会期より新しい会期があると添字がずれ、同じ会期を見直すか飛ばす。
   * 索引の年ページが新しい順なら起きないが、`parseIndex` は本文の出現順を返すだけで、その順は保証されない。
   * 変異で実測: 添字で歩く形に戻すと、索引が新しい順でないときにループが止まらない（テストは落ちずに固まる）。
   */
  const seenSessions = new Set<string>();
  /** これが立つまでは「足りない」を「無い」と言わない。 */
  let indexExhausted = false;
  // 読める会期が opts.sessions 本そろうまで歩く。`targets` を使い切ったら索引を下りる（#901）。
  // 下りなければ読めない会期のぶんだけ足りないまま返る。
  while (sessions.length < opts.sessions) {
    const t = targets.find((x) => !seenSessions.has(x.sessionUrl));
    if (!t) {
      // 会期の無い年があるので、1 本でも増えるまで下りる
      let added = 0;
      while (added === 0 && yearCursor < yearPages.length) added = await nextYear();
      if (added === 0) { indexExhausted = true; break; }
      continue;
    }
    seenSessions.add(t.sessionUrl);
    const found = await findPdfUrls(f, t, opts.fetchedAt);
    sources.push(...found.sources);
    if (found.pdfUrls.length === 0) { log(`  ${t.sessionLabel}: 賛否 PDF が 1 本も無い（飛ばす）`); continue; }
    const pdfs = await readPdfs(f, t, found.pdfUrls, seenPdf, unreadableSources, log);
    if (pdfs.length === 0) { log(`  ${t.sessionLabel}: 読める PDF が 1 本も無い（飛ばす）`); continue; }
    const converted = toLocalRollCalls(pdfs, roster.members, t);
    rollCalls.push(...converted.rollCalls);
    for (const u of converted.unmatched) {
      const key = `${u.nameText}\t${u.group}`;
      const cur = unmatched.get(key) ?? { nameText: u.nameText, group: u.group, rollCallIds: [], ...(u.candidates ? { candidates: u.candidates } : {}) };
      cur.rollCallIds.push(...u.rollCallIds);
      unmatched.set(key, cur);
    }
    const unknownCells = pdfs.reduce((s, p) => s + p.pdf.unknownCells, 0);
    const urls = pdfs.map((p) => p.pdfUrl);
    const members = pdfs[0].pdf.members.length;
    const rows = converted.rollCalls.length;
    sessions.push({ sessionId: t.sessionId, sessionLabel: t.sessionLabel, sourceUrl: t.sessionUrl, pdfUrl: urls[0], pdfUrls: urls, rollcalls: rows, unknownCells });
    for (const url of urls) sources.push({ name: `佐賀県議会 ${t.sessionLabel}議案採決結果一覧表`, url, fetchedAt: opts.fetchedAt });
    summary.push({ sessionId: t.sessionId, sessionLabel: t.sessionLabel, members, rows, unknownCells, pdfUrls: urls });
    log(`  ${t.sessionLabel}: ${rows} roll calls × ${members} members, unknown cells ${unknownCells}, unmatched names ${converted.unmatched.length}`);
  }
  // 母数を出す（#757）。索引は歩いたぶんだけ数えるので、歩き終わってから出す。
  log(`session index: ${indexTally.line()}`);
  log(`sessions: 頼んだ ${opts.sessions} / 見た ${seenSessions.size} / 読めた ${sessions.length} / 読めなかった ${seenSessions.size - sessions.length}`
    + `（索引 ${indexExhausted ? "尽きた" : "残っている"}、年ページ ${yearCursor}/${yearPages.length}）`);
  if (rollCalls.length === 0) throw new Error("no roll calls read from any session");
  // 歩いた順は索引の年の並びに引きずられるので、出す前に `targets` と同じ鍵で新しい順に並べる（#901）。
  // `sessionId` は `2026-06-teirei-list06680` の形なので、同じ年月の中では降順が新しい順。
  const rank = new Map(targets.map((t) => [t.sessionId, yearMonth(t)]));
  const newestFirst = (a: { sessionId: string }, b: { sessionId: string }): number =>
    (rank.get(b.sessionId) ?? 0) - (rank.get(a.sessionId) ?? 0) || (a.sessionId < b.sessionId ? 1 : -1);
  sessions.sort(newestFirst);
  summary.sort(newestFirst);
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, unreadableSources, summary };
}
