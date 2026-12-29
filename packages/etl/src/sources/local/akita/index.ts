import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { AKITA_HOST, AKITA_HUB_URL, AKITA_ROSTER_URL, AKITA_YEARS_URL } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseYearPage, parseYearPages, type PdfLink } from "./sessions.ts";
import { parseVotePdf } from "./votes-pdf.ts";
import { sessionOf, toLocalRollCalls, type PdfSource } from "./rollcalls.ts";

/**
 * 秋田県議会の取得部（#759）。名簿 → 概要ハブ → 年度の一覧 → 年度ページ（20＋1）→ 賛否 PDF（154 本）。
 * 取得先は県議会の公式ホストだけ。HTML は UTF-8（滋賀の `textShiftJis` は要らない）。
 *
 * `sessions` の単位は本会議日。賛否 PDF は本会議日に 1 本（#615 / #753）で、1 つの定例会に 7 本ある年もある。
 * 定例会を単位にすると、年度ページの会期名が 154 本のうち 8 本で読めない（`第１定例会` のように `回` が無い）。
 * だから `sessionId` は PDF の中の議決日 `{西暦}-{月2桁}-{日2桁}` にする。154 本の議決日は 154 通りで、重ならない。
 *
 * `--sessions N` は新しいほうから N 本の PDF。N 本集まったら残りの年度ページは取りに行かない
 * （154 本すべてで 154 リクエスト、4 秒間隔で 10 分強）。
 *
 * 議員ごとのプロフィールページは取りに行かない（青森 #750 と同じ。毎月 41 リクエスト増えるため）。
 * ふりがなは `roster.ts` のとおり空のまま。
 *
 * 読めない PDF は落とさず `unreadableSources` に URL と理由を残す（滋賀 #741 と同じ）。
 * 2026-09-13 の実測では 154 本すべてに文字層があるが、画像 PDF に差し替わったとき
 * 書かずにおくと「その日の採決は無かった」と読めてしまう。
 */
export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface AkitaRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  unreadableSources: { url: string; reason: string }[];
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; skippedRows: number; pdfUrls: string[] }[];
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** 最初に読める議決月日の本会議日 `{西暦}-{月}-{日}`。年は会期の月から年またぎを見る。 */
function plenaryDayOf(pdf: PdfSource["pdf"], pdfUrl: string, session: { year: number; month: number }): string {
  const first = pdf.rows.map((r) => r.dateText).find((t) => t !== "") ?? "";
  const md = first.normalize("NFKC").replace(/[\s　]/g, "").match(/^(\d{1,2})月(\d{1,2})日$/);
  if (!md) throw new Error(`${pdfUrl}: 議決月日が 1 行も読めない`);
  const month = Number(md[1]);
  const year = session.month - month >= 6 ? session.year + 1 : session.year;
  return `${year}-${md[1].padStart(2, "0")}-${md[2].padStart(2, "0")}`;
}

export async function runAkita(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<AkitaRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(AKITA_HOST);
  const roster = parseRoster(await f.text(AKITA_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf}, 議員紹介ページの公開日)`);

  // 索引は 2 段: ハブに最新年度、一覧に過去 20 年度（`sessions.ts`）
  const hub = await f.text(AKITA_HUB_URL);
  const years = await f.text(AKITA_YEARS_URL);
  const yearPages = parseYearPages([{ html: hub, baseUrl: AKITA_HUB_URL }, { html: years, baseUrl: AKITA_YEARS_URL }]);
  log(`year pages: ${yearPages.length}`);

  const links: PdfLink[] = [];
  const indexTally = new SessionTally();
  for (const page of yearPages) {
    if (links.length >= opts.sessions) break;
    links.push(...parseYearPage(await f.text(page), page, indexTally));
  }
  log(`session index: ${indexTally.line()}`);
  if (links.length === 0) throw new Error("年度ページに賛否 PDF が 1 本も無い");
  const picked = links.slice(0, opts.sessions);
  log(`pdfs: ${picked.length} of ${links.length} found (--sessions ${opts.sessions})`);

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: LocalAssemblyMeta["sessions"] = [];
  const sources: LocalAssemblyMeta["sources"] = [
    { name: "秋田県議会 議員紹介", url: AKITA_ROSTER_URL, fetchedAt: opts.fetchedAt },
    { name: "秋田県議会 定例会・臨時会の概要", url: AKITA_HUB_URL, fetchedAt: opts.fetchedAt },
    { name: "秋田県議会 定例会・臨時会の概要（過去分の一覧）", url: AKITA_YEARS_URL, fetchedAt: opts.fetchedAt },
  ];
  const unreadableSources: AkitaRun["unreadableSources"] = [];
  const summary: AkitaRun["summary"] = [];
  const seenSessionIds = new Set<string>();
  for (const link of picked) {
    let pdf: PdfSource;
    try {
      pdf = { pdf: await parseVotePdf(await f.bytes(link.url)), pdfUrl: link.url };
    } catch (e) {
      unreadableSources.push({ url: link.url, reason: messageOf(e) });
      log(`  読めない PDF（${messageOf(e)}）: ${link.url}`);
      continue;
    }
    const s = sessionOf(pdf.pdf, link.url);
    const sessionId = plenaryDayOf(pdf.pdf, link.url, s);
    if (seenSessionIds.has(sessionId)) throw new Error(`sessionId ${sessionId} が 2 回出た（${link.url}）`);
    seenSessionIds.add(sessionId);
    // 会期名は PDF の見出しの原文。読めなければ年度ページのリンクの文言（推定しない）
    const sessionLabel = pdf.pdf.headingText !== "" ? pdf.pdf.headingText : link.linkText;
    const converted = toLocalRollCalls([pdf], roster.members, { sessionId, sessionLabel, year: s.year, month: s.month });
    rollCalls.push(...converted.rollCalls);
    for (const u of converted.unmatched) {
      const key = `${u.nameText}\t${u.group}`;
      const cur = unmatched.get(key) ?? { nameText: u.nameText, group: u.group, rollCallIds: [], ...(u.candidates ? { candidates: u.candidates } : {}), ...(u.reason ? { reason: u.reason } : {}) };
      cur.rollCallIds.push(...u.rollCallIds);
      unmatched.set(key, cur);
    }
    sessions.push({
      sessionId,
      sessionLabel,
      sourceUrl: link.sourceUrl,
      pdfUrl: link.url,
      pdfUrls: [link.url],
      rollcalls: converted.rollCalls.length,
      unknownCells: pdf.pdf.unknownCells,
    });
    sources.push({ name: `秋田県議会 ${sessionLabel} 各議員の表決状況`, url: link.url, fetchedAt: opts.fetchedAt });
    summary.push({ sessionId, sessionLabel, members: pdf.pdf.members.length, rows: converted.rollCalls.length, unknownCells: pdf.pdf.unknownCells, skippedRows: converted.skippedRows, pdfUrls: [link.url] });
    log(`  ${sessionId}（${sessionLabel}）: ${converted.rollCalls.length} roll calls × ${pdf.pdf.members.length} members, unknown cells ${pdf.pdf.unknownCells}, unmatched names ${converted.unmatched.length}, 表決していない行 ${converted.skippedRows}`);
  }
  if (rollCalls.length === 0) throw new Error("no roll calls read from any PDF");
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, unreadableSources, summary };
}
