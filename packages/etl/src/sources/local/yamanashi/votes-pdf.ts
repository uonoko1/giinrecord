import { bandIndex, cluster, EPS, joinVertical, readPages, within, type Item, type PageGeometry, type RotatedPageGeometry } from "../pdf-table.ts";
import { unrotate } from "../aomori/votes-pdf.ts";
import { joinText, textColumns } from "../cell-text.ts";
import { legendKey } from "../glyph-variants.ts";
import { parseSessionName, type SessionName } from "./sessions.ts";

/**
 * 山梨県議会「議案に対する賛否一覧」PDF の表復元。
 *
 * 表は罫線で区切られ、左から 種別（縦書きの結合セル）｜番号｜件名｜議決月日｜出席者数｜表決者数｜賛成者数｜反対者数｜議決結果、
 * その右に議員が 1 人 1 列（上段に会派の結合セル、下に縦書きの「氏名　議員」）。凡例は最後のページの表の下。
 *
 * - 罫線の太さは原稿の大きさに比例し、A2 判の令和6年6月は外枠が 2pt を超える。既定の太さで読むと表の上端が消える
 * - 令和8年12月は `/Rotate 90`。打ち消せば他の会期と同じ形になる
 * - 罫線の無い令和2年4月と、議員が行に並ぶ令和4年4月以前の 4 本は、いまの任期の外なので読まない（例外になる）
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

const MAX_RULE_THICKNESS = 6;
const HEADERS = ["議案等番号", "件名", "議決月日", "出席者数", "表決者数", "賛成者数", "反対者数", "議決結果"];
/** 左の列の数（種別と番号で見出し「議案等番号」を分け合う） */
const LEFT_COLUMNS = HEADERS.length + 1;

export interface VotePdfMember {
  /** 氏名の原文から、末尾の「議員」「議長」「副議長」を除いたもの */
  nameText: string;
  /** 会派。見出しの略称は、表の右上の「共産：日本共産党、…」で正式名称にする */
  group: string;
}

/** 人数の欄の原文。反対が 0 人の行は反対者数が空 */
export interface CountTexts { present: string; voting: string; yes: string; no: string }

export interface VotePdfRow {
  page: number;
  kind: string;
  number: string;
  title: string;
  dateText: string;
  counts: CountTexts;
  result: string;
  /** members と同じ順。1 文字に決まらないセルは UNKNOWN_CELL */
  cells: string[];
}

export interface VotePdf extends SessionName {
  legend: Record<string, string>;
  members: VotePdfMember[];
  rows: VotePdfRow[];
  unknownCells: number;
}

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  const pages = (await readPages(bytes, { maxRuleThickness: MAX_RULE_THICKNESS })).map(upright);
  const items = pages.flatMap((p) => p.items);
  const session = items.map((i) => parseSessionName(i.str)).find((s) => s !== undefined);
  if (!session) throw new Error("表題（「令和N年M月定例会」）が読めない");
  const legend = parseLegend(items);
  const shortNames = parseGroupNames(items);
  const rows: VotePdfRow[] = [];
  let members: VotePdfMember[] | undefined;
  for (const [i, page] of pages.entries()) {
    const label = `page ${i + 1}`;
    const grid = buildGrid(page, label);
    const pageMembers = readMembers(page.items, grid, shortNames, label);
    members ??= pageMembers;
    if (JSON.stringify(members) !== JSON.stringify(pageMembers)) throw new Error(`${label}: 議員の並びが 1 ページ目と違う`);
    rows.push(...readRows(page.items, grid, i + 1));
  }
  if (!members || rows.length === 0) throw new Error("採決の行が 1 つも無い");
  return { ...session, legend, members, rows, unknownCells: rows.flatMap((r) => r.cells).filter((c) => c === UNKNOWN_CELL).length };
}

/**
 * `/Rotate 90` のページを表示どおりの向きにする。`unrotate` の返す文字は罫線に対して文字の高さ 1 つぶん低く、
 * 件名の最後の行が次の採決に混ざる（令和8年12月で実測）ので、その分を戻す。
 */
export function upright(page: RotatedPageGeometry): PageGeometry {
  if (page.rotate === 0) return page;
  const turned = unrotate(page);
  return { ...turned, items: turned.items.map((i) => ({ ...i, y: i.y + i.h, cy: i.cy + i.h })) };
}

/* ---------- 凡例 ---------- */

/**
 * 「議場に不在」の横棒は、同じ PDF の中でも凡例が `ー`（U+30FC）、セルが `－`（U+FF0D）になっている。
 * 見た目は同じ字なので、凡例を引くときだけ寄せる（#674 と同じ考え）。`LocalVote.raw` はセルの原文のまま。
 */
const yamanashiKey = (raw: string): string => legendKey(raw).replace(/ー/g, "－");

/** `※「○」は賛成、「×」は反対、…「ー」は議場に不在を表す。` を読む。`欠` の意味が違う会期があるので PDF ごとに読む */
export function parseLegend(items: readonly Item[]): Record<string, string> {
  const legend: Record<string, string> = {};
  for (const it of items) {
    for (const [, mark, meaning] of it.str.matchAll(/「(.)」は(.+?)(?=、|を表す)/g)) {
      const key = yamanashiKey(mark);
      if (legend[key] !== undefined && legend[key] !== meaning) throw new Error(`凡例の ${mark} に 2 通りの意味がある（${legend[key]} / ${meaning}）`);
      legend[key] = meaning;
    }
  }
  if (Object.keys(legend).length === 0) throw new Error("凡例（「○」は賛成、…）が無い");
  return legend;
}

/** セルの原文 → 凡例の意味。凡例に無い記号には意味を付けない */
export const legendOf = (raw: string, legend: Record<string, string>): string => legend[yamanashiKey(raw)] ?? UNKNOWN_LEGEND;

/** `共産：日本共産党、リベラル：リベラル山梨、…` → 略称ごとの正式名称 */
function parseGroupNames(items: readonly Item[]): Map<string, string> {
  const line = items.find((i) => /^[^：、]+：[^：、]+(、[^：、]+：[^：、]+)*$/.test(i.str));
  return new Map((line?.str.split("、") ?? []).map((pair) => pair.split("：") as [string, string]));
}

/* ---------- 罫線 ---------- */

interface Grid {
  /** 縦の境界（左 9 列 ＋ 議員の列）。昇順 */
  xs: number[];
  /** 表の上端・会派の見出しの下・本文の上端 */
  top: number;
  groupBottom: number;
  bodyTop: number;
  /** 会派の結合セルの境界（昇順） */
  groupXs: number[];
  /** 採決の行と、種別の結合セルの境界（上から） */
  rowYs: number[];
  kindYs: number[];
}

const descending = (ys: number[]): number[] => ys.sort((a, b) => b - a);

function buildGrid(page: PageGeometry, label: string): Grid {
  const { vlines, hlines } = page;
  const crossingX = (x: number) => descending(cluster(hlines.filter((l) => l.x0 <= x && l.x1 >= x).map((l) => l.y)));
  const crossingY = (y: number) => cluster(vlines.filter((l) => l.y0 <= y && l.y1 >= y).map((l) => l.x));
  const right = Math.max(...vlines.map((l) => l.x));
  const [top, groupBottom, bodyTop] = crossingX(right - EPS * 2);
  if (bodyTop === undefined) throw new Error(`${label}: 表の見出しの罫線が無い`);
  const xs = crossingY((groupBottom + bodyTop) / 2);
  // 見出しでは種別と番号の境が無いので、本文の罫線から足す
  const kindRight = crossingY(bodyTop - EPS * 2).find((x) => x > xs[0] + EPS && x < xs[1] - EPS);
  if (kindRight === undefined) throw new Error(`${label}: 種別と番号の境の罫線が無い`);
  xs.splice(1, 0, kindRight);
  if (xs.length <= LEFT_COLUMNS + 1) throw new Error(`${label}: 縦の罫線が ${xs.length} 本しか無い`);
  // 種別の結合セルが次のページへ続くと、そのページの下端に線が無い
  const bottom = Math.min(...hlines.map((l) => l.y));
  const below = (x: number) => descending(cluster([bottom, ...crossingX(x).filter((y) => y <= bodyTop + EPS)]));
  const grid = {
    xs, top, groupBottom, bodyTop,
    groupXs: crossingY((top + groupBottom) / 2).filter((x) => x >= xs[LEFT_COLUMNS] - EPS),
    rowYs: below((xs[2] + xs[3]) / 2),
    kindYs: below((xs[0] + xs[1]) / 2),
  };
  checkHeaders(page.items, grid, label);
  return grid;
}

export const inBox = (items: readonly Item[], x0: number, x1: number, y0: number, y1: number): Item[] =>
  items.filter((i) => within(i.cx, x0, x1) && within(i.cy, y0, y1));

/** 左の列の見出しが知っている並びか（列の増減に気づくため） */
export function checkHeaders(items: readonly Item[], { xs, top, bodyTop }: Pick<Grid, "xs" | "top" | "bodyTop">, label: string): void {
  const bounds = [xs[0], ...xs.slice(2, LEFT_COLUMNS + 1)];
  const found = HEADERS.map((_, c) => joinText(inBox(items, bounds[c], bounds[c + 1], bodyTop, top)));
  if (found.join("｜") !== HEADERS.join("｜")) throw new Error(`${label}: 列の見出しが違う（${found.join("｜")}）`);
}

/* ---------- 議員の列 ---------- */

/** 会派の見出しを空白で割る。隣り合う 2 つの会派が `公明 県民` と 1 つの文字列になっている本がある（令和8年12月） */
export const splitWords = (it: Item): { str: string; cx: number }[] =>
  [...it.str.matchAll(/[^\s　]+/g)].map((m) => ({ str: m[0], cx: it.x + (it.w * (m.index + m[0].length / 2)) / it.str.length }));

function readMembers(items: readonly Item[], grid: Grid, shortNames: ReadonlyMap<string, string>, label: string): VotePdfMember[] {
  const cols = grid.xs.slice(LEFT_COLUMNS);
  const headings = items.filter((i) => within(i.cy, grid.groupBottom, grid.top)).flatMap(splitWords);
  const groups = grid.groupXs.slice(1).map((x1, g) => {
    const text = headings.filter((w) => within(w.cx, grid.groupXs[g], x1)).sort((a, b) => a.cx - b.cx).map((w) => w.str).join(" ");
    if (text === "") throw new Error(`${label}: 会派の見出しが空`);
    return shortNames.get(text) ?? text;
  });
  return cols.slice(1).map((x1, c) => {
    const text = joinVertical(inBox(items, cols[c], x1, grid.bodyTop, grid.groupBottom));
    const name = text.match(/^(.+?) ?(?:議員|副?議長)$/);
    const g = bandIndex(grid.groupXs, (cols[c] + x1) / 2);
    if (!name || g === undefined) throw new Error(`${label}: 議員の列 ${c + 1} の氏名か会派が読めない（${text}）`);
    return { nameText: name[1], group: groups[g] };
  });
}

/* ---------- 採決の行 ---------- */

function readRows(items: readonly Item[], grid: Grid, page: number): VotePdfRow[] {
  const { xs, rowYs, kindYs } = grid;
  // 縦書きが 2 列に折り返すと、右の列が先
  const kinds = kindYs.slice(1).map((y0, k) => textColumns(inBox(items, xs[0], xs[1], y0, kindYs[k])).reverse().flat().map((i) => i.str).join(""));
  return rowYs.slice(1).map((y0, r) => {
    const y1 = rowYs[r];
    const text = (c: number) => joinText(inBox(items, xs[c], xs[c + 1], y0, y1));
    const kind = kinds[bandIndex(kindYs, (y0 + y1) / 2) ?? -1] ?? "";
    const row = {
      page, kind, number: text(1), title: text(2), dateText: text(3),
      counts: { present: text(4), voting: text(5), yes: text(6), no: text(7) },
      result: text(8),
      cells: readCells(items, xs.slice(LEFT_COLUMNS), y0, y1),
    };
    if ([kind, row.number, row.title, row.result].includes("")) throw new Error(`page ${page} の ${r + 1} 行目: 種別・番号・件名・議決結果のどれかが空（${kind}｜${row.number}｜${row.title}｜${row.result}）`);
    return row;
  });
}

/** 議員ごとのセル。ちょうど 1 文字のときだけ採り、罫線に近くてどちらの列か決まらない文字が在れば両隣を不明にする */
export function readCells(items: readonly Item[], cols: number[], y0: number, y1: number): string[] {
  const inRow = inBox(items, cols[0] - EPS, cols[cols.length - 1] + EPS, y0, y1);
  const unplaced = inRow.filter((i) => bandIndex(cols, i.cx) === undefined);
  return cols.slice(1).map((x1, c) => {
    const hits = inRow.filter((i) => within(i.cx, cols[c], x1));
    const near = unplaced.some((i) => i.cx > cols[c] - EPS && i.cx < x1 + EPS);
    return !near && hits.length === 1 && hits[0].str.length === 1 ? hits[0].str : UNKNOWN_CELL;
  });
}
