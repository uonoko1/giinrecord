import type { Assembly } from "@seiji-kiroku/shared";
import { cleanText, isoDate, warekiYear } from "../saga/site.ts";

export { cleanText, isoDate, warekiYear };

/**
 * 大分県議会。取得先は県の公式ホストだけ（許可リスト）。HTML は UTF-8。
 *
 * robots.txt は無い（404）。利用条件（`/site/userguide/menseki.html`、更新日 2009年10月1日）に機械的な取得を禁じる文は無い。
 * どちらも 2026-12-29 に取り直し、2026-09-13 の測定（#780）と同じ。
 * 同じページに「トップページ以外のページへのリンクを希望される場合は，それぞれ担当課へお問い合わせ願います」とある。
 */
export const OITA_HOST = "www.pref.oita.jp";
const GIKAI = `https://${OITA_HOST}/site/gikai`;

/** 選挙区別名簿。氏名・ふりがな・会派・選挙区がそろう。Assembly.sourceUrl */
export const OITA_ROSTER_URL = `${GIKAI}/giin-senkyokubetsu.html`;
/** 提出議案と議決結果。直近の会期だけが並ぶ */
export const OITA_INDEX_URL = `${GIKAI}/list10000-10040.html`;
/** 提出議案と議決結果（過去の情報）。前の年までの全会期の表 */
export const OITA_PAST_INDEX_URL = `${GIKAI}/giantokekka-kako.html`;

export const OITA_ASSEMBLY: Assembly = {
  id: "pref-44",
  kind: "prefectural",
  name: "大分県議会",
  prefCode: "44",
  sourceUrl: OITA_ROSTER_URL,
};

/** 絶対 URL にする。別ホストなら例外。議員の紹介は 1 ページに何人も並ぶので、フラグメントは残す */
export function resolveOitaUrl(href: string, base: string): string {
  const url = new URL(href.trim(), base);
  if (url.protocol !== "https:" || url.host !== OITA_HOST) throw new Error(`URL not on https://${OITA_HOST}: ${url.href}`);
  return url.href;
}
