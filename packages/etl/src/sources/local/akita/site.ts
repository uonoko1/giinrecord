import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 秋田県議会（#759）。取得先と、出力の sourceUrl はこのホストに限る（validateLocalAssemblies）。
 *
 * 県のサイト `www.pref.akita.lg.jp`（トップの `美の国あきたネットへ` のリンク先）とは別ホストで、
 * 滋賀（`www.shigaken-gikai.jp`、#741）と同じ形。
 * `scripts/ci/test/link-check.test.sh` の公式ドメインの許可に名指しで足してある。
 * 広いパターンにすると、誰でも取れるドメインが通る。
 *
 * robots.txt は 2026-09-07 / 09-12 / 09-13 のどれも 33 B で、全文が次の 2 行。
 *   User-agent: GPTBot
 *   Disallow: /
 * `giinrecord-etl` への Disallow は無く、賛否 PDF も議会のページも対象外。取得のたびに polite-fetch.ts が読んで従う。
 *
 * 利用条件の独立したページは無い（`/sitemap.html` の 11 本とトップページに「利用」「著作」「免責」のリンクが無い）。
 * 全ページのフッタにある次の 1 文だけで、機械的な取得には触れていない。
 *   Copyright(c)2018 AKITA Prefecture All Rights Reserved.
 *   各ページの記載記事、写真の無断転載を禁じます。
 * 公開するのは賛否という事実で、PDF の表現ではない。事務局への事前照会はしていない
 * （docs/DATA_CONTRACT.md「一次資料の取得と再公開（#537）」）。
 *
 * サイトは UTF-8（滋賀の `textShiftJis` は使わない）。
 */
export const AKITA_HOST = "pref.akita.gsl-service.net";
export const AKITA_ORIGIN = `https://${AKITA_HOST}`;

/**
 * 議員紹介。五十音別・選挙区別・委員会別・会派別の 4 つの一覧が 1 ページにある。
 * 定数 43 に対して 41 人（2026-09-13、欠員 2）。定数を議員数として使わない。
 */
export const AKITA_ROSTER_URL = `${AKITA_ORIGIN}/doc/2018042300017/`;

/**
 * 会期の索引は 2 段。HUB は最新年度ぶんと YEARS へのリンク、YEARS は平成18年〜前年の 20 の年度ページへのリンク。
 * カテゴリページ（`/category/category/gaiyou/`）の記事一覧は空なので使えない。
 */
export const AKITA_HUB_URL = `${AKITA_ORIGIN}/doc/2018051000199/`;
export const AKITA_YEARS_URL = `${AKITA_ORIGIN}/doc/2018051000205/`;

export const AKITA_ASSEMBLY: Assembly = {
  id: "pref-05",
  kind: "prefectural",
  name: "秋田県議会",
  prefCode: "05",
  sourceUrl: AKITA_ROSTER_URL,
};

/**
 * 同じ資料へのリンクが `http://` と `https://` で混在する（2026-09-13）。年度一覧の `/doc/2025021700027/`、
 * 議員紹介の `川邉隼之介`（3 つの `<a>` に割れ、2 つが http・1 つが https）。そろえないと同じ資料が
 * 2 つの URL に見え、重複除去も突き合わせも壊れる。ホストを確かめてから https にし、
 * ページ内の位置でしかないフラグメントは落とす。
 */
export function resolveAkitaUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.host !== AKITA_HOST) throw new Error(`URL not on ${AKITA_HOST}: ${url.href}`);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`URL not http(s): ${url.href}`);
  url.protocol = "https:";
  url.hash = "";
  return url.href;
}

export function cleanText(s: string): string {
  return s
    .replace(/&nbsp;| /g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[\s　]+/g, " ")
    .trim();
}

export function warekiYear(era: string, n: string): number {
  const num = n === "元" ? 1 : Number(n.normalize("NFKC"));
  if (!Number.isInteger(num) || num < 1) throw new Error(`bad wareki year ${era}${n}`);
  if (era === "令和") return 2018 + num;
  if (era === "平成") return 1988 + num;
  if (era === "昭和") return 1925 + num;
  throw new Error(`unknown era ${era}`);
}

export const isoDate = (y: number, m: number, d: number): string => {
  if (m < 1 || m > 12 || d < 1 || d > 31) throw new Error(`date out of range ${y}-${m}-${d}`);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};
