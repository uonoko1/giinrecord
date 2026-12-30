import type { Assembly } from "@seiji-kiroku/shared";

/** 三重県議会。取得先はこのホストだけで、出力の sourceUrl もここに限る（validateLocalAssemblies）。 */
export const MIE_HOST = "www.pref.mie.lg.jp";
export const MIE_ORIGIN = `https://${MIE_HOST}`;
/** 選挙区別・５０音順の議員名簿。 */
export const MIE_ROSTER_INDEX_URL = `${MIE_ORIGIN}/KENGIKAI/08089011294.htm`;

export const MIE_ASSEMBLY: Assembly = {
  id: "pref-24",
  kind: "prefectural",
  name: "三重県議会",
  prefCode: "24",
  sourceUrl: MIE_ROSTER_INDEX_URL,
};

/** 別ホストへは取りに行かない（許可リスト）。 */
export function resolveMieUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== MIE_HOST) throw new Error(`URL not on ${MIE_HOST}: ${url.href}`);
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

export function warekiDate(era: string, y: string, m: string, d: string): string {
  const year = warekiYear(era, y);
  const month = Number(m.normalize("NFKC"));
  const day = Number(d.normalize("NFKC"));
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new Error(`date out of range ${era}${y}年${m}月${d}日`);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
