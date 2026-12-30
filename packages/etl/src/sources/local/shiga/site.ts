import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 取得先の許可リスト。validateLocalAssemblies も sourceUrl をこのホストに限る。
 *
 * robots.txt（2026-09-13 取得）の `User-agent: *` が Disallow するのは `/voices/cgi/`・`/voices2/cgi/`・
 * `/gikai/cgi/`、映像の `g07_Video*_View*.asp` / `g08_Video*_View*.asp`、`/voices/gikaidoc/index.html` と
 * `index2.html`（`/gikai/` 配下の同名も）だけ。名簿・年ページ・会期ページ・賛否 PDF
 * （`/voices/GikaiDoc/attach/Congress/*.pdf`）はどれにも当たらない。取得のたびに robots.txt に従う（polite-fetch.ts）。
 *
 * `/copyright.asp`（2026-09-13 取得）に機械取得を禁じる文言は無い。複製は「私的使用その他法律で認める範囲内」に
 * 限られるが、公開するのは賛否という事実で PDF の表現ではない（docs/DATA_CONTRACT.md「一次資料の取得と再公開」）。
 *
 * サイトは `charset=shift_jis` なので、HTML は `textShiftJis` で読む。
 */
export const SHIGA_HOST = "www.shigaken-gikai.jp";
export const SHIGA_ORIGIN = `https://${SHIGA_HOST}`;
export const SHIGA_ROSTER_URL = `${SHIGA_ORIGIN}/g07_giinlistP.asp`;
export const SHIGA_YEAR_INDEX_URL = `${SHIGA_ORIGIN}/voices/g07_Congress.asp?YMSel=9999`;

/**
 * 年ページは年度版（`Tmode` 無し、4月〜翌3月）と暦年版（`Tmode=0`）があり、片方だけでは会期が落ちる。
 * 2012 年は年度版 1 会期・暦年版 6 会期、2014 年は逆、2026 年の 7月定例会議は年度版にだけある。
 * 両方の KaigiID の和を取ると 81 会期・147 本で、#680 が数えた本数と一致する。
 */
export const shigaYearUrl = (year: number, mode: "fiscal" | "calendar"): string =>
  mode === "calendar" ? `${SHIGA_ORIGIN}/voices/g07_Congress.asp?Y1=${year}&Tmode=0` : `${SHIGA_ORIGIN}/voices/g07_Congress.asp?Y1=${year}`;
/** KaigiID は連番に見えて飛ぶので、組み立てずに年ページから拾う。 */
export const shigaSanpiUrl = (kaigiId: number): string => `${SHIGA_ORIGIN}/g07_gian_sanpi.asp?KaigiID=${kaigiId}`;

export const SHIGA_ASSEMBLY: Assembly = {
  id: "pref-25",
  kind: "prefectural",
  name: "滋賀県議会",
  prefCode: "25",
  sourceUrl: SHIGA_ROSTER_URL,
};

export function resolveShigaUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== SHIGA_HOST) throw new Error(`URL not on ${SHIGA_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}

export function cleanText(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function warekiYear(era: string, n: string): number {
  const num = n === "元" ? 1 : Number(n.normalize("NFKC"));
  if (!Number.isInteger(num) || num < 1) throw new Error(`bad wareki year ${era}${n}`);
  if (era === "令和") return 2018 + num;
  if (era === "平成") return 1988 + num;
  throw new Error(`unknown era ${era}`);
}

export const isoDate = (y: number, m: number, d: number): string => {
  if (m < 1 || m > 12 || d < 1 || d > 31) throw new Error(`date out of range ${y}-${m}-${d}`);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};
