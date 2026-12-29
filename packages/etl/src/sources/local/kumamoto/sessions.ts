import { parse, type HTMLElement } from "node-html-parser";
import type { SessionTally } from "../session-tally.ts";
import { cleanText } from "../okinawa/site.ts";
import { parseSessionName, type SessionLink } from "../yamanashi/sessions.ts";
import { KUMAMOTO_INDEX_URL, resolveKumamotoUrl } from "./site.ts";

/**
 * 熊本県議会の会期の一覧（1 ページに全会期）と、会期ごとのページ（#781）。
 *
 * 会期ページには議案の本文などの PDF が 60 本以上並び、賛否の PDF は 1〜2 本だけ。リンクの文言で選ぶ。
 * 文言は会期で揺れる（`議案等の採決結果表（12月17日決議）` `議決等の採決結果表` `議案の議決結果表`。令和4年9月は `採択結果表`）。
 */
export type { SessionLink };

/** 一覧のリンクは会期の名前で始まる（`令和8年11月定例会 知事提出議案等`） */
const LABEL = /^\S+?(?:定例会|臨時会)/;
const VOTE_LINK = /(?:採決|議決|採択)結果/;

function bodyOf(html: string, url: string): HTMLElement {
  const body = parse(html).querySelector("#main_body");
  if (!body) throw new Error(`${url}: 本文（#main_body）が無い`);
  return body;
}

const yearMonth = (s: SessionLink): number => s.year * 100 + s.month;

/** 新しい順の会期。`tally` に母数を数える（#895） */
export function parseIndex(html: string, tally: SessionTally): SessionLink[] {
  const sessions = parse(html).querySelectorAll("a").flatMap((a): SessionLink[] => {
    const href = a.getAttribute("href") ?? "";
    if (!/^\/site\/gikai\/\d+\.html$/.test(href)) return [];
    const text = cleanText(a.text);
    const sessionLabel = LABEL.exec(text)?.[0] ?? "";
    const name = parseSessionName(sessionLabel);
    if (!name) {
      tally.drop(text, "not-a-session");
      return [];
    }
    tally.take();
    const sessionId = `${name.year}-${String(name.month).padStart(2, "0")}${name.kind === "臨時会" ? "-rinji" : ""}`;
    return [{ ...name, sessionId, sessionLabel, sessionUrl: resolveKumamotoUrl(href, KUMAMOTO_INDEX_URL) }];
  });
  if (sessions.length === 0) throw new Error(`${KUMAMOTO_INDEX_URL}: 会期が 1 つも無い`);
  const ids = sessions.map((s) => s.sessionId);
  const repeated = ids.find((id, i) => ids.indexOf(id) !== i);
  if (repeated) throw new Error(`${KUMAMOTO_INDEX_URL}: 会期 ${repeated} が 2 回出た`);
  return sessions.sort((a, b) => yearMonth(b) - yearMonth(a));
}

/** 会期ページ → 賛否 PDF の URL。まだ公表していない会期は空 */
export function parseSessionPage(html: string, session: SessionLink): string[] {
  const urls = bodyOf(html, session.sessionUrl).querySelectorAll("a")
    .filter((a) => VOTE_LINK.test(cleanText(a.text)) && /\.pdf$/i.test(a.getAttribute("href") ?? ""))
    .map((a) => resolveKumamotoUrl(a.getAttribute("href") ?? "", session.sessionUrl));
  return [...new Set(urls)];
}
