import type { Assembly } from "@seiji-kiroku/shared";

/** 取得先の許可リスト。validateLocalAssemblies も sourceUrl をこのホストに限る。 */
export const TOKUSHIMA_HOST = "www.pref.tokushima.lg.jp";
export const TOKUSHIMA_ORIGIN = `https://${TOKUSHIMA_HOST}`;
export const TOKUSHIMA_ROSTER_INDEX_URL = `${TOKUSHIMA_ORIGIN}/gikai/giin/`;

export const TOKUSHIMA_ASSEMBLY: Assembly = {
  id: "pref-36",
  kind: "prefectural",
  name: "徳島県議会",
  prefCode: "36",
  sourceUrl: TOKUSHIMA_ROSTER_INDEX_URL,
};

/** trim するのは、index に先頭が空白の href（" https://…"）があるため。 */
export function resolveTokushimaUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== TOKUSHIMA_HOST) throw new Error(`URL not on ${TOKUSHIMA_HOST}: ${url.href}`);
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
