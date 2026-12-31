import { parse, type HTMLElement } from "node-html-parser";
import { cleanText, resolveShimaneUrl, SHIMANE_ORIGIN, warekiYear } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

/**
 * 島根県議会の会期の index は 2 つある（Issue #221）:
 *   saikin/      会期中〜直近の会期（ふつう 1 つ）。リンク文言に通算回次がある（「令和８年６月定例会（第４９９回）の概要」）。
 *   gikai_kako/  年見出し（h3「令和８年」）ごとに会期が並ぶ。リンク文言に回次は無い（「令和８年２月定例会」）。
 * どちらも会期ページへのリンクで、会期ページの「議決結果」の節に「議員別採決結果一覧」PDF がある。
 * 会期は終わると saikin から gikai_kako へ移り（URL も変わる）、両方に同時に出ることもあるので、呼ぶ側が sessionId で重複を除く。
 */
export const SESSION_INDEX_URL = `${SHIMANE_ORIGIN}/gikai/ugoki/saikin/`;
export const SESSION_ARCHIVE_URL = `${SHIMANE_ORIGIN}/gikai/ugoki/gikai_kako/`;

export interface SessionLink {
  /**
   * 「{西暦}-{月2桁}」（臨時会は「-rinji」。鳥取・奈良と同じ）。回次は saikin にしか無く、使うと会期が移った日に id が変わる（#1273）。
   * 平成31年と令和元年はどちらも 2019 年だが、月が違うので西暦＋月で一意になる。
   */
  sessionId: string;
  /** リンク文言から「の概要」を除いた原文（「令和8年6月定例会（第499回）」） */
  sessionLabel: string;
  year: number;
  month: number;
  url: string;
}

/** NFKC 後の形（括弧は半角）。「令和8年6月定例会(第499回)の概要」「令和元年5月臨時会」 */
const LINK_TEXT = /^(令和|平成)(\d+|元)年(\d{1,2})月(定例会|臨時会)(?:\(第\d+回\))?(?:の概要)?$/;

/** 回次を id にしていた頃に公開した会期。公開済みの URL を変えないために残す。新しい会期は足さない（#1273）。 */
const PUBLISHED_IDS: Readonly<Record<string, string>> = { "2026-11": "501" };

export function pageContent(html: string, baseUrl: string): HTMLElement {
  const contents = parse(html).querySelector("#page-content");
  if (!contents) throw new Error(`${baseUrl}: #page-content not found`);
  return contents;
}

export function linkText(a: HTMLElement): string {
  return cleanText(a.text).normalize("NFKC");
}

/**
 * gikai_kako の年内の並びは年によって昇順・降順が混ざっているので、新しい順に揃えて返す。
 * 「最近」は、会期が「過去」へ移ってから次の会期が載るまで空になりうるので、会期らしいリンクが 1 本も無いページは空で返す。
 * `tally` を渡すと母数が入る（#895）。
 */
export function parseSessionIndex(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const sessions: SessionLink[] = [];
  const content = pageContent(html, baseUrl);
  for (const a of content.querySelectorAll("a")) {
    const text = linkText(a);
    const m = text.match(LINK_TEXT);
    if (!m) { tally?.drop(text, "not-a-session"); continue; }
    const year = warekiYear(m[1], m[2]);
    const month = Number(m[3]);
    if (month < 1 || month > 12) throw new Error(`${baseUrl} ${text}: bad month`);
    const yearMonth = `${year}-${String(month).padStart(2, "0")}${m[4] === "臨時会" ? "-rinji" : ""}`;
    const sessionId = PUBLISHED_IDS[yearMonth] ?? yearMonth;
    if (sessions.some((s) => s.sessionId === sessionId)) throw new Error(`${baseUrl}: duplicate session ${sessionId}`);
    sessions.push({
      sessionId,
      // 回次の括弧は全角に戻す（DATA_CONTRACT の会期の原文の例「令和7年11月定例会（第398回）」に合わせる）
      sessionLabel: text.replace(/の概要$/, "").replace(/\(第(\d+)回\)$/, "（第$1回）"),
      year,
      month,
      url: resolveShimaneUrl(a.getAttribute("href") ?? "", baseUrl),
    });
    tally?.take();
  }
  const listed = content.querySelectorAll("h1, h2").some((h) => h.text.includes("定例会の概要"));
  const unread = content.querySelectorAll("a").some((a) => /定例会|臨時会/.test(a.text));
  if (sessions.length === 0 && (!listed || unread)) throw new Error(`${baseUrl}: no sessions found`);
  sessions.sort((a, b) => b.year * 100 + b.month - (a.year * 100 + a.month));
  return sessions;
}

export interface SessionPage {
  /** h1 から「の概要」を除いた原文（「令和8年6月定例会」） */
  sessionLabel: string;
  /** 「議員別採決結果一覧」PDF（ページの並び順）。会期中（まだ議決していない）なら [] */
  pdfUrls: string[];
  /**
   * 「議決結果一覧」PDF（議案ごとの総数だけで議員別ではない）。議決日を読むためだけに使う（#896）。
   * 議決日は表決 PDF（議員別採決結果一覧）には書かれていない。無ければ省く。
   *
   * 表決 PDF の URL から置換で組み立てない（`_giinbetu_kekka.pdf` → `_giketu_kekka.pdf`）。14 本で実測すると
   * 一致は 10 本だけで、`r0611_giketu_kekka_.pdf` / `r0602_giketsu_kekka.pdf` / `r0511_giketsukekka.pdf` は 404、
   * `r0509` は表決 PDF の綴りが `…giketsu_kekka_giinnbetsu.pdf` で置換が空振りし、200 で表決 PDF そのものが返る。
   * それを議決結果一覧として読むと議決日を誤った資料から取り、利用者からは検出できない。
   * 会期ページには議決結果一覧のリンクが 1 本だけある（14 本すべてで実測）ので、それを読む（青森・秋田・三重と同じ結論）。
   */
  resultsPdfUrl?: string;
}

const VOTE_PDF_TEXT = /^議員別採決結果一覧/;
/** 原文は「第４９８回島根県議会（令和８年２月定例会）議決結果一覧（PDF：164KB）」と回次・会期名が前に付くので、先頭一致にしない */
const RESULTS_PDF_TEXT = /議決結果一覧/;
/** 会期ページの h1 に通算回次は無いので、index のリンク文言から落としてから突き合わせる */
const KAIJI = /\(第\d+回\)$/;
const PDF_HREF = /\.pdf$/i;

/** h1 が index のリンク文言（回次を除く）と食い違えば例外（別の会期のページを黙って読まない） */
export function parseSessionPage(html: string, baseUrl: string, expected: { sessionLabel: string }): SessionPage {
  const contents = pageContent(html, baseUrl);
  const h1 = cleanText(contents.querySelector("h1")?.text ?? "").normalize("NFKC");
  const want = `${expected.sessionLabel.normalize("NFKC").replace(KAIJI, "")}の概要`;
  if (h1 !== want) throw new Error(`${baseUrl}: h1 "${h1}" does not match the index link "${want}"`);
  const pdfUrls = new Set<string>();
  const resultsUrls = new Set<string>();
  for (const a of contents.querySelectorAll("a")) {
    const text = linkText(a);
    const href = (a.getAttribute("href") ?? "").trim();
    if (VOTE_PDF_TEXT.test(text)) {
      if (!PDF_HREF.test(href)) throw new Error(`${baseUrl}: 議員別採決結果一覧 link is not a PDF: ${href}`);
      pdfUrls.add(resolveShimaneUrl(href, baseUrl));
    } else if (RESULTS_PDF_TEXT.test(text) && PDF_HREF.test(href)) {
      resultsUrls.add(resolveShimaneUrl(href, baseUrl));
    }
  }
  // 2 本あればどちらが議決日の資料か決められないので落とす（推定しない。#569）。14 本すべてで 1 本だった（実測）
  if (resultsUrls.size > 1) throw new Error(`${baseUrl}: expected 1 議決結果一覧 PDF, got ${resultsUrls.size}: ${[...resultsUrls].join(", ")}`);
  const [resultsPdfUrl] = resultsUrls;
  return { sessionLabel: h1.replace(/の概要$/, ""), pdfUrls: [...pdfUrls], ...(resultsPdfUrl ? { resultsPdfUrl } : {}) };
}
