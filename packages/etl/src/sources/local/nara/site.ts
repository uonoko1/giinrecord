import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 取得先の許可リスト。validateLocalAssemblies も sourceUrl をこのホストに限る。
 * robots.txt（2026-08 時点）が Disallow するのは /documents/22137/* だけで、名簿・会期ページ・表決 PDF（/documents/24098/… など）は対象外。
 * polite-fetch.ts が取得のたびに robots.txt を読んで従う。
 */
export const NARA_HOST = "www.pref.nara.lg.jp";
export const NARA_ORIGIN = `https://${NARA_HOST}`;
export const NARA_ROSTER_URL = `${NARA_ORIGIN}/n161/52534.html`;

export const NARA_ASSEMBLY: Assembly = {
  id: "pref-29",
  kind: "prefectural",
  name: "奈良県議会",
  prefCode: "29",
  sourceUrl: NARA_ROSTER_URL,
};

export function resolveNaraUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== NARA_HOST) throw new Error(`URL not on ${NARA_HOST}: ${url.href}`);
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
