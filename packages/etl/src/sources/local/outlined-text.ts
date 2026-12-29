import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { textLines } from "./cell-text.ts";
import { multiplyMatrix, type HLine, type Item, type Matrix, type PageGeometry, type VLine } from "./pdf-table.ts";

/**
 * 字を輪郭の図形だけで描いた本（DocuWorks が作る）を、ほかの本と同じ「位置つきの文字と罫線」にする。
 *
 * 輪郭を見て字を推し量ることはしない。輪郭の形ごとに字を書いた表（議会ごとの outlined-glyphs.json）を引き、表に無い形が 1 つでもあれば落とす。
 * 表は、文字コードつきで埋め込まれた同じ字体の輪郭と重ねて作る。作り方と実測は docs/research/local-assemblies.md の
 * 「島根県議会の令和5年9月」と「佐賀県議会の、字が輪郭だけで描かれた 5 会期」。
 */

/** 表の 1 つの形: 輪郭のハッシュ・始点から字の原点までの x と y・字の大きさ（pt） */
type Shape = [hash: string, dx: number, dy: number, em: number];
export type GlyphTable = ReadonlyMap<string, { char: string; dx: number; dy: number; em: number }>;

export function loadGlyphTable(url: URL): GlyphTable {
  const shapes = JSON.parse(readFileSync(url, "utf8")) as Record<string, Shape[]>;
  return new Map(Object.entries(shapes).flatMap(([char, list]) => list.map(([hash, dx, dy, em]) => [hash, { char, dx, dy, em }] as const)));
}

/** 用紙に置いた向き。`sideways` は、縦向きの用紙に表が横倒しで描いてある本 */
export type Facing = "upright" | "sideways";
type Box = [x0: number, y0: number, x1: number, y1: number];
/** 用紙の座標（CTM を掛けた後）を、表の向きの座標に起こす */
type Turn = (x: number, y: number) => [x: number, y: number];
const turnFor = (facing: Facing, pageWidth: number): Turn => (facing === "sideways" ? (x, y) => [y, pageWidth - x] : (x, y) => [x, y]);

/** 輪郭の座標の刻み（600 dpi の 1 点） */
const DOT = 0.12;
/** 太い罫線は細長い塗りで描かれている。字はいちばん大きい表題でも 10pt、罫線はいちばん短くて 22pt */
const LONGEST_GLYPH = 20;
const MAX_RULE = 2;
const OPERANDS: readonly number[] = [2, 2, 6, 4, 0];
const WHITE = "#ffffff";

/** 輪郭のハッシュ。始点からの差だけで作るので、置かれた場所によらない。 */
export function outlineHash(path: ArrayLike<number>): string {
  const steps: (number | string)[] = [];
  for (let i = 0; i < path.length;) {
    const op = path[i++];
    steps.push(`/${op}`);
    for (let j = 0; j < OPERANDS[op]; j += 2, i += 2) {
      steps.push(Math.round((path[i] - path[1]) / DOT), Math.round((path[i + 1] - path[2]) / DOT));
    }
  }
  return createHash("sha1").update(steps.join()).digest("hex").slice(0, 12);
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

const inside = (b: Box, x: number, y: number, slack = 0): boolean => b[0] - slack <= x && x <= b[2] + slack && b[1] - slack <= y && y <= b[3] + slack;

/** 1 ページぶんの図形を順に受け取り、字と罫線に分ける。 */
class OutlinedPage {
  private glyphs: Item[] = [];
  private readonly vlines: VLine[] = [];
  private readonly hlines: HLine[] = [];
  private lastBox: Box | undefined;
  private readonly pageNo: number;
  private readonly table: GlyphTable;
  private readonly turn: Turn;

  constructor(pageNo: number, table: GlyphTable, turn: Turn) {
    this.pageNo = pageNo;
    this.table = table;
    this.turn = turn;
  }

  /** 字より大きい図形は罫線しか無い */
  rule(box: Box): void {
    const [x0, y0, x1, y1] = box;
    if (x1 - x0 < MAX_RULE) this.vlines.push({ x: (x0 + x1) / 2, y0, y1 });
    else if (y1 - y0 < MAX_RULE) this.hlines.push({ y: (y0 + y1) / 2, x0, x1 });
    else this.fail(box, "字でも罫線でもない図形がある");
  }

  /** 白い箱は、先に描いた字を隠す（印刷に出ないページ番号など） */
  cover(box: Box): void {
    this.glyphs = this.glyphs.filter((g) => !inside(box, g.cx, g.cy));
  }

  /** 太字は、塗った字の輪郭を線でなぞって太らせてある。なぞる字が無ければ、読み方の分からない図形 */
  embolden(box: Box): void {
    const b = this.lastBox;
    if (!b || !inside(b, box[0], box[1], DOT) || !inside(b, box[2], box[3], DOT)) this.fail(box, "字に重ならない線がある");
  }

  glyph(path: ArrayLike<number>, ctm: Matrix, box: Box): void {
    const hash = outlineHash(path);
    const [startX, startY] = this.turn(path[1] + ctm[4], path[2] + ctm[5]);
    const shape = this.table.get(hash);
    if (!shape) throw new Error(`page ${this.pageNo}: 字の輪郭 ${hash}（x=${startX.toFixed(1)} y=${startY.toFixed(1)}）が outlined-glyphs.json に無い`);
    this.lastBox = box;
    const { char: str, em: h } = shape;
    const [x, y] = [startX + shape.dx, startY + shape.dy];
    const last = this.glyphs.at(-1);
    // 太字は、同じ字の太らせた輪郭を同じ所にもう一度塗る本もある
    if (last?.str === str && Math.abs(last.x - x) < DOT && Math.abs(last.y - y) < DOT) return;
    const w = box[2] - x;
    this.glyphs.push({ str, x, y, w, h, cx: x + w / 2, cy: y + h / 2 });
  }

  private fail(box: Box, what: string): never {
    throw new Error(`page ${this.pageNo}: ${what}（${box.map((v) => v.toFixed(1)).join(" ")}）`);
  }

  geometry(): PageGeometry {
    return { items: joinRuns(this.glyphs, this.vlines), vlines: this.vlines, hlines: this.hlines };
  }
}

function readPage(page: OutlinedPage, turn: Turn, fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>): void {
  let state: { ctm: Matrix; white: boolean } = { ctm: [1, 0, 0, 1, 0, 0], white: false };
  const stack: (typeof state)[] = [];
  for (let k = 0; k < fnArray.length; k++) {
    const args = argsArray[k];
    switch (fnArray[k]) {
      case OPS.save: stack.push(state); break;
      case OPS.restore: state = stack.pop() ?? state; break;
      case OPS.transform: state = { ...state, ctm: multiplyMatrix(state.ctm, args as ArrayLike<number>) }; break;
      case OPS.setFillRGBColor:
      case OPS.setStrokeRGBColor: state = { ...state, white: (args as unknown[])[0] === WHITE }; break;
      case OPS.showText: throw new Error("文字コードから字に戻せない字がある（ToUnicode 無し。#689）");
      case OPS.constructPath: {
        const [paint, [path], bounds] = args as [number, [ArrayLike<number>], ArrayLike<number>];
        if (paint === OPS.endPath) break; // 切り抜きの枠。何も描かない
        const { ctm, white } = state;
        const [ax, ay] = turn(bounds[0] + ctm[4], bounds[1] + ctm[5]);
        const [bx, by] = turn(bounds[2] + ctm[4], bounds[3] + ctm[5]);
        const box: Box = [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)];
        if (white) page.cover(box);
        else if (Math.max(box[2] - box[0], box[3] - box[1]) > LONGEST_GLYPH) page.rule(box);
        else if (paint === OPS.stroke) page.embolden(box);
        else page.glyph(path, ctm, box);
      }
    }
  }
}

/** 字を輪郭だけで描いた本を読む。文字の入った本に使ってはいけない（図形の字は 1 つも無いので、表に無い形で落ちる）。 */
export async function readOutlinedPages(bytes: Buffer, table: GlyphTable, facing: Facing): Promise<PageGeometry[]> {
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    const doc = await task.promise;
    const pages: PageGeometry[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const source = await doc.getPage(n);
      const { fnArray, argsArray } = await source.getOperatorList();
      const turn = turnFor(facing, source.view[2]);
      const page = new OutlinedPage(n, table, turn);
      readPage(page, turn, fnArray, argsArray);
      pages.push(page.geometry());
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
