import type { LocalAssemblyMeta, LocalRollCall } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { YAMANASHI_DISTRICT_URL, YAMANASHI_HOST, YAMANASHI_INDEX_URL, YAMANASHI_ROSTER_URL } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseIndex, parseSessionPage } from "./sessions.ts";
import { parseVotePdf, UNKNOWN_CELL } from "./votes-pdf.ts";
import { toLocalRollCalls } from "./rollcalls.ts";

/**
 * 山梨県議会の取得部。名簿 2 ページ → 会期の一覧 → 新しいほうから N 会期のページ → 賛否 PDF。
 *
 * PDF がまだ無い会期（会期中）も N に数える。数えないと、その分だけ古い会期へ下りて選挙の境を越える。
 * 読めない PDF は `unreadableSources` に URL と理由を残して先へ進む。
 */
export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface YamanashiRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  unreadableSources: NonNullable<LocalAssemblyMeta["unreadableSources"]>;
}

export async function runYamanashi(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<YamanashiRun> {
  const { fetchedAt, log = () => {} } = opts;
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(YAMANASHI_HOST);
  const roster = parseRoster(await f.text(YAMANASHI_ROSTER_URL), await f.text(YAMANASHI_DISTRICT_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf})`);
  const tally = new SessionTally();
  const index = parseIndex(await f.text(YAMANASHI_INDEX_URL), YAMANASHI_INDEX_URL, tally);
  log(`session index: ${tally.line()}`);

  const rollCalls: LocalRollCall[] = [];
  const sessions: YamanashiRun["sessions"] = [];
  const unreadableSources: YamanashiRun["unreadableSources"] = [];
  const sources: YamanashiRun["sources"] = [
    { name: "山梨県議会 会派別名簿", url: YAMANASHI_ROSTER_URL, fetchedAt },
    { name: "山梨県議会 選挙区別議員一覧", url: YAMANASHI_DISTRICT_URL, fetchedAt },
    { name: "山梨県議会 定例会・臨時会の内容", url: YAMANASHI_INDEX_URL, fetchedAt },
  ];
  for (const session of index.slice(0, opts.sessions)) {
    const { sessionId, sessionLabel, sessionUrl } = session;
    const pdfUrls: string[] = [];
    const found: LocalRollCall[] = [];
    for (const url of parseSessionPage(await f.text(sessionUrl), session)) {
      try {
        found.push(...toLocalRollCalls(await parseVotePdf(await f.bytes(url)), url, roster.members, session));
        pdfUrls.push(url);
        sources.push({ name: `山梨県議会 ${sessionLabel} 議案に対する賛否一覧`, url, fetchedAt });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        unreadableSources.push({ url, reason, sessionLabel });
        log(`  ${sessionLabel}: 読めない PDF（${reason}）: ${url}`);
      }
    }
    if (pdfUrls.length === 0) { log(`  ${sessionLabel}: 読める賛否 PDF が無い（飛ばす）`); continue; }
    const unknownCells = found.flatMap((rc) => rc.votes).filter((v) => v.value.raw === UNKNOWN_CELL).length;
    rollCalls.push(...found);
    sessions.push({ sessionId, sessionLabel, sourceUrl: sessionUrl, pdfUrl: pdfUrls[0], pdfUrls, rollcalls: found.length, unknownCells });
    log(`  ${sessionLabel}: ${found.length} roll calls, unknown cells ${unknownCells} (${pdfUrls.length} PDFs)`);
  }
  if (rollCalls.length === 0) throw new Error("no roll calls read from any session");
  return { roster, rollCalls, sessions, sources, unreadableSources };
}
