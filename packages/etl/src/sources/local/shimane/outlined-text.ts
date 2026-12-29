import { loadGlyphTable, readOutlinedPages } from "../outlined-text.ts";
import { readPages, type PageGeometry } from "../pdf-table.ts";

/** 令和5年9月の本の、輪郭の形と字の対応表（游ゴシック）。作り方は docs/research/local-assemblies.md の「島根県議会の令和5年9月」 */
const GLYPHS = loadGlyphTable(new URL("./outlined-glyphs.json", import.meta.url));

/** 文字の入った本はそのまま、字を輪郭だけで描いた本（2023-09）は形の表を引いて読む。その本は縦向きの用紙に表が横倒しで描いてある。 */
export async function readVotePages(bytes: Buffer): Promise<PageGeometry[]> {
  const pages = await readPages(bytes);
  return pages.length > 0 && pages.every((p) => p.items.length === 0) ? readOutlinedPages(bytes, GLYPHS, "sideways") : pages;
}
