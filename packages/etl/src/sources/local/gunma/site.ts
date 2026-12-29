import type { Assembly } from "@seiji-kiroku/shared";
import { cleanText, isoDate, warekiYear } from "../saga/site.ts";

export { cleanText, isoDate, warekiYear };

/**
 * 群馬県議会。取得先は県の公式ホストだけ（許可リスト）。HTML は UTF-8。
 *
 * robots.txt（105 B）が拒むのは `/koujisoutatsu/` と `/site/koujisoutatsu/` だけ。
 * 利用条件（`/page/15257.html`、更新日 2024年4月1日）は「無断で複製・転用することはできません」とし、
 * 情報の転載には承認を求めている。機械的な取得を禁じる文は無い。どちらも 2026-12-29 に取り直し、2026-09-13 の測定（#769）と同じ。
 * 県の文章は載せず、賛否という事実だけを出す（docs/DATA_CONTRACT.md「一次資料の取得と再公開（#537）」）。
 */
export const GUNMA_HOST = "www.pref.gunma.jp";
/** 測定（#769）で 340 回取って空のページが 1 つも返らなかった間隔。愛知の同じ作りのサイトは 2 秒で空を返した（#710） */
export const GUNMA_INTERVAL_MS = 7_000;
const GIKAI = `https://${GUNMA_HOST}/site/gikai`;

/** 選挙区別の議員一覧。氏名・ふりがな・会派・選挙区がそろう。Assembly.sourceUrl */
export const GUNMA_ROSTER_URL = `${GIKAI}/25704.html`;
/** 提出議案・賛否の状況。年ごとのページへのリンクが並ぶ */
export const GUNMA_INDEX_URL = `${GIKAI}/list27.html`;

export const GUNMA_ASSEMBLY: Assembly = {
  id: "pref-10",
  kind: "prefectural",
  name: "群馬県議会",
  prefCode: "10",
  sourceUrl: GUNMA_ROSTER_URL,
};

/** 絶対 URL にする。別ホストなら例外 */
export function resolveGunmaUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== GUNMA_HOST) throw new Error(`URL not on https://${GUNMA_HOST}: ${url.href}`);
  url.hash = "";
  return url.href;
}
