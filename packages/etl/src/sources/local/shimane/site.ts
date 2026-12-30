import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 島根県議会。取得先はこのホストだけで、出力の sourceUrl もここに限る（validateLocalAssemblies）。
 * robots.txt は 404（2026-08-24 時点）で、polite-fetch.ts はそれを「制限なし」と読む。
 * 利用条件（/cl.html「著作権・リンク等について」）は著作権法上の例外を除く無断転用の禁止とリンク自由だけで、
 * 機械的な取得を禁じる文言は無い。
 */
export const SHIMANE_HOST = "www.pref.shimane.lg.jp";
export const SHIMANE_ORIGIN = `https://${SHIMANE_HOST}`;
export const SHIMANE_ROSTER_URL = `${SHIMANE_ORIGIN}/gikai/gaido/meibo/tiku.html`;

export const SHIMANE_ASSEMBLY: Assembly = {
  id: "pref-32",
  kind: "prefectural",
  name: "島根県議会",
  prefCode: "32",
  sourceUrl: SHIMANE_ROSTER_URL,
};

/** 別ホストへは取りに行かない（許可リスト）。 */
export function resolveShimaneUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== SHIMANE_HOST) throw new Error(`URL not on ${SHIMANE_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}

/** `\s` は全角空白（U+3000）と &nbsp; の実体（U+00A0）も含む。 */
export function cleanText(s: string): string {
  return s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

const ERA_BASE = new Map([
  ["令和", 2018],
  ["平成", 1988],
]);

export function warekiYear(era: string, n: string): number {
  const num = n === "元" ? 1 : Number(n.normalize("NFKC"));
  if (!Number.isInteger(num) || num < 1) throw new Error(`bad wareki year ${era}${n}`);
  const base = ERA_BASE.get(era);
  if (base === undefined) throw new Error(`unknown era ${era}`);
  return base + num;
}

export const isoDate = (y: number, m: number, d: number): string => {
  if (m < 1 || m > 12 || d < 1 || d > 31) throw new Error(`date out of range ${y}-${m}-${d}`);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};
