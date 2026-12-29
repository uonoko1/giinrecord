import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 沖縄県議会（#774）。取得先は県の公式ホストだけ。
 *
 * robots.txt は 404 で、`Disallow` の行は無い（2026-12-29 に取り直した。#619・#774 と同じ）。
 * 利用条件 https://www.pref.okinawa.lg.jp/about/1018114.html （更新日 2024年1月29日。文面は #774 のときと同じ）は
 * 「著作権法上認められた場合を除き、無断で転用・引用することはできません」と書き、機械的な取得を禁じる文は無い。
 * 公開するのは採決の賛否という事実だけ（docs/DATA_CONTRACT.md「一次資料の取得と再公開（#537）」）。
 */
export const OKINAWA_HOST = "www.pref.okinawa.lg.jp";
const ORIGIN = `https://${OKINAWA_HOST}`;

/** 議員名簿（五十音順）。1 ページに氏名・ふりがな・会派・選挙区がある */
export const OKINAWA_ROSTER_URL = `${ORIGIN}/kensei/gikai/1017039/1029763/1029769.html`;
/** 議会情報。年ごとのページへのリンクが並ぶ */
export const OKINAWA_INDEX_URL = `${ORIGIN}/kensei/gikai/1016839/index.html`;

export const OKINAWA_ASSEMBLY: Assembly = {
  id: "pref-47",
  kind: "prefectural",
  name: "沖縄県議会",
  prefCode: "47",
  sourceUrl: OKINAWA_ROSTER_URL,
};

/** 絶対 URL にする。県の公式ホストの https でなければ例外 */
export function resolveOkinawaUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== OKINAWA_HOST) throw new Error(`URL not on https://${OKINAWA_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}

/** 連続する空白（全角・&nbsp; を含む）を半角 1 つにし、前後を削る */
export const cleanText = (s: string): string => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[\s　]+/g, " ").trim();

/** `令和` + `７` → 2025。会期の年は令和だけ（平成の会期は任期の外） */
export function reiwaYear(n: string): number {
  const year = n === "元" ? 1 : Number(n.normalize("NFKC"));
  if (!Number.isInteger(year) || year < 1) throw new Error(`令和${n}年 が読めない`);
  return 2018 + year;
}
