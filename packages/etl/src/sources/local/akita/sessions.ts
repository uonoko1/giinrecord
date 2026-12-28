import { parse, type HTMLElement } from "node-html-parser";
import { AKITA_HUB_URL, AKITA_YEARS_URL, cleanText, resolveAkitaUrl } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

/**
 * 秋田県議会の会期の索引（#759）。索引は 2 段ある（#753 が #615 の行き詰まりを解いた）:
 * 1 段目 `/doc/2018051000199/`（定例会・臨時会の概要）は最新年度の PDF と 2 段目へのリンク、
 * 2 段目 `/doc/2018051000205/`（平成18年〜前年の一覧）は 20 の年度ページへのリンクを持つ。
 * カテゴリページ `/category/category/gaiyou/` の記事一覧は空で使えない（`<ul class="feed">` の下に
 * 記事が無く、RSS も 300 B の空チャンネル。#753 が実測）。#615 は「トップページの新着情報から
 * たまたま見つけた」と書いたが、本文側のリンクからたどれる。
 *
 * 年度ページ 21 本の賛否 PDF は 154 本。数え方で 2 / 22 / 154 と変わる（#748 と同じ罠。#753 が数えた）:
 * - `<a>` の文言に「表決状況」があるものだけだと 22 本。令和6年以降の 3 年度だけが `<a>` の中に
 *   `各議員の表決状況はこちら（…版）` と書き、それ以前は「各議員の表決状況は」が `<a>` の直前の
 *   地の文にある（#753）。直前の地の文まで見れば 154 本すべて拾える。
 * - `.pdf` リンクをそのまま数えると 176 本。各年度ページのサイドバーに SNS 運用方針
 *   `SNS_unyouhoushin_R071010.pdf` が 1 本ずつ、計 21 本ある（実測 2026-09-13）。記事本文の中だけを見れば落ちる。
 * - URL の重複を除かないと 155 本。令和8年のページは `<a>` が閉じ括弧の前で切れ、閉じ括弧だけの
 *   `<a href="file_contents/080213.pdf">）</a>` がもう 1 本ある（実測 2026-09-13）。除くと #753 の 154 と一致する。
 *
 * URL は組み立てず、必ず年度ページのリンクから拾う。形が 16 通りあり（`h######giketu.pdf` 68 /
 * `######giketu.pdf` 30 / `R######hyoketsu.pdf` 15 / `file_contents/######.pdf` 11 / …）、
 * `giketu` / `giketsu` / `hyoketsu` / `hyouketsu` と綴りも揺れる（#615 の結論を #753 が 154 本で確かめた）。
 * `http://` と `https://` が混在する（`resolveAkitaUrl` が `https:` に寄せる）。
 * 平成18〜22年の 5 ページには `.pdf` リンクが無く、遡れるのは平成23年12月からである（#753）。
 *
 * 会期の見出しは `sessionId` に使えない。154 本のうち 8 本が `(元号)N年第M回(定例会|臨時会)` の形に
 * ならない（`平成２８年第１定例会《…》` は `回` が無く、`平成２３年９月定例会《…》` は `第M回` が無い。
 * 実測 2026-09-13）。だから `sessionId` は PDF 本文の議決日から作る（`rollcalls.ts`。議決日は 154 本
 * すべての `M月D日` 列にあり、和暦の年は見出しにある。#753）。ここが返すのは「どの年度ページのどのリンクか」だけ。
 */

export interface PdfLink {
  /** 賛否 PDF の絶対 URL（`https:` に寄せてある） */
  url: string;
  /** 年度ページの URL（会期の出典） */
  sourceUrl: string;
  /** 年度ページの見出しの原文（`定例会・臨時会の概要【令和6年】`）。無ければ空 */
  yearLabel: string;
  /** 直前の地の文の末尾 ＋ リンクの文言（原文。`sessionLabel` の素材。推定はしない） */
  linkText: string;
}

const YEAR_HEADING = /定例会・臨時会の概要【([^】]+)】/;
/** 賛否 PDF の目印。リンクの文言か直前の地の文にある（#753 が 154 本で確かめた） */
const VOTE_PDF_MARK = "表決状況";
const NOT_A_VOTE_PDF = /SNS_unyouhoushin/;
/** 年度ページへのリンクの形。ページには `/doc/XXXXXXXXXXXXX/` のような未設定のリンクもある */
const YEAR_PAGE_HREF = /\/doc\/\d{13}\/?(#|$)/;
/** 「表決状況」を探す直前の地の文の長さ。実測でいちばん遠いものが 120 字（議案の一覧が挟まる） */
const LOOKBEHIND_CHARS = 400;
/** `linkText` に残す地の文の末尾。会期の名前が地の文の側にある本がある */
const LABEL_CONTEXT_CHARS = 120;

const articleOf = (root: HTMLElement) => root.querySelector("article.contentGpArticleDoc");

/** 別ホストのリンクは `undefined`（呼び手が飛ばす） */
function resolveOnHost(href: string, baseUrl: string): string | undefined {
  try {
    return resolveAkitaUrl(href, baseUrl);
  } catch {
    return undefined;
  }
}

const fragmentText = (html: string) => cleanText(parse(`<div>${html}</div>`).text);

/**
 * 索引（1 段目・2 段目）→ 年度ページの URL。重複を除き、ページの並び順のまま。
 * 1 段目にも最新年度のリンクがあるので両方を渡して合わせる。`#R7` のようなフラグメントは
 * `resolveAkitaUrl` が落とすので、同じ年度ページは 1 本になる。記事本文の無いページは飛ばすが、
 * 1 本も拾えなければ例外にする。
 */
export function parseYearPages(htmls: readonly { html: string; baseUrl: string }[]): string[] {
  const out = new Set<string>();
  for (const { html, baseUrl } of htmls) {
    for (const a of articleOf(parse(html))?.querySelectorAll("a") ?? []) {
      const href = a.getAttribute("href");
      if (!href || !YEAR_PAGE_HREF.test(href)) continue;
      const url = resolveOnHost(href, baseUrl);
      if (url && url !== baseUrl) out.add(url);
    }
  }
  if (out.size === 0) throw new Error("年度ページへのリンクが 1 本も無い");
  return [...out];
}

/**
 * 年度ページ → 賛否 PDF のリンク。重複を除き、ページの並び順のまま。
 * 地の文はタグをまたぐので、要素ではなく記事本文の HTML から見る。
 * `tally` を渡すと、記事本文の中の `.pdf` リンク全部を母数として数える（#895）。
 */
export function parseYearPage(html: string, baseUrl: string, tally?: SessionTally): PdfLink[] {
  const root = parse(html);
  const art = articleOf(root);
  if (!art) return [];
  const yearLabel = cleanText(root.querySelectorAll("h1").map((h) => h.text).find((t) => YEAR_HEADING.test(t)) ?? "");
  const body = art.innerHTML;
  const out: PdfLink[] = [];
  const seen = new Set<string>();
  for (const m of body.matchAll(/<a[^>]*href="([^"]*\.pdf)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = m[1];
    if (NOT_A_VOTE_PDF.test(href)) { tally?.drop(href, "not-a-candidate"); continue; }
    const linkText = fragmentText(m[2]);
    const before = fragmentText(body.slice(Math.max(0, m.index - LOOKBEHIND_CHARS), m.index));
    if (!linkText.includes(VOTE_PDF_MARK) && !before.includes(VOTE_PDF_MARK)) { tally?.drop(linkText, "not-a-session"); continue; }
    const url = resolveOnHost(href, baseUrl);
    if (!url) { tally?.drop(href, "not-a-candidate"); continue; }
    if (seen.has(url)) { tally?.drop(linkText, "not-a-candidate"); continue; }
    seen.add(url);
    out.push({ url, sourceUrl: baseUrl, yearLabel, linkText: cleanText(`${before.slice(-LABEL_CONTEXT_CHARS)} ${linkText}`) });
    tally?.take();
  }
  return out;
}

/** 索引の 1 段目・2 段目の URL（`index.ts` が取りに行く順）。 */
export const INDEX_URLS = [AKITA_HUB_URL, AKITA_YEARS_URL] as const;
