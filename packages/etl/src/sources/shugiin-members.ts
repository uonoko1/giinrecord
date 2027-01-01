import { createHash } from "node:crypto";
import { parse } from "node-html-parser";
import iconv from "iconv-lite";
import type { Member, MemberTerm } from "@seiji-kiroku/shared";
import { fetchText } from "../fetch.ts";
import type { UnmatchedGroup } from "./sangiin-members.ts";
import { isKnownShugiinGroup, type OfficialGroupNames, resolveShugiinGroup } from "./shugiin-groups.ts";

/**
 * 衆議院の議員一覧（50音順 10 ページ、Shift_JIS）。参院と違い回次ごとのアーカイブが無く、常に「現在」の名簿 1 つしか無い。
 *
 * プロフィール URL の連番（profile/NNN.html）は総選挙ごとに振り直されるので ID に使えない
 * （逢沢一郎: 2024-05 は 011、2026-02 は 001。Wayback Machine で確認）。
 * 初当選回はプロフィールの自由記述にしか無く、465 ページを毎回取ることになるので使わない。
 */
const BASE = "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu";

export const ROSTER_PAGES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export const memberListUrl = (page: number) => `${BASE}/${page}giin.htm`;

/** フィクスチャは Shift_JIS の生バイトのまま保存してある。 */
export function decodeRosterPage(bytes: Buffer): string {
  return iconv.decode(bytes, "Shift_JIS");
}

/**
 * 検査だけが使う。これが無いと「10 ページ取れている」を誰も検査できない。
 * `ROSTER_PAGES` を固定しても、取得ループに `if (page >= 5) break;` を入れた形は etl の全テストを通った（2026-09-27 実測）。
 * 取り漏れると、わ行の議員が「辞職した」と区別がつかないまま消える（#1037）。
 */
let fetchTextForTest: typeof fetchText | undefined;
export function setFetchTextForTest(f: typeof fetchText | undefined): void { fetchTextForTest = f; }

export async function fetchShugiinMembers(session: number): Promise<{ members: Member[]; asOf?: string }> {
  const members: Member[] = [];
  let asOf: string | undefined;
  const get = fetchTextForTest ?? fetchText;
  for (const page of ROSTER_PAGES) {
    const url = memberListUrl(page);
    // session を渡さない（#294）。URL に回次が無く常に「現在」を返すので、作り直しのキャッシュでも毎回取る。
    const html = await get(url, "shift_jis", { noCache: true });
    if (!/<\/html>\s*$/i.test(html)) throw new Error(`truncated page (no closing </html>): ${url}`);
    asOf ??= parseAsOf(html);
    members.push(...parseShugiinMemberList(html, url, session));
  }
  assertUniqueIds(members);
  return { members, asOf };
}

const ERA: Record<string, number> = { 令和: 2018, 平成: 1988 };

export function parseAsOf(html: string): string | undefined {
  const m = html.match(/(令和|平成)\s*(元|\d+)年\s*(\d{1,2})月\s*(\d{1,2})日現在/);
  if (!m) return undefined;
  const y = ERA[m[1]] + (m[2] === "元" ? 1 : +m[2]);
  return `${y}-${m[3].padStart(2, "0")}-${m[4].padStart(2, "0")}`;
}

/**
 * 名簿に安定したキーが無いので氏名とかなから作る。落選から返り咲いても同じ ID になるが、改姓・表記変更では変わる。
 * "h_" は参院の "m_" と衝突させないための接頭辞。
 */
export function memberIdFromName(name: string, kana: string): string {
  const key = `${stripSpaces(name)}\t${stripSpaces(kana)}`;
  return `h_${createHash("sha1").update(key).digest("hex").slice(0, 10)}`;
}

export function parseShugiinMemberList(html: string, sourceUrl: string, session: number): Member[] {
  const out: Member[] = [];
  for (const tr of parse(html).querySelectorAll("tr")) {
    // 名簿の表は外側の表に入れ子で、外側の tr も内側の a にマッチする。
    const tds = tr.querySelectorAll("td").filter((td) => td.parentNode === tr);
    const a = tds[0]?.querySelector("a[href]");
    if (!a || !/itdb_giinprof\.nsf\/html\/profile\//.test(a.getAttribute("href") ?? "")) continue;
    const cells = tds.map((td) => normalize(td.text));
    if (cells.length < 5) continue;
    const name = normalize(a.text).replace(/君$/, "");
    const kana = cells[1];
    const term: MemberTerm = {
      house: "shugiin", group: resolveShugiinGroup(cells[2]), district: cells[3], from: "", sessionFrom: session,
      ...parseTimesElected(cells[4]),
    };
    out.push({ id: memberIdFromName(name, kana), name, kana, house: "shugiin", terms: [term], sourceUrl });
  }
  // 読み落とした行は「名簿から外れた人」と区別がつかない（#1045）
  const links = html.match(/itdb_giinprof\.nsf\/html\/profile\//g)?.length ?? 0;
  if (links !== out.length) throw new Error(`parsed ${out.length} members but found ${links} profile links in ${sourceUrl}: page layout may have changed`);
  // 空の index.json を黙って書かない
  if (out.length === 0) throw new Error(`no members parsed from ${sourceUrl} (session ${session}): page layout may have changed`);
  assertUniqueIds(out);
  return out;
}

/** 「1（参2）」の参院の回数は推定せず、原文で残す。 */
export function parseTimesElected(cell: string): { timesElected?: number; timesElectedText?: string } {
  const m = cell.match(/^(\d+)(.*)$/);
  if (!m) return cell ? { timesElectedText: cell } : {};
  return m[2] ? { timesElected: +m[1], timesElectedText: cell } : { timesElected: +m[1] };
}

/** data/unmatched-groups.json に参院分と並べて出す。 */
export function unmatchedShugiinGroups(members: readonly Member[], official?: OfficialGroupNames): UnmatchedGroup[] {
  const byGroup = new Map<string, UnmatchedGroup>();
  for (const m of members) {
    for (const t of m.terms) {
      if (t.house !== "shugiin" || isKnownShugiinGroup(t.group, official)) continue;
      const entry = byGroup.get(t.group) ?? { group: t.group, memberIds: [], sourceUrl: m.sourceUrl };
      if (!entry.memberIds.includes(m.id)) entry.memberIds.push(m.id);
      byGroup.set(t.group, entry);
    }
  }
  return [...byGroup.values()];
}

function assertUniqueIds(members: readonly Member[]): void {
  const seen = new Set<string>();
  for (const { id, name } of members) {
    if (seen.has(id)) throw new Error(`duplicate member id: ${id} (${name})`);
    seen.add(id);
  }
}

const normalize = (s: string) => s.replace(/[\s　 ]+/g, " ").trim();
const stripSpaces = (s: string) => s.replace(/[\s　 ]+/g, "");
