import type { Item } from "./pdf-table.ts";

/**
 * 横書きの欄の文字を読む順に並べる（#1024）。11 県の番号・件名・議決結果の欄が使う。
 *
 * PDF の座標には丸め誤差があり、同じ行の文字でも y が最下位の桁だけ違うことがある。
 * y をそのまま比べると、`第` `4` `号` の並びが誤差で決まり `第号4` になる。
 * だから先に行を作り、行の中は x だけで並べる。
 */

/**
 * 上から順の行。行の先頭の文字との y の差が、文字の高さの半分に満たないものを同じ行とする。
 * 欄の中の折り返しは文字の高さ以上離れるので、別の行は混ざらない。
 */
export function textLines(items: readonly Item[]): Item[][] {
  const lines: Item[][] = [];
  for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && line[0].y - it.y < Math.max(Math.min(line[0].h, it.h), 1) / 2) line.push(it);
    else lines.push([it]);
  }
  return lines.map((line) => line.sort((a, b) => a.x - b.x));
}

/** 上の行から、行の中は左から繋ぐ（空白は除く） */
export const joinText = (items: readonly Item[]): string =>
  textLines(items).flat().map((i) => i.str).join("").replace(/[\s　]+/g, "");

/** 左から順の縦の並び。左端の x の差が文字の幅の半分に満たないものを同じ並びとし、中は上から（縦書きの見出し用） */
export function textColumns(items: readonly Item[]): Item[][] {
  const columns: Item[][] = [];
  for (const it of [...items].sort((a, b) => a.x - b.x || b.y - a.y)) {
    const column = columns.at(-1);
    if (column && it.x - column[0].x < Math.max(Math.min(column[0].w, it.w), 1) / 2) column.push(it);
    else columns.push([it]);
  }
  return columns.map((column) => column.sort((a, b) => b.y - a.y));
}
