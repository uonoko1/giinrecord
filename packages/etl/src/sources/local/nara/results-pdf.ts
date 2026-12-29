import { readPages } from "../pdf-table.ts";
import type { MonthDay } from "./votes-pdf.ts";

/**
 * 奈良県議会「提出議案と議決結果」PDF の議決月日（#1273）。
 * 表決 PDF の見出しにもリンクにも議決日が無い会期（令和5年6月・12月）で使う。
 * 議案ごとの日付がすべて同じ日のときだけ返す。2 日以上あれば、どちらの議決か分からないので例外。
 */
export async function soleDecisionDate(bytes: Buffer): Promise<MonthDay> {
  const dates = new Set<string>();
  for (const page of await readPages(bytes)) {
    const text = [...page.items].sort((a, b) => b.y - a.y || a.x - b.x).map((i) => i.str).join("").replace(/\s+/g, "").normalize("NFKC");
    for (const m of text.matchAll(/(\d{1,2})月(\d{1,2})日/g)) dates.add(`${m[1]}-${m[2]}`);
  }
  if (dates.size !== 1) throw new Error(`提出議案と議決結果: expected one 議決月日, got ${dates.size} (${[...dates].join(" ")})`);
  const [month, day] = [...dates][0].split("-").map(Number);
  return { month, day };
}
