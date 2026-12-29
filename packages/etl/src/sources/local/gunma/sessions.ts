import { parse, type HTMLElement } from "node-html-parser";
import type { SessionTally } from "../session-tally.ts";
import { cleanText, GUNMA_INDEX_URL, resolveGunmaUrl, warekiYear } from "./site.ts";

/**
 * 「提出議案・賛否の状況」→ 年のページ → 会期のページ → 賛否 PDF。
 * 1 つの会期が、知事提出議案と議員・委員会提出議案、前期と後期で、2〜4 ページに分かれる。
 */
export interface SessionName {
  year: number;
  /** 第 N 回。定例会と臨時会で別に数える */
  round: number;
  sessionKind: string;
}

export interface SessionLink extends SessionName {
  /** `2026-teirei-3` / `2023-rinji-1` */
  sessionId: string;
  /** 「令和8年第3回定例会」 */
  sessionLabel: string;
  /** 賛否 PDF の載るページ。年のページに並ぶ順 */
  pageUrls: string[];
}

export interface YearLink {
  year: number;
  url: string;
}

/** 第 3 回定例会は「前期」「後期」に分けて書かれるが、同じ 1 つの会期 */
const SESSION_NAME = /^令和(元|\d+)年第(\d+)回(?:前期|後期)?(定例会|臨時会)/;
const YEAR = /^令和(元|\d+)年$/;

/** 数字を半角にそろえ、空白と、リンクに混ざる幅 0 の空白（U+200B）を除く */
export const compact = (text: string): string => cleanText(text).normalize("NFKC").replace(/[\s\u200b]+/g, "");

/** 「令和８年第３回前期定例会…」で始まる文字列 → 年・回・種別。会期の名前でなければ undefined */
export function parseSessionName(text: string): SessionName | undefined {
  const m = compact(text).match(SESSION_NAME);
  return m ? { year: warekiYear("令和", m[1]), round: Number(m[2]), sessionKind: m[3] } : undefined;
}

export const sameSession = (a: SessionName, b: SessionName): boolean => a.year === b.year && a.round === b.round && a.sessionKind === b.sessionKind;

export const labelOf = (s: SessionName): string => `令和${s.year === 2019 ? "元" : s.year - 2018}年第${s.round}回${s.sessionKind}`;

function contents(html: string, url: string): HTMLElement {
  const main = parse(html).querySelector("#main_body");
  if (!main) throw new Error(`${url}: 本文（#main_body）が無い`);
  return main;
}

/** 令和の年のページ。新しい順 */
export function parseIndex(html: string): YearLink[] {
  const years = contents(html, GUNMA_INDEX_URL).querySelectorAll("a").flatMap((a) => {
    const m = compact(a.text).match(YEAR);
    return m ? [{ year: warekiYear("令和", m[1]), url: resolveGunmaUrl(a.getAttribute("href") ?? "", GUNMA_INDEX_URL) }] : [];
  });
  if (years.length === 0) throw new Error(`${GUNMA_INDEX_URL}: 年のページへのリンクが無い`);
  return years.sort((a, b) => b.year - a.year);
}

/**
 * 年のページ → 会期。ページに並ぶ順（新しい順）のまま返す。
 * 臨時会がどの定例会の間に開かれたかは、この並びにしか現れない。並びが崩れると選挙の前の会期が混ざりうるので、
 * 定例会の回が降順でなければ止める。
 */
export function parseYearPage(html: string, { year, url }: YearLink, tally?: SessionTally): SessionLink[] {
  const sessions = new Map<string, SessionLink>();
  for (const a of contents(html, url).querySelectorAll("a")) {
    const name = parseSessionName(a.text);
    if (!name) { tally?.drop(cleanText(a.text), "not-a-session"); continue; }
    if (name.year !== year) throw new Error(`${url}: ${year}年のページに「${cleanText(a.text)}」がある`);
    const sessionId = `${year}-${name.sessionKind === "定例会" ? "teirei" : "rinji"}-${name.round}`;
    const session = sessions.get(sessionId) ?? { ...name, sessionId, sessionLabel: labelOf(name), pageUrls: [] };
    session.pageUrls.push(resolveGunmaUrl(a.getAttribute("href") ?? "", url));
    sessions.set(sessionId, session);
    tally?.take();
  }
  const listed = [...sessions.values()];
  const rounds = listed.filter((s) => s.sessionKind === "定例会").map((s) => s.round);
  if (rounds.some((r, i) => i > 0 && rounds[i - 1] <= r)) throw new Error(`${url}: 定例会が新しい順に並んでいない（第 ${rounds.join("・")} 回）`);
  return listed;
}

/** 会期のページ → PDF の URL（無ければ空）。ページの見出しが会期と違えば例外 */
export function parseSessionPage(html: string, url: string, session: SessionLink): string[] {
  const main = contents(html, url);
  const heading = main.querySelector("h1")?.text ?? "";
  const name = parseSessionName(heading);
  if (!name || !sameSession(name, session)) throw new Error(`${url}: 見出し「${cleanText(heading)}」が「${session.sessionLabel}」と違う`);
  const urls = main.querySelectorAll("a").map((a) => a.getAttribute("href") ?? "").filter((href) => /\.pdf$/i.test(href)).map((href) => resolveGunmaUrl(href, url));
  return [...new Set(urls)];
}
