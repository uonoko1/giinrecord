import type { Assembly } from "@seiji-kiroku/shared";
import { cleanText, isoDate, warekiYear } from "../saga/site.ts";

export { cleanText, isoDate, warekiYear };

/**
 * 山梨県議会。取得先は県の公式ホストだけ（許可リスト）。HTML は UTF-8。
 *
 * robots.txt は 415 B・md5 `8b9997f02bf3837f03e256c3d7d626b9` で、SEO クローラ 11 種を名指しで拒むだけ（`User-agent: *` は無い）。
 * 利用条件（`/info/howto_site.html`）に機械的な取得を禁じる文は無い。どちらも 2026-12-29 に取り直し、2026-09-13 の測定（#782）と同じ。
 */
export const YAMANASHI_HOST = "www.pref.yamanashi.jp";
const ORIGIN = `https://${YAMANASHI_HOST}`;

/** 会派別名簿。氏名・ふりがな・会派。Assembly.sourceUrl */
export const YAMANASHI_ROSTER_URL = `${ORIGIN}/gikaisom/kaihabetu_meibo.html`;
/** 選挙区別議員一覧。選挙区と、定数・欠員の数 */
export const YAMANASHI_DISTRICT_URL = `${ORIGIN}/gikaisom/senkyokubetu_meibo.html`;
/** 定例会・臨時会の内容。1 ページに全会期 */
export const YAMANASHI_INDEX_URL = `${ORIGIN}/gikaisom/teireikainaiyo_index.html`;

export const YAMANASHI_ASSEMBLY: Assembly = {
  id: "pref-19",
  kind: "prefectural",
  name: "山梨県議会",
  prefCode: "19",
  sourceUrl: YAMANASHI_ROSTER_URL,
};

/** 絶対 URL にする。別ホストなら例外。フラグメントは落とす */
export function resolveYamanashiUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== YAMANASHI_HOST) throw new Error(`URL not on https://${YAMANASHI_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}
