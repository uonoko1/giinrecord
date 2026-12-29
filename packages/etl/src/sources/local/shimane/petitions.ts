import { cluster, readPages, type Item } from "../pdf-table.ts";
import { isoDate, resolveShimaneUrl, SHIMANE_ORIGIN, warekiYear } from "./site.ts";
import { linkText, pageContent } from "./sessions.ts";
import type { ResultRow } from "./votes-pdf.ts";

/** 県議会「請願・陳情の審査状況」。請願の議決日は、会期ごとの「議決結果一覧」には無く、ここの PDF にだけある。 */
export const PETITION_INDEX_URL = `${SHIMANE_ORIGIN}/gikai/ugoki/petition/`;

/** 1 本の PDF が受け持つ年度（両端を含む）。受理番号は任期ごとに 1 から振り直される。 */
export interface PetitionPdf { fromYear: number; toYear: number; url: string }

/** NFKC 後の「令和5年度から令和8年度の請願の議決結果」 */
const PETITION_PDF_TEXT = /^(令和|平成)(\d+|元)年度から(令和|平成)(\d+|元)年度の請願の議決結果/;

export function parsePetitionIndex(html: string, baseUrl: string): PetitionPdf[] {
  const pdfs = pageContent(html, baseUrl).querySelectorAll("a").flatMap((a) => {
    const m = linkText(a).match(PETITION_PDF_TEXT);
    const href = a.getAttribute("href") ?? "";
    if (!m || !/\.pdf$/i.test(href)) return [];
    return [{ fromYear: warekiYear(m[1], m[2]), toYear: warekiYear(m[3], m[4]), url: resolveShimaneUrl(href, baseUrl) }];
  });
  if (pdfs.length === 0) throw new Error(`${baseUrl}: no 請願の議決結果 PDF found`);
  return pdfs;
}

/** その会期の年度を受け持つ PDF。まだ公表されていなければ undefined。 */
export function petitionPdfFor(pdfs: readonly PetitionPdf[], session: { year: number; month: number }): PetitionPdf | undefined {
  const fiscalYear = session.month >= 4 ? session.year : session.year - 1;
  return pdfs.find((p) => p.fromYear <= fiscalYear && fiscalYear <= p.toYear);
}

const DECIDED = /^R(\d+)\.(\d+)\.(\d+)$/;
/** 結果の欄の「採択」と「R5.7.6」の 2 段は、受理番号の高さから最大 10.1pt。受理番号どうしは最小 32.9pt 離れている（実測）。 */
const HALF_ROW = 12;

const text = (items: readonly Item[]): string => items.map((i) => i.str).join("").normalize("NFKC").replace(/\s/g, "");

/** 「請願の議決結果」PDF から、請願番号（「請願第17号」）→ 議決日・議決結果。まだ議決していない請願は入らない。 */
export async function parsePetitionResults(bytes: Buffer): Promise<Map<string, ResultRow>> {
  const out = new Map<string, ResultRow>();
  for (const [p, { items }] of (await readPages(bytes)).entries()) {
    const at = `請願の議決結果 page ${p + 1}`;
    const head = items.find((i) => text([i]) === "結果");
    const received = items.find((i) => text([i]) === "年月日");
    if (!head || !received) throw new Error(`${at}: header not found`);
    const resultItems = items.filter((i) => i.x > head.x - 15 && i.y < head.y - HALF_ROW);
    const numbers = items.filter((i) => i.x + i.w < received.x && i.y < head.y - HALF_ROW && /^\d+$/.test(text([i])));
    let read = 0;
    for (const n of numbers) {
      const cell = resultItems.filter((i) => Math.abs(i.y - n.y) < HALF_ROW).sort((a, b) => b.y - a.y || a.x - b.x);
      if (cell.length === 0) continue;
      const lines = cluster(cell.map((i) => i.y)).sort((a, b) => b - a).map((y) => text(cell.filter((i) => Math.abs(i.y - y) < 2)));
      const number = `請願第${text([n])}号`;
      const d = lines.at(-1)!.match(DECIDED);
      if (!d || lines.length !== 2) throw new Error(`${at} ${number}: 結果 "${lines.join(" / ")}" is not 採択 / R5.7.6`);
      if (out.has(number)) throw new Error(`${at} ${number}: listed twice`);
      out.set(number, { date: isoDate(warekiYear("令和", d[1]), Number(d[2]), Number(d[3])), result: lines[0] });
      read += cell.length;
    }
    if (read !== resultItems.length) throw new Error(`${at}: ${resultItems.length - read} 結果 items belong to no 受理番号`);
  }
  if (out.size === 0) throw new Error("請願の議決結果: no rows found");
  return out;
}
