import { bandIndex, cluster, EPS, readPages, within, type HLine, type Item, type PageGeometry, type VLine } from "../pdf-table.ts";
import { joinText, textColumns, textLines } from "../cell-text.ts";
import { legendKey } from "../glyph-variants.ts";
import { splitWords, upright } from "../yamanashi/votes-pdf.ts";
import { parseSessionName, type SessionName } from "../yamanashi/sessions.ts";

/**
 * 熊本県議会「議案等の採決結果表」PDF（#781）。
 *
 * ```
 *   ２　議員提出議案                                          （６月２４日　本会議）
 *   ─────────────────────────────────────────────
 *   議案番号│件名│出席者数│…│継続審査│議決結果│   自由民主党   │公明党│ …      会派
 *                                            ───────────────
 *                                            │前川收│岩下栄一│ …            氏名（縦書き）
 *   ─────────────────────────────────────────────
 *   第１号  │…  │ 47     │…│ 0      │可決    │  ○   │  議    │ …
 * ```
 *
 * - 提出者ごとに表が分かれ、1 ページに 4 つまで積まれる。左端の縦線の切れ目で表を分ける。
 * - 見出しの無い表は、前のページの表の続き。種別と議員の並びを引き継ぐ。
 * - 議決日は行に無く、表の右上にだけある。違う日に議決した行は番号に `※` が付き、表の下に
 *   「※第59号は８月31日 本会議で可決」と書かれる（令和8年8月定例会）。
 * - 令和7年9月からの本は、1 つのパスに罫線を全部まとめて描く。割って読まないと罫線が 1 本も見つからない。
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

const LEFT_HEADERS = ["番号", "件名", "出席者数", "議決者数", "賛成", "反対", "継続審査", "議決結果"];

export interface VotePdfMember {
  /** 氏名の原文（縦書きを上から繋ぎ、間の空白を除く） */
  nameText: string;
  /** 会派の見出しの原文 */
  group: string;
}

export interface VotePdfRow {
  /** 番号の原文から `※` を除いたもの */
  number: string;
  title: string;
  /** 議決日の原文（`６月２４日`） */
  dateText: string;
  counts: { present: string; voting: string; yes: string; no: string; continued: string };
  result: string;
  /** 議員の並びと同じ長さ。1 文字に決まらないセルは UNKNOWN_CELL */
  cells: string[];
}

export interface VotePdfTable {
  /** 1 始まり */
  page: number;
  /** 表の見出しの原文から番号を除いたもの（`知事提出議案（８月定例会提出議案・継続分）`） */
  kind: string;
  members: VotePdfMember[];
  rows: VotePdfRow[];
}

export interface VotePdf {
  session: SessionName;
  legend: Record<string, string>;
  tables: VotePdfTable[];
}

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  const pages = (await readPages(bytes, { splitBatchedPaths: true })).map(upright);
  const items = pages.flatMap((p) => p.items);
  if (items.length === 0) throw new Error("PDF に文字が無い");
  const session = items.map((i) => parseSessionName(i.str)).find((s) => s !== undefined);
  if (!session) throw new Error("表題（「令和N年M月定例会」）が読めない");
  const tables: VotePdfTable[] = [];
  for (const [i, page] of pages.entries()) {
    const areas = tableAreas(page);
    const outside = page.items.filter((it) => !areas.some((a) => within(it.cy, a.bottom, a.top)));
    const later = exceptionalDates(outside);
    for (const area of areas) tables.push(readTable(area, outside, later, i + 1, tables.at(-1)));
    const unused = [...later.keys()].filter((n) => !tables.some((t) => t.page === i + 1 && t.rows.some((r) => r.number === n)));
    if (unused.length > 0) throw new Error(`page ${i + 1}: 注記の議案（${unused.join("、")}）が表に無い`);
  }
  const dateText = meetingDate(pages);
  return {
    session,
    legend: parseLegend(items),
    tables: tables.map((t) => ({ ...t, rows: t.rows.map((r) => ({ ...r, dateText: r.dateText || dateText })) })),
  };
}

/* ---------- 表の外の文字 ---------- */

/** `○：賛成・認定・採択　×：反対・不採択 …`。記号ごとに 1 つの文字列で、同じ凡例が何ページにも出る */
function parseLegend(items: readonly Item[]): Record<string, string> {
  const legend: Record<string, string> = {};
  for (const [, mark, meaning] of items.flatMap((i) => [...i.str.trim().matchAll(/^(.)：(.+)$/g)])) {
    if (legend[mark] !== undefined && legend[mark] !== meaning) throw new Error(`凡例の ${mark} に 2 通りの意味がある（${legend[mark]} / ${meaning}）`);
    legend[mark] = meaning;
  }
  if (legend["○"] === undefined) throw new Error("凡例（○：賛成…）が読めない");
  return legend;
}

/** セルの原文 → 凡例の意味。凡例に無い記号（令和8年2月26日の `徐`）には意味を付けない */
export const legendOf = (raw: string, legend: VotePdf["legend"]): string => legend[legendKey(raw)] ?? UNKNOWN_LEGEND;

/** 表の右上の「（６月２４日　本会議）」。1 本の中では同じ日 */
function meetingDate(pages: readonly PageGeometry[]): string {
  const days = new Set(pages.flatMap((p) => textLines(p.items)).flatMap((line) => /（([0-9０-９]+月[0-9０-９]+日)本会議）/.exec(joinText(line))?.[1] ?? []));
  if (days.size !== 1) throw new Error(`議決日（「（６月２４日　本会議）」）が 1 つに決まらない（${[...days].join("、")}）`);
  return [...days][0];
}

/** 表の下の注記 → 議案番号ごとの議決日。知らない注記は読み飛ばさない */
function exceptionalDates(outside: readonly Item[]): Map<string, string> {
  const notes = textLines(outside).map(joinText).filter((line) => line.includes("※"));
  return new Map(notes.map((note) => {
    const m = /^※(第[0-9０-９]+号)は([0-9０-９]+月[0-9０-９]+日)本会議で(?:可決|否決|同意|承認|認定)$/.exec(note);
    if (!m) throw new Error(`表の外の注記が読めない（${note}）`);
    return [m[1], m[2]];
  }));
}

/* ---------- 表 ---------- */

interface TableArea {
  top: number;
  bottom: number;
  items: Item[];
  vlines: VLine[];
  hlines: HLine[];
}

/** 左端の縦線が切れるところで表を分ける。上から順 */
function tableAreas({ items, vlines, hlines }: PageGeometry): TableArea[] {
  const left = Math.min(...vlines.map((v) => v.x));
  const spans: { top: number; bottom: number }[] = [];
  for (const { y0, y1 } of vlines.filter((v) => v.x < left + EPS).sort((a, b) => b.y1 - a.y1)) {
    const last = spans.at(-1);
    if (last && y1 > last.bottom - EPS) last.bottom = Math.min(last.bottom, y0);
    else spans.push({ top: y1, bottom: y0 });
  }
  const inside = (y: number, s: { top: number; bottom: number }) => within(y, s.bottom - EPS, s.top + EPS);
  return spans.map((s) => ({
    ...s,
    items: items.filter((i) => within(i.cy, s.bottom, s.top)),
    vlines: vlines.filter((v) => inside((v.y0 + v.y1) / 2, s)),
    hlines: hlines.filter((h) => inside(h.y, s)),
  }));
}

const descending = (values: number[]): number[] => cluster(values).reverse();

function readTable(area: TableArea, outside: readonly Item[], later: ReadonlyMap<string, string>, page: number, previous: VotePdfTable | undefined): VotePdfTable {
  const label = `page ${page} の y=${Math.round(area.top)} の表`;
  const xs = cluster(area.vlines.map((v) => v.x));
  const ys = descending(area.hlines.filter((h) => h.x0 < xs[0] + EPS * 2).map((h) => h.y));
  const columns = xs.slice(1).map((_, c) => area.items.filter((i) => bandIndex(xs, i.cx) === c));
  const cell = (c: number, top: number, bottom: number): Item[] => (columns[c] ?? []).filter((i) => within(i.cy, bottom, top));

  const headers = LEFT_HEADERS.map((_, c) => joinText(cell(c, ys[0], ys[1])));
  const headed = LEFT_HEADERS.every((name, c) => headers[c] === name || (c === 0 && /^(議案|請願)番号$/.test(headers[0])));
  if (!headed && (!previous || headers[0].endsWith("番号"))) throw new Error(`${label}: 列の見出しが違う（${headers.join("｜")}）`);
  const { kind, members } = headed ? { kind: kindOf(outside, area.top, label), members: readMembers(area, xs, ys, label) } : previous!;
  if (members.length !== xs.length - 1 - LEFT_HEADERS.length) throw new Error(`${label}: 縦線が ${xs.length} 本で、議員 ${members.length} 人と合わない`);

  const rowYs = headed ? ys.slice(1) : ys;
  const rows = rowYs.slice(1).map((bottom, r): VotePdfRow => {
    const text = (c: number): string => joinText(cell(c, rowYs[r], bottom));
    const printed = text(0);
    const number = printed.replace("※", "");
    const dateText = later.get(number) ?? "";
    if (printed.includes("※") !== (dateText !== "")) throw new Error(`${label}: ${printed} の ※ と、表の下の注記が合わない`);
    // 議決結果は縦書き。2 列に折り返すと（`可決及び認定`）右の列が先
    const result = textColumns(cell(7, rowYs[r], bottom)).reverse().flat().map((i) => i.str).join("");
    const row = {
      number, title: text(1), dateText, result,
      counts: { present: text(2), voting: text(3), yes: text(4), no: text(5), continued: text(6) },
      cells: members.map((_, m) => markOf(cell(LEFT_HEADERS.length + m, rowYs[r], bottom))),
    };
    if ([number, row.title, result].includes("")) throw new Error(`${label} の ${r + 1} 行目: 番号・件名・議決結果のどれかが空（${number}｜${row.title}｜${result}）`);
    return row;
  });
  return { page, kind, members, rows };
}

/** ちょうど 1 文字のときだけ採る。空や 2 文字を「欠席」などと推定しない */
const markOf = (items: readonly Item[]): string => {
  const text = joinText(items);
  return [...text].length === 1 ? text : UNKNOWN_CELL;
};

/** 表のすぐ上の行（`２　議員提出議案`） */
function kindOf(outside: readonly Item[], top: number, label: string): string {
  const line = textLines(outside.filter((i) => i.cy > top)).at(-1) ?? [];
  const kind = /^[0-9０-９]+((?:知事提出議案|議員提出議案|委員会提出議案|請願).*?)(?:（[0-9０-９]+月[0-9０-９]+日本会議）)?$/.exec(joinText(line))?.[1];
  if (kind === undefined) throw new Error(`${label}: 表の見出し（「１　知事提出議案」）が読めない（${joinText(line)}）`);
  return kind;
}

function readMembers({ items, vlines, hlines }: TableArea, xs: readonly number[], ys: readonly number[], label: string): VotePdfMember[] {
  const seats: number[] = xs.slice(LEFT_HEADERS.length);
  const groupBottom = hlines.find((h) => within(h.y, ys[1] + EPS, ys[0] - EPS) && h.x1 > seats[0] + EPS)?.y;
  if (groupBottom === undefined) throw new Error(`${label}: 会派と氏名の境の横線が無い`);
  // 会派の境の縦線だけが、会派の欄を通る
  const middle = (ys[0] + groupBottom) / 2;
  const groupXs = cluster(vlines.filter((v) => within(middle, v.y0, v.y1) && v.x > seats[0] - EPS).map((v) => v.x));
  // 隣り合う会派が `参政 維新` と 1 つの文字列になっている本がある
  const headings = items.filter((i) => within(i.cy, groupBottom, ys[0])).flatMap(splitWords).sort((a, b) => a.cx - b.cx);
  return seats.slice(1).map((right, c) => {
    const nameText = joinText(items.filter((i) => within(i.cy, ys[1], groupBottom) && bandIndex(seats, i.cx) === c));
    const g = bandIndex(groupXs, (seats[c] + right) / 2);
    const group = headings.filter((w) => g !== undefined && bandIndex(groupXs, w.cx) === g).map((w) => w.str).join("");
    if (nameText === "" || group === "") throw new Error(`${label}: ${c + 1} 人目の氏名「${nameText}」か会派「${group}」が読めない`);
    return { nameText, group };
  });
}
