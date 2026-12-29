import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { textLines } from "../cell-text.ts";
import { multiplyMatrix, readPages, type HLine, type Item, type Matrix, type PageGeometry, type VLine } from "../pdf-table.ts";

/**
 * 字を輪郭の塗りつぶしだけで描いた本（2023-09。DocuWorks）を、ほかの本と同じ「位置つきの文字と罫線」にする。
 *
 * 輪郭を見て字を推し量ることはしない。輪郭の形ごとに字を書いた表（outlined-glyphs.json）を引き、表に無い形が 1 つでもあれば落とす。
 * 表は、県のほかの賛否 PDF が文字コードつきで埋め込んでいる同じ字体（游ゴシック）の輪郭と重ねて作った。
 * 作り方と、どの形も 1 字だけに決まった実測は docs/research/local-assemblies.md の「島根県議会の令和5年9月」。
 */

/** 表の 1 つの形: 輪郭のハッシュ・始点から字の原点までの x と y・字の大きさ（pt） */
type Shape = [hash: string, dx: number, dy: number, em: number];
const SHAPES = JSON.parse(readFileSync(new URL("./outlined-glyphs.json", import.meta.url), "utf8")) as Record<string, Shape[]>;
const BY_HASH = new Map(Object.entries(SHAPES).flatMap(([char, shapes]) => shapes.map(([hash, dx, dy, em]) => [hash, { char, dx, dy, em }] as const)));

/** 輪郭の座標の刻み（600 dpi の 1 点） */
const DOT = 0.12;
/** 太い罫線は細長い塗りで描かれている。字はいちばん大きい表題でも 10pt、罫線はいちばん短くて 33pt */
const LONGEST_GLYPH = 20;
const MAX_RULE = 2;
const OPERANDS: readonly number[] = [2, 2, 6, 4, 0];

interface Outline { hash: string; x: number; y: number; right: number }

/** 始点からの差だけで作るので、置かれた場所によらない。用紙は縦向きで字が横倒しなので、ここで表の向きに起こす。 */
export function readOutline(path: ArrayLike<number>, ctm: Matrix, pageWidth: number): Outline {
  const [startX, startY] = [path[1], path[2]];
  const steps: (number | string)[] = [];
  let top = startY;
  for (let i = 0; i < path.length;) {
    const op = path[i++];
    steps.push(`/${op}`);
    for (let j = 0; j < OPERANDS[op]; j += 2, i += 2) {
      steps.push(Math.round((path[i] - startX) / DOT), Math.round((path[i + 1] - startY) / DOT));
      top = Math.max(top, path[i + 1]);
    }
  }
  const hash = createHash("sha1").update(steps.join()).digest("hex").slice(0, 12);
  return { hash, x: startY + ctm[5], y: pageWidth - startX - ctm[4], right: top + ctm[5] };
}

/** 横に続く字を 1 つの文字列にする。間が空くか、縦の罫線があれば切る。 */
function joinRuns(glyphs: readonly Item[], vlines: readonly VLine[]): Item[] {
  return textLines(glyphs).flatMap((line) => {
    const runs: Item[] = [];
    for (const g of line) {
      const last = runs.at(-1);
      const apart = !last || g.x - (last.x + last.w) > g.h * 0.9;
      if (apart || vlines.some((v) => last.cx < v.x && v.x < g.cx && v.y0 < g.cy && g.cy < v.y1)) { runs.push({ ...g }); continue; }
      const w = g.x + g.w - last.x;
      runs[runs.length - 1] = { ...last, str: last.str + g.str, w, cx: last.x + w / 2 };
    }
    return runs;
  });
}

async function readOutlinedPages(bytes: Buffer): Promise<PageGeometry[]> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const doc = await task.promise;
    const pages: PageGeometry[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const ops = await page.getOperatorList();
      pages.push(outlinedPage(ops.fnArray, ops.argsArray, page.view[2], n));
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

function outlinedPage(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, pageWidth: number, pageNo: number): PageGeometry {
  const glyphs: Item[] = [];
  const vlines: VLine[] = [];
  const hlines: HLine[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  const stack: Matrix[] = [];
  for (let k = 0; k < fnArray.length; k++) {
    if (fnArray[k] === OPS.save) stack.push(ctm);
    else if (fnArray[k] === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fnArray[k] === OPS.transform) ctm = multiplyMatrix(ctm, argsArray[k] as ArrayLike<number>);
    if (fnArray[k] !== OPS.constructPath) continue;
    const [paint, [path], box] = argsArray[k] as [number, [ArrayLike<number>], ArrayLike<number>];
    const [x0, y0, x1, y1] = [box[0] + ctm[4], box[1] + ctm[5], box[2] + ctm[4], box[3] + ctm[5]];
    if (paint === OPS.stroke || Math.max(x1 - x0, y1 - y0) > LONGEST_GLYPH) {
      if (x1 - x0 < MAX_RULE) hlines.push({ y: pageWidth - (x0 + x1) / 2, x0: y0, x1: y1 });
      else if (y1 - y0 < MAX_RULE) vlines.push({ x: (y0 + y1) / 2, y0: pageWidth - x1, y1: pageWidth - x0 });
      else throw new Error(`page ${pageNo}: 字でも罫線でもない図形がある（${[x0, y0, x1, y1].map((v) => v.toFixed(1)).join(" ")}）`);
      continue;
    }
    const outline = readOutline(path, ctm, pageWidth);
    const shape = BY_HASH.get(outline.hash);
    if (!shape) throw new Error(`page ${pageNo}: 字の輪郭 ${outline.hash}（x=${outline.x.toFixed(1)} y=${outline.y.toFixed(1)}）が outlined-glyphs.json に無い`);
    const { char: str, em: h } = shape;
    const [x, y] = [outline.x + shape.dx, outline.y + shape.dy];
    const w = outline.right - x;
    glyphs.push({ str, x, y, w, h, cx: x + w / 2, cy: y + h / 2 });
  }
  return { items: joinRuns(glyphs, vlines), vlines, hlines };
}

/** 文字の入った本はそのまま、字を輪郭だけで描いた本は形の表を引いて読む。 */
export async function readVotePages(bytes: Buffer): Promise<PageGeometry[]> {
  const pages = await readPages(bytes);
  return pages.length > 0 && pages.every((p) => p.items.length === 0) ? readOutlinedPages(bytes) : pages;
}
