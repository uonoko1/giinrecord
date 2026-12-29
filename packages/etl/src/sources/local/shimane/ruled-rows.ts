import { cluster, type HLine, type Item } from "../pdf-table.ts";

/**
 * 罫線のある本（2025-09 まで）の行。1 つの採決は 1 組の賛成者数を持つので、賛成の欄を区切る横線が採決の境になる。
 * 番号・件名・付託委員会・採決結果の欄は、1 つのセルが複数の採決にまたがることも（2025-05 第80号）、空のこともある。
 * どのセルも上下の罫線で囲まれているので、文字の近さではなく、セルが覆う行で割り当てる。
 */

/** 点 (x, y) を囲む上下の罫線。無ければ undefined。 */
function cellAt(hlines: readonly HLine[], x: number, y: number): { lo: number; hi: number } | undefined {
  const ys = hlines.filter((l) => l.x0 <= x && x <= l.x1).map((l) => l.y);
  const lo = Math.max(...ys.filter((v) => v < y));
  const hi = Math.min(...ys.filter((v) => v > y));
  return Number.isFinite(lo) && Number.isFinite(hi) ? { lo, hi } : undefined;
}

export const ruledCell = (it: Item, hlines: readonly HLine[]): { lo: number; hi: number } | undefined => cellAt(hlines, it.cx, it.cy);

/** 採決ごとの行の中心（上から）。`x` は賛成の欄の中、`top` は見出しの下端。罫線を描かない本では undefined。 */
export function ruledRows(hlines: readonly HLine[], x: number, top: number): number[] | undefined {
  const ys = cluster(hlines.filter((l) => l.x0 <= x && x <= l.x1 && l.y < top).map((l) => l.y)).reverse();
  if (ys.length < 2) return undefined;
  return ys.slice(1).map((y, i) => (ys[i] + y) / 2);
}

/** 文字の中心が罫線からこれより近ければ、どちらのセルのものか決まらない（実測でいちばん近い文字は 3.09pt。pt） */
const ON_RULE = 1;

/** 文字の入っているセルが覆う行。罫線に掛かった文字は落とす。 */
export function rowsInCell(hlines: readonly HLine[], it: Item, rows: readonly number[], page: number): number[] {
  const cell = ruledCell(it, hlines);
  const onRule = hlines.some((l) => l.x0 <= it.cx && it.cx <= l.x1 && Math.abs(l.y - it.cy) <= ON_RULE);
  const covered = cell && !onRule ? rows.filter((a) => cell.lo < a && a < cell.hi) : [];
  if (covered.length === 0) throw new Error(`page ${page}: "${it.str}" is not inside a ruled row（罫線の中に行が決まらなかった文字がある）`);
  return covered;
}
