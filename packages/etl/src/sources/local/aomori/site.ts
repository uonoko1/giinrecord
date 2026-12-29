import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 青森県議会（#750）。取得先も出力の sourceUrl もこのホストだけ。サイトは UTF-8（滋賀の `textShiftJis` は使わない）。
 *
 * robots.txt（#529 が 2026-09-07、#743・#749 が 2026-09-13 に取得。いずれも 97 B、md5 `d453536df0011b2e9cf5e30483f3f703`）:
 *   User-Agent: *
 *   Disallow: /kensei/kojisotatsu/
 *   User-agent: ndl-japan
 *   Allow: /kensei/kojisotatsu/
 * 議決結果 PDF（`/soshiki/gikai/files/*.pdf`）も議会のページも Disallow の下ではない。
 *
 * 利用条件（`/contents/copyright.html`、更新日付 2021年4月1日、12,411 B。#743 が取り直して不変を確認）の該当部分:
 *   「これらの情報については、青森県または第三者が著作権を有しており、「私的利用のための複製」や
 *     「引用」など著作権法上認められた場合を除き、無断で複製・転用することはできません。」
 * 機械的な取得を名指しで禁じる文言は無い。公開するのは採決の賛否という事実で、PDF の表現ではない
 * （docs/DATA_CONTRACT.md「一次資料の取得と再公開（#537）」）。
 */
export const AOMORI_HOST = "www.pref.aomori.lg.jp";
export const AOMORI_ORIGIN = `https://${AOMORI_HOST}`;
/** 会派別の議員紹介。46 人（定数 48、欠員がある） */
export const AOMORI_ROSTER_URL = `${AOMORI_ORIGIN}/soshiki/gikai/giin-kaiha.html`;
/** 選挙区別の議員紹介。会派別ページに無い選挙区だけをここから補う */
export const AOMORI_DISTRICT_URL = `${AOMORI_ORIGIN}/soshiki/gikai/giin-senkyoku.html`;
/** 全会期の PDF リンクが 1 ページに並ぶ。ファイル名に規則が無い（#529 が 37 通りの綴りを数えた）ので URL を組み立てない */
export const AOMORI_INDEX_URL = `${AOMORI_ORIGIN}/soshiki/gikai/katsudo-shinsakekka.html`;

export const AOMORI_ASSEMBLY: Assembly = {
  id: "pref-02",
  kind: "prefectural",
  name: "青森県議会",
  prefCode: "02",
  sourceUrl: AOMORI_ROSTER_URL,
};

/** 別ホスト・http は例外（取得先の許可リスト）。フラグメントは落とす。 */
export function resolveAomoriUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== AOMORI_HOST) throw new Error(`URL not on ${AOMORI_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}

/** `\s` は全角空白と NBSP を含む。 */
export function cleanText(s: string): string {
  return s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

const ERA_BASE = new Map([
  ["令和", 2018],
  ["平成", 1988],
  ["昭和", 1925],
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
