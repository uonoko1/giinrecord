import { parse, type HTMLElement } from "node-html-parser";
import type { SessionTally } from "../session-tally.ts";
import { cleanText, OITA_INDEX_URL, OITA_PAST_INDEX_URL, resolveOitaUrl, warekiYear } from "./site.ts";

/**
 * 会期の一覧と、会期ごとのページ。
 * 会期ページの URL には規則が無い（`teishutugiantokextuka5-2` `teisyutugiantokextuka` `r4-1-gianichiran` …）ので、一覧のリンクから拾う。
 * 直近の会期だけの一覧と、前の年までの表の 2 ページに分かれている。
 */
export interface SessionName {
  year: number;
  /** 第 N 回。定例会と臨時会で別に数える */
  round: number;
  kind: string;
}

export interface SessionLink extends SessionName {
  /** `2026-teirei-4` / `2023-rinji-1` */
  sessionId: string;
  /** 「令和8年第4回定例会」。原文は全角と半角の数字が混ざるので半角にそろえる */
  sessionLabel: string;
  sessionUrl: string;
}

/** 会期ページに並ぶ賛否一覧表 1 本。議決日ごとに分かれ、1 会期に 1〜3 本ある */
export interface VotePdfLink {
  url: string;
  /** リンクの文言の「（１２月１１日分）」 */
  month: number;
  day: number;
}

const SESSION_NAME = /^(令和|平成)(元|\d+)年第(\d+)回(定例会|臨時会)/;
const VOTE_LINK = /賛否一覧表\((\d+)月(\d+)日分\)/;

const compact = (text: string): string => cleanText(text).normalize("NFKC").replace(/\s+/g, "");

/** 「令和８年第４回定例会（…）」で始まる文字列 → 年・回・種別。会期の名前でなければ undefined */
export function parseSessionName(text: string): SessionName | undefined {
  const m = compact(text).match(SESSION_NAME);
  return m ? { year: warekiYear(m[1], m[2]), round: Number(m[3]), kind: m[4] } : undefined;
}

export const sameSession = (a: SessionName, b: SessionName): boolean => a.year === b.year && a.round === b.round && a.kind === b.kind;

function contents(html: string, url: string): HTMLElement {
  const main = parse(html).querySelector("#main_a");
  if (!main) throw new Error(`${url}: 本文（#main_a）が無い`);
  return main;
}

/** 表の 1 行は、年・定例会の第 1〜4 回・臨時会。リンクの文言は「第１回」だけなので、年と列から会期の名前を組む */
function pastLinks(html: string): { text: string; href: string }[] {
  return contents(html, OITA_PAST_INDEX_URL).querySelectorAll("tr").flatMap((tr) => {
    const [year, ...cells] = tr.querySelectorAll("td");
    return cells.flatMap((td, c) => td.querySelectorAll("a").map((a) => ({ text: `${year.text}${a.text}${c < 4 ? "定例会" : "臨時会"}`, href: a.getAttribute("href") ?? "" })));
  });
}

/**
 * 年の中の並び。一覧に日付は無い。選挙の年の臨時会は、第 1 回定例会（2〜3 月）と第 2 回定例会（6 月）の間の 5 月に開かれる。
 * 任期の最初の会期なので、第 1 回定例会（選挙の前）より新しい側に置く。
 */
const order = (s: SessionName): number => s.year * 10 + (s.kind === "臨時会" ? 1.5 : s.round);

/** 新しい順 */
export function parseIndex(recentHtml: string, pastHtml: string, tally?: SessionTally): SessionLink[] {
  const recent = contents(recentHtml, OITA_INDEX_URL).querySelectorAll(".article_title a").map((a) => ({ text: a.text, href: a.getAttribute("href") ?? "" }));
  const sessions = new Map<string, SessionLink>();
  for (const { text, href } of [...recent, ...pastLinks(pastHtml)]) {
    const name = parseSessionName(text);
    if (!name) { tally?.drop(cleanText(text), "not-a-session"); continue; }
    const sessionId = `${name.year}-${name.kind === "定例会" ? "teirei" : "rinji"}-${name.round}`;
    const sessionUrl = resolveOitaUrl(href, OITA_INDEX_URL);
    const listed = sessions.get(sessionId);
    if (listed && listed.sessionUrl !== sessionUrl) throw new Error(`会期 ${sessionId} の URL が 2 通りある（${listed.sessionUrl} / ${sessionUrl}）`);
    if (listed) { tally?.drop(cleanText(text), "not-a-candidate"); continue; }
    sessions.set(sessionId, { ...name, sessionId, sessionLabel: compact(text).match(SESSION_NAME)![0], sessionUrl });
    tally?.take();
  }
  if (sessions.size === 0) throw new Error("会期の一覧に会期が 1 つも無い");
  return [...sessions.values()].sort((a, b) => order(b) - order(a));
}

/** 会期ページ → 賛否一覧表のリンク（無ければ空）。ページの見出しが一覧の会期と違えば例外 */
export function parseSessionPage(html: string, session: SessionLink): VotePdfLink[] {
  const main = contents(html, session.sessionUrl);
  const heading = parseSessionName(main.querySelector("h1")?.text ?? "");
  if (!heading || !sameSession(heading, session)) throw new Error(`${session.sessionUrl}: 見出しが一覧の「${session.sessionLabel}」と違う`);
  return main.querySelectorAll("a").filter((a) => a.text.includes("賛否一覧")).map((a) => {
    const date = compact(a.text).match(VOTE_LINK);
    if (!date) throw new Error(`${session.sessionUrl}: 賛否一覧表のリンクに議決日が無い（${cleanText(a.text)}）`);
    return { url: resolveOitaUrl(a.getAttribute("href") ?? "", session.sessionUrl), month: Number(date[1]), day: Number(date[2]) };
  });
}
