import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { SHIGA_HOST, SHIGA_ROSTER_URL, SHIGA_YEAR_INDEX_URL, shigaYearUrl } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseSanpiPage, parseYearIndex, parseYearPage, type SessionLink } from "./sessions.ts";
import { parseVotePdf } from "./votes-pdf.ts";
import { toLocalRollCalls, type PdfSource } from "./rollcalls.ts";

/**
 * 滋賀県議会の取得部（#741）。名簿 → 年の一覧 → 年ページ → 会期の賛否ページ（KaigiID）→ 賛否 PDF（1 会期に複数本）。
 * 取得先は県議会の公式ホストだけ。HTML は Shift_JIS で毎回取得、PDF はキャッシュする。
 *
 * 年ページは `Tmode` 無し（年度、4月〜翌3月）と `Tmode=0`（暦年）の両方を読む。片方だけでは会期が落ちる。
 * 両方の KaigiID の和が 81 会期・147 本で、#680 が数えた本数と一致する（実測 #741）。
 *
 * 文字層の無い画像 PDF が 3 本ある（#680）。読めないのが正しい結果なので、例外で止めずに
 * `unreadableSources` に記録して先へ進む（公表されていないのではなく、機械では読めない）。
 * 会期ごと落とさないのは、同じ会期の他の本は読めるから（#680 の案C を採らない理由）。
 */
export interface Fetcher {
  textShiftJis(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface ShigaRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  /** meta.json の unreadableSources になる */
  unreadableSources: { url: string; reason: string }[];
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; pdfUrls: string[] }[];
}

/** 取得日（JST）の ISO 日付。名簿ページに掲載日が無いので as-of に使う（徳島 #183 と同じ）。 */
export function jstDate(fetchedAt: string): string {
  return new Date(new Date(fetchedAt).getTime() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function runShiga(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<ShigaRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(SHIGA_HOST);
  const asOf = jstDate(opts.fetchedAt);
  const roster = parseRoster(await f.textShiftJis(SHIGA_ROSTER_URL), { asOf });
  log(`roster: ${roster.members.length} members (as of ${roster.asOf}, 名簿に掲載日が無いので取得日)`);

  // 新しい年から順に、賛否状況のある会期が opts.sessions 本そろうまで年ページを開く
  const years = parseYearIndex(await f.textShiftJis(SHIGA_YEAR_INDEX_URL)).sort((a, b) => b - a);
  const targets: SessionLink[] = [];
  const indexTally = new SessionTally();
  const seen = new Set<string>();
  for (const year of years) {
    if (targets.length >= opts.sessions) break;
    for (const mode of ["fiscal", "calendar"] as const) {
      const url = shigaYearUrl(year, mode);
      for (const link of parseYearPage(await f.textShiftJis(url), url, indexTally)) {
        if (seen.has(link.sessionId)) continue;
        seen.add(link.sessionId);
        targets.push(link);
      }
    }
  }
  log(`session index: ${indexTally.line()}`);
  targets.sort((a, b) => b.year * 100 + b.month - (a.year * 100 + a.month) || b.kaigiId - a.kaigiId);
  const picked = targets.slice(0, opts.sessions);
  if (picked.length === 0) throw new Error("no session with a 賛否状況 page found");
  log(`sessions: ${picked.map((t) => `${t.sessionId}（${t.sessionLabel}）`).join(" / ")}`);

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: LocalAssemblyMeta["sessions"] = [];
  const sources: LocalAssemblyMeta["sources"] = [
    { name: "滋賀県議会 議員名簿（五十音順）", url: SHIGA_ROSTER_URL, fetchedAt: opts.fetchedAt },
    { name: "滋賀県議会 本会議の開催状況（年の一覧）", url: SHIGA_YEAR_INDEX_URL, fetchedAt: opts.fetchedAt },
  ];
  const unreadableSources: ShigaRun["unreadableSources"] = [];
  const summary: ShigaRun["summary"] = [];
  for (const t of picked) {
    const links = parseSanpiPage(await f.textShiftJis(t.kaigiUrl), t.kaigiUrl);
    if (links.length === 0) { log(`  ${t.sessionLabel}: 賛否 PDF が 1 本も無い（飛ばす）`); continue; }
    const pdfs: PdfSource[] = [];
    for (const link of links) {
      try {
        pdfs.push({ pdf: await parseVotePdf(await f.bytes(link.url)), pdfUrl: link.url });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        unreadableSources.push({ url: link.url, reason });
        log(`  ${t.sessionLabel}: 読めない PDF（${reason}）: ${link.url}`);
      }
    }
    if (pdfs.length === 0) { log(`  ${t.sessionLabel}: 読める PDF が 1 本も無い（飛ばす）`); continue; }
    const converted = toLocalRollCalls(pdfs, roster.members, { sessionId: t.sessionId, sessionLabel: t.sessionLabel, year: t.year, month: t.month });
    rollCalls.push(...converted.rollCalls);
    for (const u of converted.unmatched) mergeUnmatched(unmatched, u);
    const unknownCells = pdfs.reduce((s, p) => s + p.pdf.unknownCells, 0);
    const pdfUrls = pdfs.map((p) => p.pdfUrl);
    sessions.push({
      sessionId: t.sessionId,
      sessionLabel: t.sessionLabel,
      sourceUrl: t.kaigiUrl,
      pdfUrl: pdfUrls[0],
      pdfUrls,
      rollcalls: converted.rollCalls.length,
      unknownCells,
    });
    sources.push({ name: `滋賀県議会 ${t.sessionLabel}賛否状況`, url: t.kaigiUrl, fetchedAt: opts.fetchedAt });
    for (const p of pdfs) sources.push({ name: `滋賀県議会 ${t.sessionLabel}議案等賛否一覧（${p.pdf.headingText}）`, url: p.pdfUrl, fetchedAt: opts.fetchedAt });
    summary.push({ sessionId: t.sessionId, sessionLabel: t.sessionLabel, members: pdfs[0].pdf.members.length, rows: converted.rollCalls.length, unknownCells, pdfUrls });
    log(`  ${t.sessionLabel}: ${converted.rollCalls.length} roll calls × ${pdfs[0].pdf.members.length} members, unknown cells ${unknownCells}, unmatched names ${converted.unmatched.length} (${pdfUrls.length} PDFs)`);
  }
  if (rollCalls.length === 0) throw new Error("no roll calls read from any session");
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, unreadableSources, summary };
}

/** 同じ氏名・会派の未突合は会期をまたいで 1 行にまとめ、採決 id を足していく。 */
function mergeUnmatched(acc: Map<string, LocalUnmatchedName>, u: LocalUnmatchedName): void {
  const key = `${u.nameText}\t${u.group}`;
  const cur = acc.get(key) ?? { nameText: u.nameText, group: u.group, rollCallIds: [], ...(u.candidates ? { candidates: u.candidates } : {}), ...(u.reason ? { reason: u.reason } : {}) };
  cur.rollCallIds.push(...u.rollCallIds);
  acc.set(key, cur);
}
