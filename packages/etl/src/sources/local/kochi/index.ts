/**
 * 高知県議会 ETL の取得部（Issue #220）。名簿（会派別）→「議員別賛否の状況」index → 会期ごとの「議決結果一覧」PDF。
 * 奈良・三重と違って会期ごとの中間ページは無い。index の新しい順に N 会期読む。
 */
import type { LocalAssemblyMeta, LocalRollCall, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { PoliteFetcher } from "../polite-fetch.ts";
import { SessionTally } from "../session-tally.ts";
import { KOCHI_HOST, KOCHI_ROSTER_URL } from "./site.ts";
import { parseRoster, type Roster } from "./roster.ts";
import { parseSessionIndex, DECISION_URL } from "./sessions.ts";
import { parseVotePdf } from "./votes-pdf.ts";
import { toLocalRollCalls } from "./rollcalls.ts";

export interface Fetcher {
  text(url: string): Promise<string>;
  bytes(url: string): Promise<Buffer>;
}

export interface KochiRun {
  roster: Roster;
  rollCalls: LocalRollCall[];
  unmatched: LocalUnmatchedName[];
  sessions: LocalAssemblyMeta["sessions"];
  sources: LocalAssemblyMeta["sources"];
  /** ログ用 */
  summary: { sessionId: string; sessionLabel: string; members: number; rows: number; unknownCells: number; pdfUrl: string }[];
}

export async function runKochi(opts: { sessions: number; fetchedAt: string; fetcher?: Fetcher; log?: (line: string) => void }): Promise<KochiRun> {
  const log = opts.log ?? (() => {});
  const f: Fetcher = opts.fetcher ?? new PoliteFetcher(KOCHI_HOST);
  const source = (name: string, url: string) => ({ name, url, fetchedAt: opts.fetchedAt });

  const roster = parseRoster(await f.text(KOCHI_ROSTER_URL));
  log(`roster: ${roster.members.length} members (as of ${roster.asOf})`);

  const indexTally = new SessionTally();
  const index = parseSessionIndex(await f.text(DECISION_URL), DECISION_URL, indexTally);
  log(`session index: ${indexTally.line()}`);
  const targets = index.slice(0, opts.sessions);
  if (targets.length === 0) throw new Error("no session with a 議決結果一覧 PDF found");
  log(`sessions: ${targets.map((t) => `${t.sessionId}（${t.sessionLabel}）`).join(" / ")}`);

  const rollCalls: LocalRollCall[] = [];
  const unmatched = new Map<string, LocalUnmatchedName>();
  const sessions: KochiRun["sessions"] = [];
  const sources: KochiRun["sources"] = [
    source("高知県議会 議員名簿（会派別）", KOCHI_ROSTER_URL),
    source("高知県議会 議員別賛否の状況", DECISION_URL),
  ];
  const summary: KochiRun["summary"] = [];
  for (const { sessionId, sessionLabel, pdfUrl } of targets) {
    const pdf = await parseVotePdf(await f.bytes(pdfUrl));
    const converted = toLocalRollCalls([{ pdf, pdfUrl }], roster.members, { sessionId, sessionLabel });
    rollCalls.push(...converted.rollCalls);
    for (const u of converted.unmatched) {
      const key = `${u.nameText}\t${u.group}`;
      const cur = unmatched.get(key) ?? { nameText: u.nameText, group: u.group, rollCallIds: [], ...(u.candidates ? { candidates: u.candidates } : {}) };
      cur.rollCallIds.push(...u.rollCallIds);
      unmatched.set(key, cur);
    }
    const rows = converted.rollCalls.length;
    const { unknownCells } = pdf;
    const members = pdf.members.length;
    sessions.push({ sessionId, sessionLabel, sourceUrl: pdfUrl, pdfUrl, pdfUrls: [pdfUrl], rollcalls: rows, unknownCells });
    sources.push(source(`高知県議会 ${sessionLabel}議決結果一覧`, pdfUrl));
    summary.push({ sessionId, sessionLabel, members, rows, unknownCells, pdfUrl });
    log(`  ${sessionLabel}: ${rows} roll calls × ${members} members, unknown cells ${unknownCells}, unmatched names ${converted.unmatched.length} (${pdfUrl})`);
  }
  return { roster, rollCalls, unmatched: [...unmatched.values()], sessions, sources, summary };
}
