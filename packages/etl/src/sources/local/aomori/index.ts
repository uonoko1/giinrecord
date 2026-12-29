/**
 * 青森県議会 ETL の取得部（#750）。名簿（会派別 ＋ 選挙区別）→ 審査結果 index（1 ページに全会期）→ 議決結果 PDF。
 * HTML は UTF-8（滋賀の `textShiftJis` は使わない）。リクエストは 3 ＋ 会期数。
 * 議員ごとのプロフィールページは取りに行かない。ふりがなしか無く、毎月 46 リクエスト増える（`roster.ts`）。
 *
 * 読めない PDF は会期ごと落とさず `unreadableSources` に URL と理由を残す（滋賀 #741 と同じ）。
 * 書かないと「その日の採決は無かった」と読めてしまう。いまの 56 本はすべて文字層があり読めるが、
 * 1 本が画像 PDF に差し替わったときに会期が黙って消えないようにしている。
 */
import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { AOMORI_DISTRICT_URL, AOMORI_HOST, AOMORI_INDEX_URL, AOMORI_ROSTER_URL } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseIndex } from "./sessions.ts";
import { parseVotePdf } from "./votes-pdf.ts";
import { toLocalRollCalls, type PdfSource } from "./rollcalls.ts";

export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface AomoriRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  unreadableSources: { url: string; reason: string }[];
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; skippedRows: number; pdfUrls: string[] }[];
}

export async function runAomori(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<AomoriRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(AOMORI_HOST);
  const source = (name: string, url: string) => ({ name, url, fetchedAt: opts.fetchedAt });

  // 会派別のページに選挙区が無いので 2 ページを合わせる。突き合わせはプロフィールの URL。
  // 氏名は 2 ページで字が違う（`和田寬司`/`和田寛司`）
  const roster = parseRoster(await f.text(AOMORI_ROSTER_URL), await f.text(AOMORI_DISTRICT_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf}, 名簿ページの更新日付)`);

  // index は新しい順で、個人別の範囲（第275回以降）だけが返る
  const indexTally = new SessionTally();
  const targets = parseIndex(await f.text(AOMORI_INDEX_URL), AOMORI_INDEX_URL, indexTally).slice(0, opts.sessions);
  log(`session index: ${indexTally.line()}`);
  if (targets.length === 0) throw new Error("no session with a 議決結果 PDF found");
  log(`sessions: ${targets.map((t) => `${t.sessionId}（${t.sessionLabel}）`).join(" / ")}`);

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: AomoriRun["sessions"] = [];
  const sources: AomoriRun["sources"] = [
    source("青森県議会 議員の紹介（会派別）", AOMORI_ROSTER_URL),
    source("青森県議会 議員の紹介（選挙区別）", AOMORI_DISTRICT_URL),
    source("青森県議会 本会議・委員会の審査結果", AOMORI_INDEX_URL),
  ];
  const unreadableSources: AomoriRun["unreadableSources"] = [];
  const summary: AomoriRun["summary"] = [];
  for (const t of targets) {
    const pdfs: PdfSource[] = [];
    for (const url of t.pdfUrls) {
      try {
        pdfs.push({ pdf: await parseVotePdf(await f.bytes(url)), pdfUrl: url });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        unreadableSources.push({ url, reason });
        log(`  ${t.sessionLabel}: 読めない PDF（${reason}）: ${url}`);
      }
    }
    if (pdfs.length === 0) { log(`  ${t.sessionLabel}: 読める PDF が 1 本も無い（飛ばす）`); continue; }
    const converted = toLocalRollCalls(pdfs, roster.members, { sessionId: t.sessionId, sessionLabel: t.sessionLabel, year: t.year, month: t.month });
    rollCalls.push(...converted.rollCalls);
    for (const u of converted.unmatched) {
      const key = `${u.nameText}\t${u.group}`;
      const cur = unmatched.get(key) ?? { nameText: u.nameText, group: u.group, rollCallIds: [], ...(u.candidates ? { candidates: u.candidates } : {}), ...(u.reason ? { reason: u.reason } : {}) };
      cur.rollCallIds.push(...u.rollCallIds);
      unmatched.set(key, cur);
    }
    const rows = converted.rollCalls.length;
    const members = pdfs[0].pdf.members.length;
    const unknownCells = pdfs.reduce((s, p) => s + p.pdf.unknownCells, 0);
    const pdfUrls = pdfs.map((p) => p.pdfUrl);
    // 会期ごとの中間ページが無いので、会期の出典は index そのもの
    sessions.push({ sessionId: t.sessionId, sessionLabel: t.sessionLabel, sourceUrl: AOMORI_INDEX_URL, pdfUrl: pdfUrls[0], pdfUrls, rollcalls: rows, unknownCells });
    for (const url of pdfUrls) sources.push(source(`青森県議会 ${t.sessionLabel} 議決結果`, url));
    summary.push({ sessionId: t.sessionId, sessionLabel: t.sessionLabel, members, rows, unknownCells, skippedRows: converted.skippedRows, pdfUrls });
    log(`  ${t.sessionLabel}: ${rows} roll calls × ${members} members, unknown cells ${unknownCells}, unmatched names ${converted.unmatched.length}, 表決していない行 ${converted.skippedRows} (${pdfUrls.length} PDFs)`);
  }
  if (rollCalls.length === 0) throw new Error("no roll calls read from any session");
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, unreadableSources, summary };
}
