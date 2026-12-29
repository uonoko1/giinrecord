import type { LocalAssemblyMeta, LocalRollCall } from "@seiji-kiroku/shared";
import type { Fetcher } from "../okinawa/index.ts";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { toLocalRollCalls, type PdfSource } from "./rollcalls.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseIndex, parseSessionPage, type SessionLink } from "./sessions.ts";
import { KUMAMOTO_HOST, KUMAMOTO_INDEX_URL, KUMAMOTO_ROSTER_URL } from "./site.ts";
import { parseVotePdf, UNKNOWN_CELL } from "./votes-pdf.ts";

/**
 * 熊本県議会 ETL の取得部（#781）。名簿 → 会期の一覧 → 新しいほうから N 会期のページ → 賛否 PDF（1 会期に 1〜2 本）。
 *
 * PDF がまだ無い会期も N に数える。数えないと、その分だけ任期より前の会期に踏み込む。
 * 読めない PDF と、表題が会期と食い違う PDF は、会期ごと落とさずに `unreadableSources` に URL と理由を残す。
 */
export interface KumamotoRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  unreadableSources: NonNullable<LocalAssemblyMeta["unreadableSources"]>;
}

interface RunOptions {
  sessions: number;
  fetchedAt: string;
  fetcher?: Fetcher;
  log?: (line: string) => void;
}

export async function runKumamoto({ sessions: wanted, fetchedAt, fetcher, log = () => {} }: RunOptions): Promise<KumamotoRun> {
  const f = fetcher ?? new PoliteFetcher(KUMAMOTO_HOST);
  const roster = parseRoster(await f.text(KUMAMOTO_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf})`);
  const tally = new SessionTally();
  const index = parseIndex(await f.text(KUMAMOTO_INDEX_URL), tally);
  log(`session index: ${tally.line()}`);

  const run: KumamotoRun = {
    roster,
    rollCalls: [],
    sessions: [],
    sources: [
      { name: "熊本県議会 全議員名簿（会派別）", url: KUMAMOTO_ROSTER_URL, fetchedAt },
      { name: "熊本県議会 採決結果等", url: KUMAMOTO_INDEX_URL, fetchedAt },
    ],
    unreadableSources: [],
  };
  for (const session of index.slice(0, wanted)) {
    const { sessionId, sessionLabel, sessionUrl } = session;
    const pdfs = await readPdfs(f, session, run.unreadableSources, log);
    if (pdfs.length === 0) {
      log(`  ${sessionLabel}: 読める賛否 PDF が無い（飛ばす）`);
      continue;
    }
    const rollCalls = toLocalRollCalls(pdfs, roster.members, session);
    const unknownCells = rollCalls.flatMap((rc) => rc.votes).filter((v) => v.value.raw === UNKNOWN_CELL).length;
    const pdfUrls = pdfs.map((p) => p.url);
    run.rollCalls.push(...rollCalls);
    run.sessions.push({ sessionId, sessionLabel, sourceUrl: sessionUrl, pdfUrl: pdfUrls[0], pdfUrls, rollcalls: rollCalls.length, unknownCells });
    run.sources.push(...pdfUrls.map((url) => ({ name: `熊本県議会 ${sessionLabel} 議案等の採決結果表`, url, fetchedAt })));
    log(`  ${sessionLabel}: ${rollCalls.length} roll calls, unknown cells ${unknownCells} (${pdfUrls.length} PDFs)`);
  }
  if (run.rollCalls.length === 0) throw new Error("no roll calls read from any session");
  return run;
}

async function readPdfs(f: Fetcher, session: SessionLink, unreadable: KumamotoRun["unreadableSources"], log: (line: string) => void): Promise<PdfSource[]> {
  const pdfs: PdfSource[] = [];
  for (const url of parseSessionPage(await f.text(session.sessionUrl), session)) {
    try {
      const pdf = await parseVotePdf(await f.bytes(url));
      const { year, month, kind } = pdf.session;
      if (year !== session.year || month !== session.month || kind !== session.kind) {
        throw new Error(`PDF の表題（${year}年${month}月${kind}）が会期「${session.sessionLabel}」と違う`);
      }
      pdfs.push({ url, pdf });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      unreadable.push({ url, sessionLabel: session.sessionLabel, reason });
      log(`  ${session.sessionLabel}: 読めない PDF（${reason}）: ${url}`);
    }
  }
  return pdfs;
}
