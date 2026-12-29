import { bandIndex, cluster, EPS, joinVertical, readPages, type Item, type PageGeometry } from "../pdf-table.ts";
import { joinText, textColumns, textLines } from "../cell-text.ts";
import { splitLeftItem } from "../saga/votes-pdf.ts";
import { inBox, readCells, UNKNOWN_CELL } from "../yamanashi/votes-pdf.ts";
import { parseSessionName, type SessionName } from "./sessions.ts";

/**
 * 大分県議会「議案等賛否一覧表」PDF の表復元。
 *
 * 表は罫線で区切られ、左から 議案等番号｜件名｜議決月日｜議決結果｜出席者数｜表決者数｜賛成者数｜反対者数｜（見出しの列）、
 * その右に議員が 1 人 1 列。見出しは上から 会派名・議席番号・議員名で、氏名と短い会派名は縦書き。凡例は表の上の 1 行。
 *
 * - 令和6年第3回までの本は `𠮷`（U+20BB7）が文字として取り出せず、`𠮷村哲彦` が `村哲彦`、`元𠮷俊博` が `元俊博` になる（#780）。
 *   字の形の線画として描かれていて、画像には出る
 * - 番号と件名が `第 ５５ 号議案 工事請負契約の締結について` と 1 つの文字列になっている行がある
 * - 令和5年第1回臨時会は、11 人の会派名の欄が空（画像で確認）
 * - 欠員の席は、罫線の列だけが残って氏名も記号も入らないことがある（#780）
 */
const HEADERS = ["議案等番号", "件名", "議決月日", "議決結果", "出席者数", "表決者数", "賛成者数", "反対者数"];
/** 左の列の数。最後の 1 列は「会派名」「議席番号」「議員名」の見出し */
const LEFT_COLUMNS = HEADERS.length + 1;

export interface VotePdfMember {
  /** 氏名の原文（字が落ちていても補わない） */
  nameText: string;
  /** 会派名の欄が空なら "" */
  group: string;
}

export interface VotePdfRow {
  page: number;
  number: string;
  title: string;
  dateText: string;
  result: string;
  /** 人数の欄の原文 */
  counts: { present: string; voting: string; yes: string; no: string };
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
  const pages = await readPages(bytes);
  const items = pages.flatMap((p) => p.items);
  const session = items.map((i) => parseSessionName(i.str)).find((s) => s !== undefined);
  if (!session) throw new Error("表題（「令和N年第N回定例会」）が読めない");
  const legend = parseLegend(items);
  const rows: VotePdfRow[] = [];
  let members: VotePdfMember[] | undefined;
  for (const [i, page] of pages.entries()) {
    const label = `page ${i + 1}`;
    const grid = buildGrid(page, label);
    const seats = readSeats(page.items, grid, label);
    const pageMembers = seats.map(({ nameText, group }) => ({ nameText, group }));
    members ??= pageMembers;
    if (JSON.stringify(members) !== JSON.stringify(pageMembers)) throw new Error(`${label}: 議員の並びが 1 ページ目と違う`);
    rows.push(...readRows(page.items, grid, seats, i + 1));
  }
  if (!members || rows.length === 0) throw new Error("採決の行が 1 つも無い");
  return { ...session, legend, members, rows, unknownCells: rows.flatMap((r) => r.cells).filter((c) => c === UNKNOWN_CELL).length };
}

/** `「○」：賛成、「×」：反対、…` を読む */
export function parseLegend(items: readonly Item[]): Record<string, string> {
  const legend = Object.fromEntries(items.flatMap((i) => [...i.str.matchAll(/「(.)」：([^、]+)/g)]).map(([, mark, meaning]) => [mark, meaning.trim()]));
  if (Object.keys(legend).length === 0) throw new Error("凡例（「○」：賛成、…）が無い");
  return legend;
}

export interface Grid {
  /** 縦の境界（左 9 列 ＋ 議員の列）。昇順 */
  xs: number[];
  /** 会派の結合セルの境界（昇順） */
  groupXs: number[];
  /** 表の上端・会派名の下・議席番号の下・議員名の下（＝本文の上端） */
  heads: number[];
  /** 採決の行の境界（上から） */
  rowYs: number[];
}

function buildGrid({ items, vlines, hlines }: PageGeometry, label: string): Grid {
  const crossingY = (y: number) => cluster(vlines.filter((l) => l.y0 <= y && l.y1 >= y).map((l) => l.x));
  const right = Math.max(...vlines.map((l) => l.x)) - EPS * 2;
  const ys = cluster(hlines.filter((l) => l.x0 <= right && l.x1 >= right).map((l) => l.y)).reverse();
  const heads = ys.slice(0, 4);
  if (ys.length < 5) throw new Error(`${label}: 横の罫線が ${ys.length} 本しか無い`);
  const xs = crossingY((heads[2] + heads[3]) / 2);
  const groupXs = crossingY((heads[0] + heads[1]) / 2).filter((x) => x >= xs[LEFT_COLUMNS] - EPS);
  const texts = [
    ...HEADERS.map((_, c) => joinText(inBox(items, xs[c], xs[c + 1], heads[3], heads[0]))),
    ...[0, 2].map((h) => joinText(inBox(items, xs[LEFT_COLUMNS - 1], xs[LEFT_COLUMNS], heads[h + 1], heads[h]))),
  ].join("｜");
  if (texts !== [...HEADERS, "会派名", "議員名"].join("｜")) throw new Error(`${label}: 見出しが違う（${texts}）`);
  return { xs, groupXs, heads, rowYs: ys.slice(3) };
}

/** 議員の列。`column` は `xs` の中の位置 */
interface Seat extends VotePdfMember { column: number }

export function readSeats(items: readonly Item[], { xs, groupXs, heads, rowYs }: Grid, label: string): Seat[] {
  // 会派名の縦書きが 2 列に折り返すと、右の列が先
  const groups = groupXs.slice(1).map((x1, g) => textColumns(inBox(items, groupXs[g], x1, heads[1], heads[0])).reverse().flat().map((i) => i.str).join(""));
  return xs.slice(LEFT_COLUMNS, -1).flatMap((x0, c) => {
    const column = LEFT_COLUMNS + c;
    const x1 = xs[column + 1];
    const nameText = joinVertical(inBox(items, x0, x1, heads[3], heads[2]));
    const group = groups[bandIndex(groupXs, (x0 + x1) / 2) ?? -1] ?? "";
    if (nameText !== "") return [{ nameText, group, column }];
    if (inBox(items, x0, x1, rowYs[rowYs.length - 1], heads[3]).length > 0) throw new Error(`${label}: 議員の列 ${c + 1} に記号があるのに氏名が無い`);
    return [];
  });
}

/**
 * 件名の行の途中が 1 文字ぶん空いているところに、読めない字の印 `〓` を置く。
 * 令和5年第1回臨時会の「監査委員の選任について（𠮷村哲彦氏）」が、そのままでは別の名前「村哲彦氏」になる。
 */
export function missingGlyphs(titles: readonly Item[]): Item[] {
  return textLines(titles).flatMap((line) => line.slice(1).flatMap((next, k) => {
    const x = line[k].x + line[k].w;
    const w = next.x - x;
    return w < next.h / 2 ? [] : [{ ...next, str: "〓", x, w, cx: x + w / 2 }];
  }));
}

function readRows(items: readonly Item[], { xs, rowYs }: Grid, seats: readonly Seat[], page: number): VotePdfRow[] {
  const titles = inBox(items, xs[1], xs[2], rowYs[rowYs.length - 1], rowYs[0]);
  const left = [...items, ...missingGlyphs(titles)].flatMap((i) => splitLeftItem(i, xs.slice(0, LEFT_COLUMNS)));
  return rowYs.slice(1).map((y0, r) => {
    const y1 = rowYs[r];
    const [number, title, dateText, result, present, voting, yes, no] = HEADERS.map((_, c) => joinText(inBox(left, xs[c], xs[c + 1], y0, y1)));
    if ([number, title, dateText, result].includes("")) throw new Error(`page ${page} の ${r + 1} 行目: 番号・件名・議決月日・議決結果のどれかが空（${number}｜${title}｜${dateText}｜${result}）`);
    const cells = readCells(items, xs.slice(LEFT_COLUMNS), y0, y1);
    return { page, number, title, dateText, result, counts: { present, voting, yes, no }, cells: seats.map((s) => cells[s.column - LEFT_COLUMNS]) };
  });
}
