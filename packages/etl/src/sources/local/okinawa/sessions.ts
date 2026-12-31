import { parse, type HTMLElement } from "node-html-parser";
import { cleanText, OKINAWA_INDEX_URL, reiwaYear, resolveOkinawaUrl } from "./site.ts";
import type { SessionTally } from "../session-tally.ts";

/**
 * 沖縄県議会の会期の索引（#774）。
 * ```
 *   議会情報 → 議会情報　令和8年 → 議会情報　令和8年　第2回（6月定例会） → 賛否 PDF
 * ```
 * 賛否 PDF は「議決状況（議案等に対する議員の賛否状況）」の見出しのすぐ後の一覧にある。
 * ファイル名は会期ごとにばらばら（`0625giansyori.pdf` は議案の処理一覧に見えるが賛否の表）なので、
 * 名前ではなく見出しで選ぶ。見出しは `<h4>` だが、令和6年第2回だけ `<p>`。
 */
export interface SessionLink {
  /** 会期の名前（`令和8年第2回（6月定例会）`） */
  sessionLabel: string;
  /** `2026-06-2`（年・月・回）。令和7年5月は臨時会が 2 つあるので、回まで要る */
  sessionId: string;
  sessionUrl: string;
  year: number;
  month: number;
  /** PDF の表題と突き合わせる名前（`2026年第2回定例会`） */
  key: string;
}

export interface VoteLink {
  url: string;
  /** 議案の種別（リンクの文言の先頭） */
  kind: string;
}

const YEAR_LINK = /^議会情報 令和([元0-9０-９]+)年$/;
const SESSION_LINK = /^議会情報 令和([元0-9０-９]+)年 第([0-9０-９]+)回[（(]([0-9０-９]+)月(定例会|臨時会)[)）]$/;
const VOTE_HEADING = "議決状況（議案等に対する議員の賛否状況）";
const KINDS = /^(知事提出議案|議員提出議案|請願・陳情|陳情) ?（/;
/** 種別を書かないリンク（臨時会の 1 本にまとめた表、動議、調査の経費）は、PDF の欄の見出し「議案等番号」から取る */
const KIND_UNSTATED = "議案等";

export const sessionKey = (year: number, round: string, kind: string): string => `${year}年第${Number(round.normalize("NFKC"))}回${kind}`;

function articleOf(html: string, url: string): HTMLElement {
  const article = parse(html).querySelector("article#content");
  if (!article) throw new Error(`${url}: 本文（article#content）が無い`);
  return article;
}

const listLinks = (html: string, url: string): { url: string; text: string }[] =>
  articleOf(html, url).querySelectorAll("ul.listlink a").map((a) => ({ url: resolveOkinawaUrl(a.getAttribute("href") ?? "", url), text: cleanText(a.text) }));

/** 議会情報 → 年のページ（新しい年から） */
export function parseIndex(html: string): string[] {
  const years = listLinks(html, OKINAWA_INDEX_URL).flatMap(({ url, text }) => {
    const m = YEAR_LINK.exec(text);
    return m ? [{ url, year: reiwaYear(m[1]) }] : [];
  });
  if (years.length === 0) throw new Error(`${OKINAWA_INDEX_URL}: 年のページへのリンクが 1 本も無い`);
  return years.sort((a, b) => b.year - a.year).map((y) => y.url);
}

/** 年のページ → 会期（新しい順）。`tally` に母数を数える（#895） */
export function parseYearPage(html: string, url: string, tally: SessionTally): SessionLink[] {
  const sessions = listLinks(html, url).flatMap((link): SessionLink[] => {
    const m = SESSION_LINK.exec(link.text);
    if (!m) {
      tally.drop(link.text, "not-a-session");
      return [];
    }
    tally.take();
    const [year, round, month] = [reiwaYear(m[1]), Number(m[2].normalize("NFKC")), Number(m[3].normalize("NFKC"))];
    return [{
      sessionLabel: link.text.replace(/^議会情報 /, "").replace(/ /g, ""),
      sessionId: `${year}-${String(month).padStart(2, "0")}-${round}`,
      sessionUrl: link.url,
      year,
      month,
      key: sessionKey(year, m[2], m[4]),
    }];
  });
  return sessions.sort((a, b) => (a.sessionId < b.sessionId ? 1 : -1));
}

/** 会期ページ → 賛否 PDF。見出しが無いか、見出しの下に何も無い（まだ公表していない）会期は空 */
export function parseSessionPage(html: string, url: string): VoteLink[] {
  const headings = articleOf(html, url).querySelectorAll("h4, p").filter((el) => cleanText(el.text) === VOTE_HEADING);
  if (headings.length === 0) return [];
  if (headings.length > 1) throw new Error(`${url}: 見出し「${VOTE_HEADING}」が ${headings.length} 個ある`);
  let list = headings[0].nextElementSibling;
  while (list?.tagName === "P" && cleanText(list.text) === "") list = list.nextElementSibling;
  if (!list || /^H[1-3]$/.test(list.tagName)) return [];
  if (list.tagName !== "UL") throw new Error(`${url}: 見出し「${VOTE_HEADING}」の後に一覧が無い`);
  return list.querySelectorAll("a").map((a) => ({
    url: resolveOkinawaUrl(a.getAttribute("href") ?? "", url),
    kind: KINDS.exec(cleanText(a.text))?.[1] ?? KIND_UNSTATED,
  }));
}
