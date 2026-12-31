import { parse } from "node-html-parser";
import { cleanText, resolveTottoriUrl, TOTTORI_ORIGIN } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

/**
 * 鳥取県議会の会期の入口。
 *   index（87621.htm）: 年ごとの h2「◆令和８年」の下に「9月定例会 ／ 6月定例会」のリンク（新しい順）。
 *   会期ページ: 議決済みの会期にだけ、サブメニューに「議案等の議決結果」へのリンクがある。
 *   議決結果ページ（知事提出議案・議員提出議案・請願陳情の表）: 議決結果の列のリンク「6月29日可決」と請願・陳情の「議員別の賛否の状況」の先が賛否 PDF。
 *   陳情ごとの「不採択(pdf)」は陳情の文書であって賛否表ではない。
 * 議会に通算回次の表記が無いので、会期 id は「{西暦}-{月2桁}」（臨時会は「-rinji」を付ける）。
 */
export const SESSION_INDEX_URL = `${TOTTORI_ORIGIN}/87621.htm`;

export interface SessionLink {
  /** 議会内で一意（「2026-06」「2023-08-rinji」） */
  sessionId: string;
  /** 見出しとリンク文言を NFKC で寄せたもの（「令和8年6月定例会」） */
  sessionLabel: string;
  /** 会期ページ（日程） */
  url: string;
}

/** 「令和8年」「平成31(令和元)年」（NFKC 後）。括弧の中は同じ年の別の元号で、ラベルにはそちらを使う */
const YEAR_HEADING = /(令和|平成)(\d+|元)(?:\((令和|平成)(\d+|元)\))?年/;
const SESSION_TEXT = /^(\d{1,2})月(定例会|臨時会)$/;

function westernYear(era: string, n: string): number {
  const v = n === "元" ? 1 : Number(n);
  return era === "令和" ? 2018 + v : 1988 + v;
}

/**
 * index → 新しい順の会期。年の見出しが読めない・会期が無い・id が重複すれば例外。
 * 実測でこのページの `<a>` 88 本のうち会期は 73 本。残りは `href` の無いアンカー 14 本と「次のページ」1 本。
 */
export function parseSessionIndex(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const root = parse(html);
  const out: SessionLink[] = [];
  const seen = new Set<string>();
  for (const h2 of root.querySelectorAll("h2")) {
    const heading = cleanText(h2.text).normalize("NFKC");
    if (!heading.startsWith("◆")) continue;
    const ym = heading.match(YEAR_HEADING);
    if (!ym) throw new Error(`year heading not readable: ${heading}`);
    const year = westernYear(ym[1], ym[2]);
    if (ym[3] && westernYear(ym[3], ym[4]) !== year) throw new Error(`year heading inconsistent: ${heading}`);
    const eraLabel = ym[3] ? `${ym[3]}${ym[4]}年` : `${ym[1]}${ym[2]}年`;
    for (let el = h2.nextElementSibling; el && el.tagName !== "H2"; el = el.nextElementSibling) {
      for (const a of el.tagName === "A" ? [el] : el.querySelectorAll("a")) {
        const text = cleanText(a.text).normalize("NFKC").replace(/\s+/g, "");
        const m = text.match(SESSION_TEXT);
        // `href` の無いアンカーは会期の候補ですらない
        if (!m) { tally?.drop(text, a.getAttribute("href") ? "not-a-session" : "not-a-candidate"); continue; }
        const month = Number(m[1]);
        if (month < 1 || month > 12) throw new Error(`${heading} ${text}: month out of range`);
        const sessionId = `${year}-${String(month).padStart(2, "0")}${m[2] === "臨時会" ? "-rinji" : ""}`;
        if (seen.has(sessionId)) throw new Error(`duplicate session ${sessionId} (${heading} ${text})`);
        seen.add(sessionId);
        out.push({ sessionId, sessionLabel: `${eraLabel}${month}月${m[2]}`, url: resolveTottoriUrl(a.getAttribute("href") ?? "", baseUrl) });
        tally?.take();
      }
    }
  }
  if (out.length === 0) throw new Error("no sessions found in session index");
  return out;
}

/**
 * 末尾一致にする理由: 実測で 73 会期のうち 26 会期は文言が「議決結果」だけで、「議案等の議決結果」の完全一致では
 * 黙って落ちる（undefined は「まだ議決していない会期」と区別が付かない）。「議員別の賛否の状況」には当たらない。
 */
const RESULTS_LINK = /議決結果$/;

/** 会期ページ → 議決結果のリンク。無ければ undefined。2 本以上なら例外。 */
export function parseSessionPage(html: string, baseUrl: string): string | undefined {
  const root = parse(html);
  const links = root.querySelectorAll("a").filter((a) => RESULTS_LINK.test(cleanText(a.text)));
  const urls = [...new Set(links.map((a) => resolveTottoriUrl(a.getAttribute("href") ?? "", baseUrl)))];
  if (urls.length > 1) throw new Error(`${baseUrl}: expected one 議決結果 link, got ${urls.length}`);
  return urls[0];
}

const DATED_RESULT = /^\d{1,2}月\d{1,2}日/;
/** 議決日がリンクではなく見出しにあるページ（令和5年5月臨時会「…の議決結果（5月10日議決分）」。#1273）では、リンクは「同意」だけになる */
const DATED_PAGE = /議決結果\(\d{1,2}月\d{1,2}日議決分\)/;
/** 賛否 PDF の凡例が挙げる議案の議決結果。陳情の文書へのリンク「不採択」「採択」は入らない */
const BARE_RESULT = /^(可決|修正議決|同意|承認|認定|否決|継続審査|撤回承認)(\s*\(pdf|$)/;

/** 議決結果ページ → 見出しと賛否 PDF の URL（文書順・重複なし）。`undated` は、議決日が分からず読まなかった議決結果のリンクの文言。 */
export function parseResultsPage(html: string, baseUrl: string): { title: string; pdfUrls: string[]; undated?: string } {
  const root = parse(html);
  const contents = root.querySelector("#ContentPane") ?? root;
  const title = cleanText(root.querySelector("h1")?.text ?? "");
  const datedPage = DATED_PAGE.test(cleanText(contents.text).normalize("NFKC"));
  const urls = new Set<string>();
  let undated: string | undefined;
  for (const a of contents.querySelectorAll("a")) {
    const text = cleanText(a.text).normalize("NFKC");
    const href = (a.getAttribute("href") ?? "").trim();
    if (!/\.pdf$/i.test(href)) continue;
    if (!DATED_RESULT.test(text) && !(datedPage && BARE_RESULT.test(text)) && !text.startsWith("議員別の賛否の状況")) {
      if (BARE_RESULT.test(text)) undated ??= text;
      continue;
    }
    urls.add(resolveTottoriUrl(href, baseUrl));
  }
  return { title, pdfUrls: [...urls], ...(undated ? { undated } : {}) };
}
