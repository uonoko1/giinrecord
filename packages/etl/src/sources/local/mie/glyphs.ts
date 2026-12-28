import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { CMAP_DIR, CMAP_OPTIONS, CMAP_PACKED } from "../pdf-cmap.ts";
import { multiplyMatrix, readLines, type Matrix, type PageGeometry, type Item, type VLine, type HLine } from "../pdf-table.ts";

export { CMAP_DIR, CMAP_PACKED };

/**
 * 三重の表決 PDF をオペレータ列から読む（Issue #203）。
 *
 * getTextContent は別々の Tm ＋ Tj で置かれた文字を 1 つのテキストにまとめることがあり、
 * 縦書きの氏名が隣の列の文字とくっついて位置が失われる。オペレータ列を歩けば 1 文字ごとの正確な位置が取れる。
 * 既定では showText 1 回を 1 アイテムにする。
 *
 * 読み方を検証できない形は推測せず例外にする（黙って別の議員の列に記号を入れない。#569）。
 * CMap を渡さないと古い本のフォントで showText が空になり文字が黙って消える（`../pdf-cmap.ts`。#867）。
 */
export async function readGlyphPages(bytes: Buffer, options: ReadGlyphOptions = {}): Promise<PageGeometry[]> {
  // fontExtraProperties: フォントの ToUnicode を読むため（`undeclaredGlyphText`）
  const loadingTask = getDocument({ data: new Uint8Array(bytes), verbosity: 0, fontExtraProperties: true, ...CMAP_OPTIONS });
  const doc = await loadingTask.promise;
  const out: PageGeometry[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const ops = await page.getOperatorList();
      const view = page.view as number[];
      // 打ち消しは幅だけを使うので、原点がずれていると位置がずれる。実データには無い（151 本の全ページ）が、来たら止める
      if (page.rotate !== 0 && (view[0] !== 0 || view[1] !== 0)) {
        throw new Error(`page ${i}: rotated page with non-zero view origin [${view.join(",")}] not supported`);
      }
      // 回転のページは座標は直るが、会派見出しが横書きなので readVerticalHeading が逆順に読む。
      // 縦横を見分ける規則を実測で作れなかったので止める（#867 / #569）
      if (page.rotate !== 0 && !options.allowRotated) {
        throw new Error(`page ${i}: rotated page (/Rotate ${page.rotate}): the text matrix can be un-rotated, but the group headings are laid out horizontally on these pages and readVerticalHeading would reverse them (#867 / #569)`);
      }
      out.push(readGlyphPageOps(ops.fnArray, ops.argsArray, i, { ...options, pageRotate: page.rotate, pageWidth: view[2] - view[0], fontOf: (name) => page.commonObjs.has(name) ? page.commonObjs.get(name) as GlyphFont : undefined }));
    }
  } finally {
    await loadingTask.destroy();
  }
  return out;
}

export interface ReadGlyphOptions {
  /**
   * showText 1 回を、グリフ 1 つずつの別アイテムにする（既定 `false`。#982）。
   *
   * 三重の一部の本は 1 回の showText に複数のセルぶんの文字を入れており、1 アイテムが 1 列に丸ごと落ちる。
   * グリフごとの x は既定の枝も積算しているので、割っても推定は増えない。
   * 既定を `true` にしないのは、表題と凡例を 1 アイテムの `str` の正規表現で見つけているため。
   * `votes-pdf.ts` は既定で読んで例外になった本だけ割り直す。
   */
  splitGlyphs?: boolean;
  /**
   * ページの `/Rotate`（度。既定 `0`）。`Tm × CTM` にこれを打ち消す行列を掛けてから判定する（#867）。
   * 回転 90 の本の `Tm` は `[0,s,-s,0,e,f]` で、打ち消すと正の等方拡大になる。180 / 270 は実データに無いので例外。
   */
  pageRotate?: number;
  /** `view` の幅。`pageRotate` が 0 でないときだけ使う（打ち消しは `y = W − x`）。 */
  pageWidth?: number;
  /** フォント名（`setFont` の引数）→ フォント。無ければ pdfjs の `unicode` をそのまま使う */
  fontOf?: (name: string) => GlyphFont | undefined;
  /** 回転したページから票を作ってよいか（既定 `false`）。打ち消しの計算を測るテストだけが渡す。 */
  allowRotated?: boolean;
}

/** pdfjs のフォントのうち使う欄（`fontExtraProperties` で渡る）。`_map` は PDF が宣言した ToUnicode（文字コード → 文字） */
export interface GlyphFont {
  type?: string;
  toUnicode?: { _map?: Readonly<Record<number, string | undefined>> };
}

/**
 * ＭＳ ゴシックのグリフ番号 → 字。PDF が ToUnicode を書き落とした字だけを補う（#1535）。
 * 22184 は「辻」の 1 点しんにょう。県の別の PDF 27 本が同じフォントの同じ番号を `辻󠄀`（U+8FBB U+E0100）と宣言しており、
 * 書き落としている `001277412.pdf` の埋め込みフォントの輪郭も `001263901.pdf`・`001280381.pdf` と一致する。
 */
const MS_GOTHIC_GLYPHS: Readonly<Record<number, string>> = { 22184: "辻\u{E0100}" };
/** グリフ番号はフォントごとに違う。同じ PDF が宣言しているこの 3 字の番号が全部合うときだけ ＭＳ ゴシックとみなす */
const MS_GOTHIC_ANCHORS: readonly (readonly [number, string])[] = [[3526, "内"], [6786, "新"], [4427, "団"]];

/**
 * ToUnicode に無いグリフの字。宣言されていれば undefined（pdfjs の `unicode` が正しい）。
 * pdfjs は宣言の無いグリフに文字コードをそのまま Unicode として返すので、22184（0x56A8）が「嚨」という
 * PDF のどこにも無い字になる。番号から字が分からなければ、読めない字として 〓 にする。
 */
function undeclaredGlyphText(font: GlyphFont | undefined, code: number | undefined): string | undefined {
  const map = font?.toUnicode?._map;
  if (!map || code === undefined || !font?.type?.startsWith("CIDFont") || map[code] !== undefined) return undefined;
  const isMsGothic = MS_GOTHIC_ANCHORS.every(([c, text]) => map[c] === text);
  return (isMsGothic ? MS_GOTHIC_GLYPHS[code] : undefined) ?? "〓";
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

const sameMatrix = (a: Matrix, b: Matrix): boolean => a.every((v, i) => v === b[i]);

/** `/Rotate 90`（時計回りに表示）は PDF 座標 `(px, py)` を表示座標 `(py, W − px)` に写す。 */
export function pageRotationMatrix(rotate: number, width: number): Matrix {
  if (rotate === 0) return IDENTITY;
  if (rotate !== 90) throw new Error(`unsupported page rotation ${rotate}`);
  return [0, -1, 1, 0, 0, width];
}

type Lines = { vlines: VLine[]; hlines: HLine[] };

/**
 * 罫線に `/Rotate` の打ち消しを掛ける。readLines は共有層で単位行列から CTM を組むので、読んだあとでここで掛ける
 * （共有層に渡すと 11 県の既定が変わる）。90 度回すので PDF の縦線は表示の横線になり、逆も同じ。
 */
function rotateLines(lines: Lines, display: Matrix): Lines {
  if (sameMatrix(display, IDENTITY)) return lines;
  const [a, b, c, d, e, f] = display;
  const map = (x: number, y: number): [number, number] => [a * x + c * y + e, b * x + d * y + f];
  const hlines = lines.vlines.map((l): HLine => {
    const [x0, y0] = map(l.x, l.y0);
    const [x1, y1] = map(l.x, l.y1);
    return { y: (y0 + y1) / 2, x0: Math.min(x0, x1), x1: Math.max(x0, x1) };
  });
  const vlines = lines.hlines.map((l): VLine => {
    const [x0, y0] = map(l.x0, l.y);
    const [x1, y1] = map(l.x1, l.y);
    return { x: (x0 + x1) / 2, y0: Math.min(y0, y1), y1: Math.max(y0, y1) };
  });
  return { vlines, hlines };
}

/**
 * 文字の位置にも見え方にも効かない演算子。ここに無い演算子は例外にする（allowlist。#717）。
 * 色・線の体裁・クリップ・構造マーク・pdfjs 内部の印だけで、実データに何万回も出るので止められない。
 * setMiterLimit は回転の本にだけ出る線の体裁（setLineJoin と同じ種類）。
 * constructPath は無害だからではなく、罫線として readLines が別に読むので、このループでは何もしない。
 */
const HARMLESS_OPS: ReadonlySet<number> = new Set([
  OPS.setFillRGBColor, OPS.setStrokeRGBColor, OPS.setLineWidth, OPS.setLineCap, OPS.setLineJoin, OPS.setMiterLimit,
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

type Glyph = number | { unicode?: string; width?: number; originalCharCode?: number } | null;

/**
 * 1 ページぶんのオペレータ列を読む。配列 2 本で受けるのは、PDF を作らずに入れ子や行送りを直接テストするため。
 *
 * 文字の位置を決めるのは `Tm × CTM × D`（D はページの `/Rotate` の打ち消し）で、その片方ではない。
 * 上下反転の Tm と上下反転の CTM は打ち消し合い、回転 90 の Tm は D と打ち消し合う（#867）。
 * 合成した結果に回転・反転・異方が残れば列と行を取り違えるので止める（#819）。
 * `tx`/`ty`/`lx`/`ly` はページ座標で持ち、Td/T* の移動量と文字の送り・高さには Tm の倍率 `sx`/`sy` を掛ける。
 * 0 でない Tw / Ts、不可視の Tr、ExtGState の Font と透明指定も、正しい扱いを実データで検証できないので止める。
 * 止める判定は状態に溜めず、演算子を見た瞬間に行う（文字の無い区間だけ通る、を作らない）。
 */
export function readGlyphPageOps(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, pageNo: number, options: ReadGlyphOptions = {}): PageGeometry {
  const { splitGlyphs = false, pageRotate = 0, pageWidth = 0, fontOf } = options;
  const items: Item[] = [];
  const display = pageRotationMatrix(pageRotate, pageWidth);
  // 三重の上下反転の本は罫線を少数の constructPath に畳んでいるので割る。佐賀では割ると字の輪郭を罫線と読むので、共通層の既定は false
  const { vlines, hlines } = rotateLines(readLines(fnArray, argsArray, { splitBatchedPaths: true }), display);
  // CTM の初期値を D にすると、cm も Tm も最後に必ず D が掛かる
  let ctm: Matrix = display;
  const ctmStack: Matrix[] = [];
  let fontSize = 0;
  let font: GlyphFont | undefined;
  let charSpacing = 0;
  let hScale = 1;
  // PDF 32000-1 9.3.5 の既定値。実データでは T* の前に必ず TD が来るので、test/local-glyphs-leading.test.ts だけが守っている
  let leading = 0;
  let sx = 1;
  let sy = 1;
  // この BT ブロックで Tm を見たか。見ていなければ CTM は位置に反映されていない
  let tmSeenInBlock = false;
  // 現在のテキスト位置（tx, ty）と行頭（lx, ly）
  let tx = 0;
  let ty = 0;
  let lx = 0;
  let ly = 0;
  const startLine = (x: number, y: number): void => {
    lx = x;
    ly = y;
    tx = x;
    ty = y;
  };
  // 文字を描けと言われた回数。1 文字も取れずに終わったら例外にする
  let showTextCalls = 0;

  for (let k = 0; k < fnArray.length; k++) {
    const fn = fnArray[k];
    const args = argsArray[k] as unknown[];
    switch (fn) {
      case OPS.save:
        ctmStack.push(ctm);
        break;
      case OPS.restore:
        ctm = ctmStack.pop() ?? display;
        break;
      case OPS.transform:
        ctm = multiplyMatrix(ctm, args as ArrayLike<number>);
        break;
      case OPS.setFont:
        font = fontOf?.(args[0] as string);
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
        // BT は text matrix を単位行列に戻す（PDF 32000-1 9.4.1）。倍率も 1 に戻す
        startLine(0, 0);
        sx = 1;
        sy = 1;
        tmSeenInBlock = false;
        break;
      case OPS.setTextMatrix: {
        // [a,b,c,d,e,f] のことも、行列 1 つを包んだ形のこともある
        const first = args[0] as unknown;
        const matrix = (args.length === 1 && typeof first === "object" && first !== null && "length" in (first as object) ? first : args) as ArrayLike<number>;
        const [ta, tb, tc, td] = Array.from(matrix);
        const [a, b, c, d, e, f] = multiplyMatrix(ctm, matrix);
        const shown = `[${ta},${tb},${tc},${td}] under CTM [${ctm.join(",")}]`;
        if (b !== 0 || c !== 0) throw new Error(`page ${pageNo}: rotated text matrix ${shown} not supported`);
        if (a <= 0 || d <= 0) throw new Error(`page ${pageNo}: flipped text matrix ${shown} not supported`);
        // 拡大の本の a と d は丸めのぶんだけ違う（最大 0.1%）。それを超える異方は読まない
        if (Math.abs(a - d) > Math.abs(a) * 0.01) throw new Error(`page ${pageNo}: anisotropic text matrix ${shown} not supported`);
        sx = a;
        sy = d;
        startLine(e, f);
        tmSeenInBlock = true;
        break;
      }
      case OPS.setLeadingMoveText:
      case OPS.moveText: {
        const [dx, dy] = [args[0] as number, args[1] as number];
        if (fn === OPS.setLeadingMoveText) leading = -dy;
        startLine(lx + dx * sx, ly + dy * sy);
        break;
      }
      case OPS.nextLine:
        startLine(lx, ly - leading * sy);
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
        // Tm が来ていれば CTM は合成済み。来ていないまま D 以外の CTM の下で置かれた文字は位置が分からない
        if (!tmSeenInBlock && !sameMatrix(ctm, display)) throw new Error(`page ${pageNo}: text under non-identity CTM [${ctm.join(",")}] without a text matrix not supported`);
        showTextCalls++;
        tx = showText(args[0] as Glyph[], tx);
        break;
      default:
        if (!HARMLESS_OPS.has(fn)) throw new Error(`page ${pageNo}: unsupported operator ${fn} (${opName(fn)})`);
    }
  }
  // pdfjs はフォントを組めないとき例外を投げず空の showText を渡す。罫線だけの空の表を読めたことにしない（#867）
  if (items.length === 0 && showTextCalls > 0) {
    throw new Error(`page ${pageNo}: no glyphs from ${showTextCalls} show-text ops (font/CMap not loaded?)`);
  }
  return { items, vlines, hlines };

  /** showText 1 回ぶんのアイテムを積み、送り終えた x を返す。数値は字送りの調整（1/1000 em）。 */
  function showText(glyphs: Glyph[], start: number): number {
    let x = start;
    let str = "";
    let x0: number | undefined;
    const h = fontSize * sy;
    for (const g of glyphs) {
      if (typeof g === "number") {
        x -= (g / 1000) * fontSize * hScale * sx;
        continue;
      }
      if (!g || typeof g !== "object") continue;
      const w = ((g.width ?? 0) / 1000) * fontSize * hScale * sx;
      // 私用領域（外字）は読めない。原文に無い文字を作らない
      const u = (undeclaredGlyphText(font, g.originalCharCode) ?? g.unicode ?? "").replace(/[-]/g, "〓");
      if (u.trim() !== "") {
        // 字間は字の一部ではないので、グリフ 1 つの幅は w だけ（規格 PDF 32000-1 9.4.4 の「字送り = 幅 + 字間」）
        if (splitGlyphs) items.push({ str: u, x, y: ty, w, h, cx: x + w / 2, cy: ty + h / 2 });
        x0 ??= x;
        str += u;
      }
      x += w + charSpacing * hScale * sx;
    }
    if (!splitGlyphs && str !== "" && x0 !== undefined) {
      const w = x - x0;
      items.push({ str, x: x0, y: ty, w, h, cx: x0 + w / 2, cy: ty + h / 2 });
    }
    return x;
  }
}
