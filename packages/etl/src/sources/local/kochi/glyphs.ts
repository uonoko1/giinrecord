import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { CMAP_OPTIONS } from "../pdf-cmap.ts";
import { multiplyMatrix, readLines, type Matrix, type PageGeometry, type Item } from "../pdf-table.ts";

/**
 * 高知の会期 PDF をオペレータ列から読む（Issue #220）。
 *
 * getTextContent は別々の Tm ＋ Tj で置かれた文字を 1 つのテキストにまとめることがあり、
 * 賛否 1 行ぶんの記号が 1 テキストになると列が分からなくなる。この PDF は 1 文字ずつ位置を明示して
 * 置いているので、オペレータ列を歩けば 1 文字ごとの正確な位置が取れる。
 *
 * 読み方を検証できない形は推測せず例外にする（黙って別の議員の列に記号を入れない。#569）。
 * 徳島の表決 PDF も同じ理由でこれを使う（#1273）。沖縄は、罫線をまたいで 1 つになった番号と件名を分けるために使う（#774）。
 * 罫線は pdf-table.ts の readLines に任せる（CTM の掛け方を 1 か所に置く。#693 / #700）。
 */
export async function readGlyphPages(bytes: Buffer): Promise<PageGeometry[]> {
  const loadingTask = getDocument({ data: new Uint8Array(bytes), verbosity: 0, ...CMAP_OPTIONS });
  const doc = await loadingTask.promise;
  const out: PageGeometry[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const ops = await page.getOperatorList();
      out.push(readGlyphPageOps(ops.fnArray, ops.argsArray, i));
    }
  } finally {
    await loadingTask.destroy();
  }
  return out;
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

const isIdentity = (m: Matrix): boolean => m.every((v, i) => v === IDENTITY[i]);

/**
 * 文字の位置にも見え方にも効かない演算子。ここに無い演算子は例外にする（allowlist。#717）。
 * 色・線の体裁・クリップ・構造マーク・pdfjs 内部の印だけで、実データに何万回も出るので止められない。
 * constructPath は無害だからではなく、罫線として readLines が別に読むので、このループでは何もしない。
 */
const HARMLESS_OPS: ReadonlySet<number> = new Set([
  OPS.setFillRGBColor, OPS.setStrokeRGBColor, OPS.setLineWidth, OPS.setLineCap, OPS.setLineJoin, OPS.setDash,
  OPS.clip, OPS.eoClip,
  OPS.beginMarkedContent, OPS.beginMarkedContentProps, OPS.endMarkedContent,
  OPS.dependency, OPS.endText,
  OPS.constructPath,
]);

const opName = (fn: number): string => Object.keys(OPS).find((k) => (OPS as Record<string, number>)[k] === fn) ?? "unknown";

/**
 * 読んでよい text rendering mode（PDF 32000-1 9.3.6）。`3` は不可視で、一次資料を開いても見えない文字になる。
 * 実データに出るのは `2` だけなので、既定の `0` と `2` だけ通す（#717）。
 */
const READABLE_TEXT_RENDERING_MODES: ReadonlySet<number> = new Set([0, 2]);

/**
 * text matrix の拡大率として読んでよい 1 からの差。0702.pdf が a / d に 1.0000200271606445 を使う（#1273）。
 * 拡大率は位置に正しく掛けるが、実データで確かめたのはこの幅だけなので、ほかの拡大は止める。
 */
const MAX_TEXT_SCALE_DRIFT = 1e-4;
const isReadableScale = (s: number): boolean => Math.abs(s - 1) <= MAX_TEXT_SCALE_DRIFT;

/**
 * text matrix の傾き（b / c）として読んでよい大きさ。群馬の 684501.pdf が 1.75e-7 を使う。
 * 位置には掛けない。ページの端から端（842pt）でも 0.001pt に満たない。
 */
const MAX_TEXT_SKEW = 1e-6;
const isReadableSkew = (s: number): boolean => Math.abs(s) <= MAX_TEXT_SKEW;

type Glyph = number | { unicode?: string; width?: number } | null;

/**
 * 1 ページぶんのオペレータ列を読む。配列 2 本で受けるのは、PDF を作らずに入れ子や行送りを直接テストするため。
 *
 * 文字は Tm / Td の値をそのままページ座標として使う（CTM を掛けない）。だから単位行列でない CTM の下の
 * showText は例外にする（#700）。Td/TD/T* は「直前の行頭からの相対移動」として仕様どおり畳み込む。
 * 0 でない Tw / Ts、不可視の Tr、ExtGState の Font と透明指定も、正しい扱いを実データで検証できないので止める。
 * 止める判定は状態に溜めず、演算子を見た瞬間に行う（文字の無い区間だけ通る、を作らない）。
 */
export function readGlyphPageOps(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, pageNo: number): PageGeometry {
  const items: Item[] = [];
  const { vlines, hlines } = readLines(fnArray, argsArray);
  let ctm: Matrix = IDENTITY;
  const ctmStack: Matrix[] = [];
  let fontSize = 0;
  let charSpacing = 0;
  let hScale = 1;
  // PDF 32000-1 9.3.5 の既定値。実データでは T* が出ないので、test/local-glyphs-leading.test.ts だけが守っている
  let leading = 0;
  // 現在のテキスト位置（tx, ty）と行頭（lx, ly）
  let tx = 0;
  let ty = 0;
  let lx = 0;
  let ly = 0;
  // text matrix の拡大率（a と d）
  let scaleX = 1;
  let scaleY = 1;
  const startLine = (x: number, y: number): void => {
    lx = x;
    ly = y;
    tx = x;
    ty = y;
  };
  /** Td / TD / T* の移動量は text matrix の拡大率が掛かる */
  const moveLine = (dx: number, dy: number): void => startLine(lx + dx * scaleX, ly + dy * scaleY);

  for (let k = 0; k < fnArray.length; k++) {
    const fn = fnArray[k];
    const args = argsArray[k] as unknown[];
    switch (fn) {
      case OPS.save:
        ctmStack.push(ctm);
        break;
      case OPS.restore:
        ctm = ctmStack.pop() ?? IDENTITY;
        break;
      case OPS.transform:
        ctm = multiplyMatrix(ctm, args as ArrayLike<number>);
        break;
      case OPS.setFont:
        fontSize = args[1] as number;
        break;
      case OPS.setCharSpacing:
        charSpacing = args[0] as number;
        break;
      case OPS.setLeading:
        leading = args[0] as number;
        break;
      case OPS.setHScale:
        hScale = (args[0] as number) / 100;
        break;
      case OPS.beginText:
        scaleX = 1;
        scaleY = 1;
        startLine(0, 0);
        break;
      case OPS.setTextMatrix: {
        // [a,b,c,d,e,f] のことも、行列 1 つを包んだ形のこともある
        const first = args[0] as unknown;
        const matrix = (args.length === 1 && typeof first === "object" && first !== null && "length" in (first as object) ? first : args) as ArrayLike<number>;
        const [a, b, c, d, e, f] = Array.from(matrix);
        if (![a, d].every(isReadableScale) || ![b, c].every(isReadableSkew)) throw new Error(`page ${pageNo}: rotated/scaled text matrix [${a},${b},${c},${d}] not supported`);
        scaleX = a;
        scaleY = d;
        startLine(e, f);
        break;
      }
      case OPS.setLeadingMoveText:
        leading = -(args[1] as number);
        moveLine(args[0] as number, args[1] as number);
        break;
      case OPS.moveText:
        moveLine(args[0] as number, args[1] as number);
        break;
      case OPS.nextLine:
        moveLine(0, -leading);
        break;
      case OPS.nextLineShowText:
      case OPS.nextLineSetSpacingShowText:
        // pdfjs は ' / " を nextLine ＋ showText に分解して出す。生で来たら分解をやめたということなので止める（#707）
        throw new Error(`page ${pageNo}: unsupported next-line show-text op (' / ")`);
      case OPS.setWordSpacing:
        // Tw を送り幅に足していない（#707）
        if ((args[0] as number) !== 0) throw new Error(`page ${pageNo}: non-zero word spacing (Tw ${args[0]}) not supported`);
        break;
      case OPS.setTextRise:
        // Ts を y に足していない（#717）
        if ((args[0] as number) !== 0) throw new Error(`page ${pageNo}: non-zero text rise (Ts ${args[0]}) not supported`);
        break;
      case OPS.setTextRenderingMode:
        if (!READABLE_TEXT_RENDERING_MODES.has(args[0] as number)) throw new Error(`page ${pageNo}: unsupported text rendering mode (Tr ${args[0]})`);
        break;
      case OPS.setGState:
        // pdfjs は [鍵, 値] の並びを包んで渡す。Font は setFont を出さずにサイズを変える（fontSize が 0 のまま
        // x が 1 点に潰れる）、ca / CA が 1 でなければ透ける。知らない鍵も止める（#717）
        for (const [key, value] of (args[0] as [string, unknown][]) ?? []) {
          if (key === "BM") continue;
          if ((key === "ca" || key === "CA") && value === 1) continue;
          throw new Error(`page ${pageNo}: unsupported graphics state (${key === "ca" || key === "CA" ? `${key} ${value}` : key})`);
        }
        break;
      case OPS.showText:
        if (!isIdentity(ctm)) throw new Error(`page ${pageNo}: text under non-identity CTM [${ctm.join(",")}] not supported`);
        tx = showText(args[0] as Glyph[], tx);
        break;
      default:
        if (!HARMLESS_OPS.has(fn)) throw new Error(`page ${pageNo}: unsupported operator ${fn} (${opName(fn)})`);
    }
  }
  return { items, vlines, hlines };

  /** showText 1 回を 1 アイテムにして積み、送り終えた x を返す。数値は字送りの調整（1/1000 em）。 */
  function showText(glyphs: Glyph[], start: number): number {
    let x = start;
    let str = "";
    let x0: number | undefined;
    for (const g of glyphs) {
      if (typeof g === "number") {
        x -= (g / 1000) * fontSize * hScale * scaleX;
        continue;
      }
      if (!g || typeof g !== "object") continue;
      // 私用領域（外字）は読めない。原文に無い文字を作らない
      const u = (g.unicode ?? "").replace(/[\uE000-\uF8FF]/g, "〓");
      if (u.trim() !== "") {
        x0 ??= x;
        str += u;
      }
      x += (((g.width ?? 0) / 1000) * fontSize + charSpacing) * hScale * scaleX;
    }
    if (str !== "" && x0 !== undefined) {
      const w = x - x0;
      const h = fontSize * scaleY;
      items.push({ str, x: x0, y: ty, w, h, cx: x0 + w / 2, cy: ty + h / 2 });
    }
    return x;
  }
}
