import { parse, type HTMLElement } from "node-html-parser";
import { cleanText, NARA_ORIGIN, resolveNaraUrl, warekiYear } from "./site.ts";
import { SessionTally } from "../session-tally.ts";
import type { MonthDay } from "./votes-pdf.ts";

/**
 * 奈良県議会「定例（臨時）県議会の概要」（Issue #202）。index の会期リンクは新しい順に並ぶ。
 * 会期ページの URL（/n161/p114029.html など）に規則性は無いので、index のリンクを辿る。
 */
export const SESSION_INDEX_URL = `${NARA_ORIGIN}/n161/18579.html`;

export interface SessionLink {
  /** 西暦-月（「2026-06」）。臨時会は「-rinji」付き（鳥取と同じ） */
  sessionId: string;
  /** リンク文言から「の概要」を除いた原文（「令和8年6月定例会」） */
  sessionLabel: string;
  year: number;
  month: number;
  url: string;
}

export interface SessionPage {
  sessionLabel: string;
  /** 議決日ごとに 1 本。無ければ []（会期中＝まだ議決していない） */
  pdfUrls: string[];
  /** 表決 PDF の URL → リンク文言の議決日。1 会期に 1 本のときは書かれないことがある */
  linkDates: ReadonlyMap<string, MonthDay>;
  /** 「提出議案と議決結果」PDF（議案ごとの議決月日が載る） */
  resultsPdfUrl?: string;
}

const LINK_TEXT = /^(令和|平成)(\d+|元)年(\d{1,2})月(定例会|臨時会)の概要$/;
const GAIYOU = /の概要$/;
const VOTE_PDF_TEXT = /^議員別の議案等に対する表決結果/;
const LINK_DATE = /\((\d{1,2})月(\d{1,2})日議決分\)/;
const RESULTS_PDF_TEXT = /^提出議案と議決結果/;

function contentsOf(html: string, baseUrl: string): HTMLElement {
  const contents = parse(html).querySelector("#tmp_contents");
  if (!contents) throw new Error(`${baseUrl}: #tmp_contents not found`);
  return contents;
}

const hrefOf = (a: HTMLElement): string => a.getAttribute("href") ?? "";
const chronological = (s: SessionLink): number => s.year * 100 + s.month;

/** 並びが新しい順でなければ例外（別のページを黙って読まない）。`tally` に母数が入る（#895）。 */
export function parseSessionIndex(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const sessions: SessionLink[] = [];
  for (const a of contentsOf(html, baseUrl).querySelectorAll("a")) {
    const text = cleanText(a.text).normalize("NFKC");
    const m = text.match(LINK_TEXT);
    if (!m) { tally?.drop(text, "not-a-session"); continue; }
    const year = warekiYear(m[1], m[2]);
    const month = Number(m[3]);
    if (month < 1 || month > 12) throw new Error(`${baseUrl} ${text}: bad month`);
    const sessionId = `${year}-${String(month).padStart(2, "0")}${m[4] === "臨時会" ? "-rinji" : ""}`;
    if (sessions.some((s) => s.sessionId === sessionId)) throw new Error(`${baseUrl}: duplicate session ${sessionId}`);
    sessions.push({ sessionId, sessionLabel: text.replace(GAIYOU, ""), year, month, url: resolveNaraUrl(hrefOf(a), baseUrl) });
    tally?.take();
  }
  if (sessions.length === 0) throw new Error(`${baseUrl}: no sessions found`);
  const outOfOrder = sessions.find((s, i) => i > 0 && chronological(sessions[i - 1]) < chronological(s));
  if (outOfOrder) throw new Error(`${baseUrl}: sessions not in descending order at ${outOfOrder.sessionLabel}`);
  return sessions;
}

/** h1 が index のリンク文言と食い違えば例外（別の会期のページを黙って読まない）。 */
export function parseSessionPage(html: string, baseUrl: string, expected: { sessionLabel: string }): SessionPage {
  const contents = contentsOf(html, baseUrl);
  const h1 = cleanText(contents.querySelector("h1")?.text ?? "").normalize("NFKC");
  if (h1 !== `${expected.sessionLabel}の概要`) throw new Error(`${baseUrl}: h1 "${h1}" does not match the index link "${expected.sessionLabel}の概要"`);
  const pdfUrls: string[] = [];
  const linkDates = new Map<string, MonthDay>();
  let resultsPdfUrl: string | undefined;
  for (const a of contents.querySelectorAll("a")) {
    const text = cleanText(a.text);
    if (RESULTS_PDF_TEXT.test(text)) resultsPdfUrl ??= resolveNaraUrl(hrefOf(a), baseUrl);
    if (!VOTE_PDF_TEXT.test(text)) continue;
    const href = hrefOf(a).trim();
    if (!/\.pdf$/i.test(href)) throw new Error(`${baseUrl}: 議員別の議案等に対する表決結果 link is not a PDF: ${href}`);
    const url = resolveNaraUrl(href, baseUrl);
    if (!pdfUrls.includes(url)) pdfUrls.push(url);
    const date = text.normalize("NFKC").match(LINK_DATE);
    if (date) linkDates.set(url, { month: Number(date[1]), day: Number(date[2]) });
  }
  return { sessionLabel: h1.replace(GAIYOU, ""), pdfUrls, linkDates, ...(resultsPdfUrl ? { resultsPdfUrl } : {}) };
}
