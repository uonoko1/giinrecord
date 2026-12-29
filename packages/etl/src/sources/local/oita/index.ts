import type { LocalAssemblyMeta, LocalRollCall } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { UNKNOWN_CELL } from "../yamanashi/votes-pdf.ts";
import { OITA_HOST, OITA_INDEX_URL, OITA_PAST_INDEX_URL, OITA_ROSTER_URL } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseIndex, parseSessionPage } from "./sessions.ts";
import { parseVotePdf } from "./votes-pdf.ts";
import { toLocalRollCalls } from "./rollcalls.ts";

/**
 * 大分県議会の取得部。名簿 → 会期の一覧 2 ページ → 新しいほうから N 会期のページ → 賛否一覧表の PDF。
 *
 * PDF がまだ無い会期（会期中）も N に数える。数えないと、その分だけ古い会期へ下りて選挙の境を越える。
 * 読めない PDF は `unreadableSources` に URL と理由を残して先へ進む。
 */
export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface OitaRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  unreadableSources: NonNullable<LocalAssemblyMeta["unreadableSources"]>;
}

export async function runOita(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<OitaRun> {
  const { fetchedAt, log = () => {} } = opts;
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(OITA_HOST);
  const roster = parseRoster(await f.text(OITA_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf})`);
  const tally = new SessionTally();
  const index = parseIndex(await f.text(OITA_INDEX_URL), await f.text(OITA_PAST_INDEX_URL), tally);
  log(`session index: ${tally.line()}`);

  const rollCalls: LocalRollCall[] = [];
  const sessions: OitaRun["sessions"] = [];
  const unreadableSources: OitaRun["unreadableSources"] = [];
  const sources: OitaRun["sources"] = [
    { name: "大分県議会 選挙区別名簿", url: OITA_ROSTER_URL, fetchedAt },
    { name: "大分県議会 提出議案と議決結果", url: OITA_INDEX_URL, fetchedAt },
    { name: "大分県議会 提出議案と議決結果（過去の情報）", url: OITA_PAST_INDEX_URL, fetchedAt },
  ];
  for (const session of index.slice(0, opts.sessions)) {
    const { sessionId, sessionLabel, sessionUrl } = session;
    const pdfUrls: string[] = [];
    const found: LocalRollCall[] = [];
    for (const link of parseSessionPage(await f.text(sessionUrl), session)) {
      try {
        found.push(...toLocalRollCalls(await parseVotePdf(await f.bytes(link.url)), link, roster.members, session));
        pdfUrls.push(link.url);
        sources.push({ name: `大分県議会 ${sessionLabel} 議案等賛否一覧表（${link.month}月${link.day}日分）`, url: link.url, fetchedAt });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        unreadableSources.push({ url: link.url, reason, sessionLabel });
        log(`  ${sessionLabel}: 読めない PDF（${reason}）: ${link.url}`);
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
