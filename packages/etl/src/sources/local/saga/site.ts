import type { Assembly } from "@seiji-kiroku/shared";

/**
 * 佐賀県議会。取得先はこのホストだけ（許可リスト）。サイトは UTF-8（`textShiftJis` は要らない）。
 *
 * robots.txt は 2026-09-09・09-13・09-13 の 3 回とも同じ（219 B・md5 `844393c49b6a0e4fd019e5cfdb2d05b1`）。
 * `User-agent: *` の Disallow は先頭ワイルドカードの `Calendar` `Daily` `Weekly` `Yearly` の `.aspx`（大文字・小文字の 2 通りずつ）8 行だけで、
 * 議案等の審議結果・記事・賛否 PDF・議員一覧には 1 つも当たらない。取得のたびに読み直して従う（polite-fetch.ts）。
 *
 * 利用条件のページは無い（#765）。`/sitemap.html` を `利用案内|利用規約|著作権|免責|ポリシ|このサイト` で
 * 走査して 0 件、`/riyou.html` `/copyright.html` `/privacy.html` `/site_policy.html` は 404。
 * フッタは著作権表示 1 行（`Copyright© 2016 Saga Prefecture.All Rights Reserved.`）だけで、
 * 機械的な取得には触れていない。公開するのは賛否という事実で PDF の表現ではないので、
 * 事前照会なしで取る #537 の方針がそのまま当てはまる（docs/DATA_CONTRACT.md）。
 */
export const SAGA_HOST = "www.pref.saga.lg.jp";
export const SAGA_ORIGIN = `https://${SAGA_HOST}`;

/** 議員一覧（37 名、2026-09-13）。ふりがな・会派・選挙区・期数が 1 ページにそろう（青森・秋田と違い `kana` が取れる）。 */
export const SAGA_ROSTER_URL = `${SAGA_ORIGIN}/gikai/kiji00366725/index.html`;

/**
 * 議案等の審議結果（年の一覧）。賛否 PDF までは 5 階層下りる:
 * 年（`list06635`）→ 定例会/臨時会（`list06636` / `list06670`）→ 会期（`list06680`）
 * → 議案件名一覧表（`kiji003119791`）→ PDF。「議員ごとの採決結果」というリンク名は会期ページに出ない（#670）。
 */
export const SAGA_INDEX_URL = `${SAGA_ORIGIN}/gikai/list01707.html`;

export const SAGA_ASSEMBLY: Assembly = {
  id: "pref-41",
  kind: "prefectural",
  name: "佐賀県議会",
  prefCode: "41",
  sourceUrl: SAGA_ROSTER_URL,
};

/**
 * 全ページのヘッダに機械翻訳ミラー（`www.pref.saga.lg.jp.e.zg.hp.transer.com` など英・簡・繁・韓の 4 本。2026-09-13）へのリンクがある。
 * ホストは完全一致で見る。`endsWith(".pref.saga.lg.jp")` では `evil.pref.saga.lg.jp` が通る。
 */
export function resolveSagaUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:") throw new Error(`URL not https: ${url.href}`);
  if (url.host !== SAGA_HOST) throw new Error(`URL not on ${SAGA_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}

export function cleanText(s: string): string {
  return s
    .replace(/&nbsp;| /g, " ")
    .replace(/&amp;/g, "&")
    .replace(/[\s　]+/g, " ")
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
