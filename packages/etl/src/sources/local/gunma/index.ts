import type { LocalAssemblyMeta, LocalRollCall } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { toLocalRollCalls } from "./rollcalls.ts";
import { parseIndex, parseSessionPage, parseYearPage, type SessionLink } from "./sessions.ts";
import { GUNMA_HOST, GUNMA_INDEX_URL, GUNMA_INTERVAL_MS, GUNMA_ROSTER_URL } from "./site.ts";
import { UNKNOWN_CELL } from "../yamanashi/votes-pdf.ts";
import { parseVotePdf } from "./votes-pdf.ts";

/**
 * 群馬県議会の取得部。名簿 → 年の一覧 → 年のページ → 新しいほうから N 会期のページ → 賛否 PDF。
 *
 * 読める PDF が無い会期も N に数える。数えないと、その分だけ古い会期へ下りて選挙の境を越える。
 * 使えない PDF（議決日が無い、別の会期のもの）は `unreadableSources` に URL と理由を残して先へ進む。
 */
export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface GunmaRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  unreadableSources: NonNullable<LocalAssemblyMeta["unreadableSources"]>;
}

export async function runGunma(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<GunmaRun> {
  const { fetchedAt, log = () => {} } = opts;
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(GUNMA_HOST, GUNMA_INTERVAL_MS);
  const roster = parseRoster(await f.text(GUNMA_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf})`);

  const run: GunmaRun = {
    roster,
    rollCalls: [],
    sessions: [],
    sources: [
      { name: "群馬県議会 議員一覧（選挙区別）", url: GUNMA_ROSTER_URL, fetchedAt },
      { name: "群馬県議会 提出議案・賛否の状況", url: GUNMA_INDEX_URL, fetchedAt },
    ],
    unreadableSources: [],
  };
  for (const session of await newestSessions(f, opts.sessions, log)) {
    const { sessionId, sessionLabel, pageUrls } = session;
    const found: LocalRollCall[] = [];
    const pdfUrls: string[] = [];
    for (const url of await pdfUrlsOf(f, session)) {
      try {
        const rollCalls = toLocalRollCalls(await parseVotePdf(await f.bytes(url)), url, roster.members, session);
        found.push(...rollCalls);
        pdfUrls.push(url);
        run.sources.push({ name: `群馬県議会 ${sessionLabel} 議決結果（${rollCalls[0].kind}、${rollCalls[0].date} 議決分）`, url, fetchedAt });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        run.unreadableSources.push({ url, reason, sessionLabel });
        log(`  ${sessionLabel}: 使えない PDF（${reason}）: ${url}`);
      }
    }
    if (found.length === 0) { log(`  ${sessionLabel}: 使える賛否 PDF が無い（飛ばす）`); continue; }
    const early = found.find((rc) => rc.date < roster.termStart);
    if (early) throw new Error(`${early.id}: いまの議員の任期（${roster.termStart} から）より前の採決に、いまの名簿は当てられない`);
    const unknownCells = found.flatMap((rc) => rc.votes).filter((v) => v.value.raw === UNKNOWN_CELL).length;
    run.rollCalls.push(...found);
    run.sessions.push({ sessionId, sessionLabel, sourceUrl: pageUrls[0], pdfUrl: pdfUrls[0], pdfUrls, rollcalls: found.length, unknownCells });
    log(`  ${sessionLabel}: ${found.length} roll calls, unknown cells ${unknownCells} (${pdfUrls.length} PDFs)`);
  }
  // 別の会期のページに誤って貼られた PDF（令和8年第1回のページの 680222.pdf）は、正しい会期で読めていれば「読めなかった」ではない
  const read = new Set(run.sources.map((s) => s.url));
  run.unreadableSources = run.unreadableSources.filter((u) => !read.has(u.url));
  if (run.rollCalls.length === 0) throw new Error("no roll calls read from any session");
  return run;
}

async function newestSessions(f: Fetcher, wanted: number, log: (line: string) => void): Promise<SessionLink[]> {
  const found: SessionLink[] = [];
  const tally = new SessionTally();
  for (const year of parseIndex(await f.text(GUNMA_INDEX_URL))) {
    if (found.length >= wanted) break;
    found.push(...parseYearPage(await f.text(year.url), year, tally));
  }
  log(`session index: ${tally.line()}`);
  return found.slice(0, wanted);
}

async function pdfUrlsOf(f: Fetcher, session: SessionLink): Promise<string[]> {
  const urls: string[] = [];
  for (const pageUrl of session.pageUrls) urls.push(...parseSessionPage(await f.text(pageUrl), pageUrl, session));
  return [...new Set(urls)];
}
