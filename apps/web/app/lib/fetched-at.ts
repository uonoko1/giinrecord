import type { DatasetMeta } from "./data-contract";
import { formatDateTime } from "./format";

/** 会議録から作る記録（発言・委員会・衆議院の記名投票）の取得日時。会議録の検索サービスが止まった日は、ほかの記録より古い。 */
export function kokkaiFetchedAt(meta: DatasetMeta): string {
  return meta.sources.find((s) => s.url.startsWith("https://kokkai.ndl.go.jp/"))?.fetchedAt ?? meta.fetchedAt;
}

/** 国会の記録を並べるページの取得日時。 */
export function fetchedAtText(meta: DatasetMeta | null): string {
  if (!meta) return "データ未取得";
  const kokkai = kokkaiFetchedAt(meta);
  const older = kokkai === meta.fetchedAt ? "" : `（会議録からの記録は ${formatDateTime(kokkai)}）`;
  return `取得 ${formatDateTime(meta.fetchedAt)}${older}`;
}
