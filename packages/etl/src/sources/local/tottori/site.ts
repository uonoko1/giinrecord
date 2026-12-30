import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 取得先の許可リスト。出力レコードの sourceUrl もこのホストに限る（validateLocalAssemblies が検査する）。
 * robots.txt（2026-08 時点）は /secure/221685/ などを Disallow するが、議決結果ページと賛否 PDF（/secure/{番号}/…）は対象外。
 * 取得のたびに robots.txt を読んで従うのは polite-fetch.ts。
 */
export const TOTTORI_HOST = "www.pref.tottori.lg.jp";
export const TOTTORI_ORIGIN = `https://${TOTTORI_HOST}`;
/** 議員名簿（五十音順）。 */
export const TOTTORI_ROSTER_URL = `${TOTTORI_ORIGIN}/75928.htm`;

export const TOTTORI_ASSEMBLY: Assembly = {
  id: "pref-31",
  kind: "prefectural",
  name: "鳥取県議会",
  prefCode: "31",
  sourceUrl: TOTTORI_ROSTER_URL,
};

export function resolveTottoriUrl(href: string, base: string): string {
  const url = new URL(href, base);
  if (url.protocol !== "https:" || url.host !== TOTTORI_HOST) throw new Error(`URL not on ${TOTTORI_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}

/** JS の `\s` は U+00A0（&nbsp; の実体）と U+3000（全角空白）も含む。 */
export function cleanText(s: string): string {
  return s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

const iso = (year: number | string, month: string, day: string): string =>
  `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;

export function toIsoDate(text: string): string | undefined {
  const t = text.normalize("NFKC");
  const w = t.match(/(令和|平成)\s*(\d+|元)\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (w) {
    const n = w[2] === "元" ? 1 : Number(w[2]);
    return iso(w[1] === "令和" ? 2018 + n : 1988 + n, w[3], w[4]);
  }
  const m = t.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  return m ? iso(m[1], m[2], m[3]) : undefined;
}
