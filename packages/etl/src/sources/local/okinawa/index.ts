import type { LocalAssemblyMeta, LocalRollCall } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { toLocalRollCalls, type PdfSource } from "./rollcalls.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseIndex, parseSessionPage, parseYearPage, type SessionLink, type VoteLink } from "./sessions.ts";
import { OKINAWA_HOST, OKINAWA_INDEX_URL, OKINAWA_ROSTER_URL } from "./site.ts";
import { parseVotePdf, UNKNOWN_CELL } from "./votes-pdf.ts";

/**
 * 沖縄県議会 ETL の取得部（#774）。名簿 → 議会情報 → 年 → 会期 → 賛否 PDF（1 会期に 1〜8 本）。
 *
 * 読めない PDF と、表題が会期と食い違う PDF は、会期ごと落とさずに `unreadableSources` に URL と理由を残す。
 */
export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

type Unreadable = NonNullable<LocalAssemblyMeta["unreadableSources"]>;

export interface OkinawaRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  unreadableSources: Unreadable;
}

interface RunOptions {
  sessions: number;
  fetchedAt: string;
  fetcher?: Fetcher;
  log?: (line: string) => void;
}

export async function runOkinawa({ sessions: wanted, fetchedAt, fetcher, log = () => {} }: RunOptions): Promise<OkinawaRun> {
  const f = fetcher ?? new PoliteFetcher(OKINAWA_HOST);
  const roster = parseRoster(await f.text(OKINAWA_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf})`);

  const run: OkinawaRun = {
    roster,
    rollCalls: [],
    sessions: [],
    sources: [
      { name: "沖縄県議会 議員名一覧（五十音順）", url: OKINAWA_ROSTER_URL, fetchedAt },
      { name: "沖縄県議会 議会情報", url: OKINAWA_INDEX_URL, fetchedAt },
    ],
    unreadableSources: [],
  };
  for (const { session, links } of await newestSessions(f, wanted, log)) {
    const pdfs = await readPdfs(f, session, links, run.unreadableSources, log);
    if (pdfs.length === 0) continue;
    const rollCalls = toLocalRollCalls(pdfs, roster.members, session);
    const unknownCells = rollCalls.flatMap((rc) => rc.votes).filter((v) => v.value.raw === UNKNOWN_CELL).length;
    const pdfUrls = pdfs.map((p) => p.link.url);
    run.rollCalls.push(...rollCalls);
    run.sessions.push({
      sessionId: session.sessionId, sessionLabel: session.sessionLabel, sourceUrl: session.sessionUrl,
      pdfUrl: pdfUrls[0], pdfUrls, rollcalls: rollCalls.length, unknownCells,
    });
    run.sources.push(...pdfUrls.map((url) => ({ name: `沖縄県議会 ${session.sessionLabel} 議案等に対する議員の賛否の状況`, url, fetchedAt })));
    log(`  ${session.sessionLabel}: ${rollCalls.length} roll calls, unknown cells ${unknownCells}`);
  }
  if (run.rollCalls.length === 0) throw new Error("no roll calls read from any session");
  return run;
}

/**
 * 賛否 PDF のある会期を新しい順に `wanted` 個。PDF が読めない会期も 1 個に数える
 * （数えないと、読めない会期の分だけ任期より前の会期に踏み込む）。
 */
async function newestSessions(f: Fetcher, wanted: number, log: (line: string) => void): Promise<{ session: SessionLink; links: VoteLink[] }[]> {
  const found: { session: SessionLink; links: VoteLink[] }[] = [];
  const tally = new SessionTally();
  for (const yearUrl of parseIndex(await f.text(OKINAWA_INDEX_URL))) {
    for (const session of parseYearPage(await f.text(yearUrl), yearUrl, tally)) {
      if (found.length === wanted) break;
      const links = parseSessionPage(await f.text(session.sessionUrl), session.sessionUrl);
      if (links.length === 0) log(`  ${session.sessionLabel}: 賛否 PDF が無い（飛ばす）`);
      else found.push({ session, links });
    }
    if (found.length === wanted) break;
  }
  log(`session index: ${tally.line()}`);
  return found;
}

async function readPdfs(f: Fetcher, session: SessionLink, links: readonly VoteLink[], unreadable: Unreadable, log: (line: string) => void): Promise<PdfSource[]> {
  const pdfs: PdfSource[] = [];
  for (const link of links) {
    try {
      const pdf = await parseVotePdf(await f.bytes(link.url));
      if (pdf.sessionKey !== session.key) throw new Error(`PDF の表題「${pdf.headingText}」が会期「${session.sessionLabel}」と食い違う`);
      for (const row of pdf.withoutVote) log(`  ${session.sessionLabel}: 採決の無い行を出さない（${row.number} ${row.title} ${row.remarks}）`);
      pdfs.push({ link, pdf });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      unreadable.push({ url: link.url, sessionLabel: session.sessionLabel, reason });
      log(`  ${session.sessionLabel}: 読めない PDF（${reason}）: ${link.url}`);
    }
  }
  return pdfs;
}
