import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { CMAP_OPTIONS } from "./pdf-cmap.ts";

/**
 * 地方議会の表決 PDF に共通の幾何: 位置つきの文字と、細い矩形として描かれた罫線を読むだけ。
 * どの線が列・行の境界かはレイアウト次第なので、各議会の votes-pdf.ts が決める。
 * 文字の位置を推定で並べ替えない。罫線で区切られたセルに文字の中心が入るかだけで置く。
 */
export interface Item { str: string; x: number; y: number; w: number; h: number; cx: number; cy: number }
export interface VLine { x: number; y0: number; y1: number }
export interface HLine { y: number; x0: number; x1: number }
/** オペレータ列だけから作れる部分。`kochi/glyphs.ts` / `mie/glyphs.ts` はページを持たずにこれを組み立てる。 */
export interface PageGeometry { items: Item[]; vlines: VLine[]; hlines: HLine[] }

/**
 * `readPages` が返すページ。`/Rotate 90` のページ（青森など）でも座標は回転を打ち消す前のまま。
 * 打ち消すと既存の議会の出力が変わるので、宣言された事実だけを渡し、直すかは議会ごとに決める。
 */
export interface RotatedPageGeometry extends PageGeometry {
  /** ページの `/Rotate`（度）。座標には反映していない */
  rotate: number;
  /** ページの MediaBox（`[x0, y0, x1, y1]`）。回転を打ち消すときに幅・高さが要る */
  view: readonly [number, number, number, number];
}

/** 境界からこの距離以内にある文字は、どちらのセルか分からないので置かない。 */
export const EDGE = 1.0;
/** 同じ罫線が二重に描かれているとみなす距離。 */
export const EPS = 1.5;

/** PDF の変換行列 [a, b, c, d, e, f]。 */
export type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `cm` は今の CTM の前に掛かるので、新しい CTM は `m × ctm`（PDF 仕様 8.3.3）。 */
export function multiplyMatrix(ctm: Matrix, m: ArrayLike<number>): Matrix {
  return [
    m[0] * ctm[0] + m[1] * ctm[2],
    m[0] * ctm[1] + m[1] * ctm[3],
    m[2] * ctm[0] + m[3] * ctm[2],
    m[2] * ctm[1] + m[3] * ctm[3],
    m[4] * ctm[0] + m[5] * ctm[2] + ctm[4],
    m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
  ];
}

/**
 * 矩形 [x0, y0, x1, y1] に行列を掛けた軸平行の外接矩形（左下・右上）。
 * せん断や回転が入ると対角の 2 隅では端を取り落とすので、4 隅すべてを見る。
 */
export function applyMatrix(m: Matrix, rect: ArrayLike<number>): [number, number, number, number] {
  const [a, b, c, d, e, f] = m;
  const corners = [[rect[0], rect[1]], [rect[2], rect[1]], [rect[2], rect[3]], [rect[0], rect[3]]];
  const xs = corners.map(([px, py]) => a * px + c * py + e);
  const ys = corners.map(([px, py]) => b * px + d * py + f);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export interface ReadLinesOptions {
  /**
   * 1 回の `constructPath` に入った複数のサブパスを 1 本ずつの線として読むか（既定 `false`、Issue #867）。
   * 佐賀は字の輪郭を塗りのパスで描くので、割ると字の画が短い罫線として拾われ、列がずれる。
   * 塗り方では三重の罫線と区別できないため、議会ごとに選ぶ（今 `true` なのは三重だけ）。
   */
  splitBatchedPaths?: boolean;
  /**
   * この太さ（pt）未満の矩形を罫線とみなす（既定 2）。
   * 奈良の令和5年6月〜令和6年9月は外枠と会派の境の太線がちょうど 2pt 強で、既定では表の枠が消える（#1273）。
   */
  maxRuleThickness?: number;
}

/**
 * オペレータ列から罫線（細い矩形）を読む。`constructPath` の座標は CTM を掛ける前なので、
 * `q` / `Q` / `cm` を辿って掛ける。掛けないと線が同じ位置に潰れ、別人の列に票が落ちる（Issue #693）。
 * pdfjs 6.2.108 の `OPS` に `setTransform` は無いので辿らない。
 * 配列 2 本で受けるのは、PDF を用意せずに入れ子の `q` / `Q` をテストするため。
 */
export function readLines(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, options: ReadLinesOptions = {}): { vlines: VLine[]; hlines: HLine[] } {
  const { splitBatchedPaths = false, maxRuleThickness = 2 } = options;
  const vlines: VLine[] = [];
  const hlines: HLine[] = [];
  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];
  for (let k = 0; k < fnArray.length; k++) {
    const fn = fnArray[k];
    if (fn === OPS.save) { stack.push(ctm); continue; }
    if (fn === OPS.restore) { ctm = stack.pop() ?? IDENTITY; continue; }
    if (fn === OPS.transform) { ctm = multiplyMatrix(ctm, argsArray[k] as ArrayLike<number>); continue; }
    if (fn !== OPS.constructPath) continue;
    const args = argsArray[k] as unknown[];
    const minMax = args[2] as ArrayLike<number> | undefined;
    if (!minMax || minMax.length < 4) continue;
    for (const rect of (splitBatchedPaths ? splitSubpaths(args[1]) : undefined) ?? [minMax]) {
      const [x0, y0, x1, y1] = applyMatrix(ctm, rect);
      const w = x1 - x0;
      const h = y1 - y0;
      if (w < maxRuleThickness && h > 5) vlines.push({ x: (x0 + x1) / 2, y0, y1 });
      else if (h < maxRuleThickness && w > 5) hlines.push({ y: (y0 + y1) / 2, x0, x1 });
    }
  }
  return { vlines, hlines };
}

const MOVE_TO = 0;
const CLOSE_PATH = 4;
/** pdfjs の path バッファの描画命令（`pdf.worker.mjs` の `DrawOPS`。公開 API に無い）→ 後続の数値の個数。 */
const DRAW_OP_OPERANDS: ReadonlyMap<number, number> = new Map([
  [MOVE_TO, 2], [1 /* lineTo */, 2], [2 /* curveTo */, 6], [3 /* quadraticCurveTo */, 4], [CLOSE_PATH, 0],
]);

/**
 * `constructPath` の path バッファ（pdfjs は `[buffer]` で包んで渡す）をサブパスごとの外接矩形に割る。
 * pdfjs は複数の path を 1 回に畳むので、`minMax` だけでは罫線が 1 つの大きな矩形に潰れる。
 * 知らない命令や途中で切れたバッファは `undefined` を返して `minMax` に戻す。
 * 数値の個数を読み違えると座標でない値を座標として読むので、拾わない側に倒す。
 */
function splitSubpaths(raw: unknown): number[][] | undefined {
  const wrapped = raw as ArrayLike<unknown> | undefined;
  if (!wrapped || wrapped.length !== 1) return undefined;
  const buf = wrapped[0] as ArrayLike<number> | undefined;
  if (!buf || typeof buf.length !== "number" || buf.length === 0) return undefined;
  const out: number[][] = [];
  let box: number[] | undefined;
  const flush = (): void => {
    if (box) out.push(box);
    box = undefined;
  };
  for (let i = 0; i < buf.length;) {
    const op = buf[i++];
    const operands = DRAW_OP_OPERANDS.get(op);
    if (operands === undefined || i + operands > buf.length) return undefined;
    // moveTo は閉じずに次の線を始めることがあるので、ここでも区切る
    if (op === MOVE_TO) flush();
    // 曲線は制御点の凸包に収まるので、制御点も箱に入れれば足りる
    for (let j = 0; j < operands; j += 2) {
      const x = buf[i + j];
      const y = buf[i + j + 1];
      box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y];
    }
    i += operands;
    if (op === CLOSE_PATH) flush();
  }
  flush();
  return out.length === 0 ? undefined : out;
}

/**
 * PDF の各ページの文字と罫線を読む。CMap を渡さないと古いフォントの本で
 * getTextContent が例外なしに 1 文字も返さない（Issue #922、`./pdf-cmap.ts`）。
 */
export async function readPages(bytes: Buffer, options: ReadLinesOptions = {}): Promise<RotatedPageGeometry[]> {
  const loadingTask = getDocument({ data: new Uint8Array(bytes), verbosity: 0, ...CMAP_OPTIONS });
  const doc = await loadingTask.promise;
  const out: RotatedPageGeometry[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const it of content.items) {
        if (!("str" in it)) continue;
        // 私用領域（外字）は読めないので 〓 にする（原文に無い文字を作らない）
        const str = it.str.replace(/[\uE000-\uF8FF]/g, "〓");
        if (str.trim() === "") continue;
        const x = it.transform[4];
        const y = it.transform[5];
        items.push({ str, x, y, w: it.width, h: it.height, cx: x + it.width / 2, cy: y + it.height / 2 });
      }
      const ops = await page.getOperatorList();
      const { vlines, hlines } = readLines(ops.fnArray, ops.argsArray, options);
      const view = page.view as number[];
      out.push({ items, vlines, hlines, rotate: page.rotate, view: [view[0], view[1], view[2], view[3]] });
    }
  } finally {
    await loadingTask.destroy();
  }
  return out;
}

/** 近い値（eps 以内）をまとめて昇順に。二重線・分割して描かれた線を 1 本にする。 */
export function cluster(values: number[], eps = EPS): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length && Math.abs(out[out.length - 1] - v) <= eps) out[out.length - 1] = (out[out.length - 1] + v) / 2;
    else out.push(v);
  }
  return out;
}

/** 値が bounds のどの区間にあるか。境界の EDGE 以内なら undefined（置かない）。 */
export function bandIndex(bounds: number[], v: number): number | undefined {
  for (let i = 0; i + 1 < bounds.length; i++) {
    const lo = Math.min(bounds[i], bounds[i + 1]);
    const hi = Math.max(bounds[i], bounds[i + 1]);
    if (v > lo + EDGE && v < hi - EDGE) return i;
  }
  return undefined;
}

export const within = (v: number, lo: number, hi: number): boolean => v > Math.min(lo, hi) && v < Math.max(lo, hi);

/**
 * 縦書きの文字列を上から順に結合する。1.5 文字ぶん以上空いていれば半角空白を 1 つ挟む。
 * 今の呼び手は並んだ状態で渡すので並べ替えは効いていないが、新しい議会が列を分けずに渡しても
 * 崩れないよう残す（順序は test/pdf-table.test.ts が直接固定している。Issue #640）。
 */
export function joinVertical(chars: Item[]): string {
  const sorted = [...chars].sort((a, b) => b.y - a.y || a.x - b.x);
  let out = "";
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0) {
      const gap = sorted[i - 1].y - sorted[i].y;
      const step = Math.max(sorted[i].h, sorted[i - 1].h, 1);
      if (gap > step * 1.5) out += " ";
    }
    out += sorted[i].str;
  }
  return out.trim();
}
