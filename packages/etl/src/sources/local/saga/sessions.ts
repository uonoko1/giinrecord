import { parse, type HTMLElement } from "node-html-parser";
import { cleanText, resolveSagaUrl, SAGA_INDEX_URL, warekiYear } from "./site.ts";
import { SessionTally } from "../session-tally.ts";

/**
 * 佐賀県議会の会期の索引（#768）。5 階層下りる:
 * ```
 *   /gikai/list01707.html              議案等の審議結果（年の一覧）
 *     → /gikai/list06635.html          令和8年
 *       → /gikai/list06636.html        定例会（/ list06670 臨時会 / 決算特別委員会 / 閉会中の委員会審議）
 *         → /gikai/list06680.html      令和8年6月定例会
 *           → /gikai/kiji003119791/    議案件名一覧表（ここで初めて「議員ごとの採決結果」が出る）
 *             → …up_cda325jj.pdf       賛否 PDF
 * ```
 * 会期ページからはリンクの名前が見えず、1 階層下りないと分からない（#670）。
 *
 * どのページにも、その年の全会期と記事を展開した左サイドバー（`LeftArea`）がある。ページ全体の
 * `<a>` を読むと別会期の議案件名一覧表を拾う（実測: `list06701.html`（令和8年9月）に
 * `kiji003117512`（2月）が出る）。だから本文（`mainArea`）の中だけを読む。
 * #689（2026-09-09）は 9月定例会のページに 2月の一覧表が出ると記録したが、2026-09-13 には
 * 9月定例会の下が空の一覧ページ（`list06730`〜`list06738`）に変わり、議案件名一覧表（`list06732`）の
 * 中身も空で出ない。それでも `index.ts` が PDF の表題と会期名を突き合わせる（二重の守り）。
 *
 * 議案件名一覧表への導線は 3 通り（実測、67 会期）:
 *   1. 記事ページに直接（`kiji003119791/index.html`）——ほとんどの会期
 *   2. `議案件名一覧`（`表` が無い）——令和4年11月定・令和4年1月臨
 *   3. 一覧ページを 1 枚はさむ（`list04388.html` → `kiji00375147/index.html`）——令和2年6月定
 * `議案件名一覧表` の完全一致だと 3 会期が落ちる（うち 1 会期は読める PDF ではないが、落ちたことに
 * 気づけないのが問題）。前方一致にし、一覧ページなら 1 階層下りる。
 *
 * 賛否 PDF のリンクの文言は 7 通り（実測、重複を除いた 67 本）: `議員ごとの採決結果` 52 /
 * `採決結果` 5 / 空 4（PDF アイコンだけの `<a>`）/ `議員ごとの採決結果はこちら` 2 / `こちら` 2 /
 * `採決結果一覧` 1 / `個人ごとの採決結果` 1。文言では選べないので、一覧表のページの `.pdf` を
 * 全部候補にし、読めた PDF だけを採る（読めない PDF は `unreadableSources` に残る）。
 * 同じ PDF が議案件名一覧表と意見書案件名一覧表の 2 つの URL で配られる（#670）が、
 * 意見書案側は開かないのでぶつからない。
 */

export interface SessionLink {
  /** 会期の名前の原文（`令和8年6月定例会`） */
  sessionLabel: string;
  /** `2026-06-teirei-list06680`。PDF の表題ではなく会期ページの名前から作る */
  sessionId: string;
  sessionUrl: string;
  year: number;
  month: number;
  /** 定例会 / 臨時会 / 決算特別委員会（原文） */
  kind: string;
}

const YEAR_LINK = /^(令和|平成)/;
/** 決算特別委員会と閉会中の委員会審議には賛否 PDF が無いが、開いて確かめる */
const CATEGORIES = new Set(["定例会", "臨時会", "決算特別委員会", "閉会中の委員会審議"]);
/** 空白を除いた名前に当てる（`令和5年5月臨時会（5月9日から11日まで）` / `平成27年11月決算特別委員会`） */
const SESSION_LABEL = /^(令和|平成)([元０-９0-9]+)年([０-９0-9]{1,2})月(定例会|臨時会|決算特別委員会)/;

/** 一覧ページの `div.RightArea` か記事ページの `div#mainShosai`。サイドバーは含まない。 */
export function mainArea(html: string): HTMLElement | undefined {
  const root = parse(html);
  return root.querySelector("div.RightArea") ?? root.querySelector("div#mainShosai") ?? undefined;
}

/** 本文の中のリンク。別ホスト（機械翻訳のミラー）は落とす。 */
export function mainLinks(html: string, baseUrl: string): { url: string; text: string }[] {
  const area = mainArea(html);
  if (!area) return [];
  const out: { url: string; text: string }[] = [];
  for (const a of area.querySelectorAll("a")) {
    const href = a.getAttribute("href");
    if (!href || href.startsWith("javascript:")) continue;
    let url: string;
    try { url = resolveSagaUrl(href, baseUrl); } catch { continue; }
    out.push({ url, text: cleanText(a.text) });
  }
  return out;
}

/** 本文のリンクのうち文言が `keep` に合うものの URL（並び順、重複なし）。 */
function linksWhere(html: string, baseUrl: string, keep: (text: string) => boolean): string[] {
  const out: string[] = [];
  for (const { url, text } of mainLinks(html, baseUrl)) {
    if (keep(text) && !out.includes(url)) out.push(url);
  }
  return out;
}

/** `<h1 class="title">令和8年6月定例会　議案件名一覧表</h1>` */
export function articleTitle(html: string): string {
  return cleanText(mainArea(html)?.querySelector("h1.title")?.text ?? "");
}

/** 年の一覧 → 年ページ（`令和8年` `令和元年・平成31年`）。 */
export function parseIndex(html: string): string[] {
  const out = linksWhere(html, SAGA_INDEX_URL, (text) => YEAR_LINK.test(text));
  if (out.length === 0) throw new Error(`${SAGA_INDEX_URL}: 年ページへのリンクが 1 本も無い`);
  return out;
}

/** 年ページ → 種別ページ。まだ何も載っていない年は空。本文が無いか、本文のリンクに種別が 1 つも無ければ例外。 */
export function parseYearPage(html: string, baseUrl: string): string[] {
  const categories = linksWhere(html, baseUrl, (text) => CATEGORIES.has(text));
  if (!mainArea(html) || (categories.length === 0 && mainLinks(html, baseUrl).length > 0)) {
    throw new Error(`${baseUrl}: 種別ページへのリンクが読めない`);
  }
  return categories;
}

/** 種別ページ → 会期。`tally` に母数を数える（#895）。 */
export function parseCategoryPage(html: string, baseUrl: string, tally?: SessionTally): SessionLink[] {
  const out: SessionLink[] = [];
  for (const { url, text } of mainLinks(html, baseUrl)) {
    const m = SESSION_LABEL.exec(text.replace(/\s+/g, ""));
    if (!m) { tally?.drop(text, "not-a-session"); continue; }
    // 本文に同じ記事が 2 回出る種別ページがある
    if (out.some((s) => s.sessionUrl === url)) { tally?.drop(text, "not-a-candidate"); continue; }
    const year = warekiYear(m[1], m[2]);
    const month = Number(m[3].normalize("NFKC"));
    const kind = m[4];
    // 同じ年月に臨時会が 2 本ある（令和5年5月、平成27年5月）。名前の括弧書きは長くて字がぶれるので、
    // 会期ページの番号で区別する
    const page = /\/(list\d+|kiji\d+)(?:\/index)?\.html$/.exec(url)?.[1] ?? "";
    const suffix = kind === "定例会" ? "teirei" : kind === "臨時会" ? "rinji" : "sonota";
    out.push({ sessionLabel: text, sessionId: `${year}-${String(month).padStart(2, "0")}-${suffix}-${page}`, sessionUrl: url, year, month, kind });
    tally?.take();
  }
  return out;
}

/** 会期ページ → 議案件名一覧表。前方一致（`表` が無い会期がある）。 */
export function parseSessionPage(html: string, baseUrl: string): string[] {
  return linksWhere(html, baseUrl, (text) => text.startsWith("議案件名一覧"));
}

/** 議案件名一覧表のページ → 賛否 PDF の候補と、さらに下の議案件名一覧ページ。 */
export function parseGianPage(html: string, baseUrl: string): { pdfs: string[]; next: string[] } {
  const pdfs: string[] = [];
  const next: string[] = [];
  for (const { url, text } of mainLinks(html, baseUrl)) {
    if (/\.pdf$/i.test(new URL(url).pathname)) { if (!pdfs.includes(url)) pdfs.push(url); continue; }
    if (text.includes("議案件名一覧") && !next.includes(url)) next.push(url);
  }
  return { pdfs, next };
}
