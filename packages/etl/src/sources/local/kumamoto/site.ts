import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 熊本県議会（#781）。取得先は県の公式ホストだけ。
 *
 * robots.txt（193 バイト）に `Disallow` の行は無い（2026-12-29 に取り直した。#781 のときと同じ内容）。
 * 利用条件 https://www.pref.kumamoto.jp/soshiki/1/56078.html （更新日 2020年11月2日。文面は #781 のときと同じ）は
 * 「著作権法上認められている適切な方法で利用する場合を除き、無断で複製・変更・使用等をすることはできません」と書き、
 * 機械的な取得を禁じる文は無い。公開するのは採決の賛否という事実だけ（docs/DATA_CONTRACT.md「一次資料の取得と再公開（#537）」）。
 */
export const KUMAMOTO_HOST = "www.pref.kumamoto.jp";
const ORIGIN = `https://${KUMAMOTO_HOST}`;

/** 全議員名簿（会派別）。1 ページに会派・氏名・フリガナ・選挙区・期数がある */
export const KUMAMOTO_ROSTER_URL = `${ORIGIN}/site/gikai/51859.html`;
/** 「採決結果等」。平成25年12月からの全会期が 1 ページに並ぶ */
export const KUMAMOTO_INDEX_URL = `${ORIGIN}/site/gikai/list4-16.html`;

export const KUMAMOTO_ASSEMBLY: Assembly = {
  id: "pref-43",
  kind: "prefectural",
  name: "熊本県議会",
  prefCode: "43",
  sourceUrl: KUMAMOTO_ROSTER_URL,
};

/** 絶対 URL にする。県の公式ホストの https でなければ例外 */
export function resolveKumamotoUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== KUMAMOTO_HOST) throw new Error(`URL not on https://${KUMAMOTO_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}
