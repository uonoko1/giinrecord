import { bandIndex, cluster, EPS, within, type Item, type PageGeometry } from "../pdf-table.ts";
import { joinText, textLines } from "../cell-text.ts";
import { legendKey } from "../glyph-variants.ts";
import { readGlyphPages } from "../kochi/glyphs.ts";
import { sessionKey } from "./sessions.ts";
import { reiwaYear } from "./site.ts";

/**
 * 沖縄県議会「議案等に対する議員の賛否の状況」PDF（#774）。
 *
 * どのページにも見出しの付いた表が 1 つあり、上から 3 本の横線が見出しを作る。
 *
 * ```
 *   ───────────────────────────── 横線 0
 *           │件名│議決月日│…│反対者数│  会派         │ …
 *                                  ───────────── 横線 1（議員の欄だけ）
 *                                  │氏名（縦書き）│ …
 *   ───────────────────────────── 横線 2
 *   甲第1号議案│令和…│7/30│…│0│○│○│議│－│ …
 * ```
 *
 * 左の欄は会期で並びも本数も違う（令和7年の臨時会は左端に「知事提出議案」の縦書きの欄がある）ので、
 * 位置で決めずに見出しの文字で引く。議員の欄は「反対者数」の右から始まる。
 *
 * 文字は 1 字ずつの位置で読む。`getTextContent` は「乙第11号議案 工事請負契約について」「否決 少数」のように、
 * 縦線をまたいで隣の欄まで 1 つにまとめることがある（2026-12-29 に 57 本で 65 個）。
 */

/** 読めないセル。推定で埋めない */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

export interface VotePdfMember {
  /** 氏名の原文（縦書きを上から繋ぎ、間の空白を除く） */
  nameText: string;
  /** 会派の見出しの原文 */
  group: string;
}

export interface VotePdfRow {
  number: string;
  title: string;
  /** 議決月日の原文（`7/30`） */
  dateText: string;
  result: string;
  /** 備考の原文（`多数` `少数`。空のことが多い） */
  remarks: string;
  counts: { present: string; voting: string; yes: string; no: string };
  /** 議員の並びと同じ長さ */
  cells: string[];
}

export interface VotePdfSection {
  /** 1 始まり */
  page: number;
  members: VotePdfMember[];
  rows: VotePdfRow[];
}

export interface VotePdf {
  /** 表題の原文（`令和７年第１回議会（定例会）`） */
  headingText: string;
  /** 会期ページの `SessionLink.key` と同じ形（`2025年第1回定例会`） */
  sessionKey: string;
  legend: Record<string, string>;
  /** 1 ページに 1 つ。議員の並びはページごとに読む */
  sections: VotePdfSection[];
  /** 採決しなかった議案（記号が 1 つも無く、欄に斜線を引いた行） */
  withoutVote: { number: string; title: string; remarks: string }[];
}

const HEADING = /^令和([元0-9０-９]+)年第([0-9０-９]+)回議会（(定例会|臨時会)）$/;
/** `「○」：賛成　「×」：反対` */
const LEGEND_ENTRY = /「(.)」[：:]([^「]+)/g;
/** 凡例の下の注記。`議` の記号は凡例の行に無く、意味はここにしか書かれていない */
const CHAIR_NOTE = /^※(議長)（副議長が議長にかわる場合も含む）は、過半数議決の場合、議決に加わる権利（表決権）はなく/;

const LEFT_HEADERS = {
  title: "件名", date: "議決月日", result: "議決結果", remarks: "備考", present: "出席者数", voting: "表決者数", yes: "賛成者数", no: "反対者数",
} as const;
type LeftColumn = keyof typeof LEFT_HEADERS;

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  const pages = await readGlyphPages(bytes);
  const first = pages[0];
  if (!first || first.items.length === 0) throw new Error("PDF に文字が無い");
  const sections: VotePdfSection[] = [];
  const withoutVote: VotePdf["withoutVote"] = [];
  for (const [i, page] of pages.entries()) {
    const { members, rows } = readTable(page, i + 1);
    withoutVote.push(...rows.filter(isWithoutVote).map(({ number, title, remarks }) => ({ number, title, remarks })));
    sections.push({ page: i + 1, members, rows: rows.filter((r) => !isWithoutVote(r)).map(fillUnknown) });
  }
  return { ...headingOf(first.items), legend: legendIn(first.items), sections, withoutVote };
}

function headingOf(items: readonly Item[]): Pick<VotePdf, "headingText" | "sessionKey"> {
  const hits = textLines(items).flatMap((line) => HEADING.exec(joinText(line)) ?? []);
  if (hits.length !== 4) throw new Error(`表題（令和N年第N回議会）が 1 つに決まらない（${hits.join("｜")}）`);
  const [headingText, year, round, kind] = hits;
  return { headingText, sessionKey: sessionKey(reiwaYear(year), round, kind) };
}

/** 会期で記号が変わる（令和2年は `＊`、平成25年は `公`）ので、PDF ごとに読む */
function legendIn(items: readonly Item[]): Record<string, string> {
  const lines = textLines(items).map(joinText);
  const legend = Object.fromEntries(lines.flatMap((line) => [...line.matchAll(LEGEND_ENTRY)].map(([, mark, meaning]) => [mark, meaning])));
  if (legend["○"] === undefined) throw new Error("凡例（「○」：賛成）が読めない");
  const chair = lines.map((line) => CHAIR_NOTE.exec(line)?.[1]).find((s) => s !== undefined);
  // 令和8年11月定例会は `議`、`議長` の 2 通りに書く
  return chair === undefined ? legend : { ...legend, "議": chair, "議長": chair };
}

/**
 * セルの横棒 → 凡例の `－`（U+FF0D）。令和7年第4回の請願・陳情の表は `‐`（U+2010）、任期より前の表には `―` と `-` もある（#774）。
 * `-` を「欠席」に使う県がある（滋賀）ので、共有の表（glyph-variants.ts）には足さない。
 */
const DASHES: Readonly<Record<string, string>> = { "‐": "－", "―": "－", "-": "－" };

/** 凡例に無い記号には意味を付けない */
export function legendOf(raw: string, legend: VotePdf["legend"]): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  const key = legendKey(raw);
  return legend[DASHES[key] ?? key] ?? UNKNOWN_LEGEND;
}

const isWithoutVote = (row: VotePdfRow): boolean => row.cells.every((c) => c === "") && row.dateText === "";
/** 記号の無い欄を「欠席」などと推定しない */
export const fillUnknown = (row: VotePdfRow): VotePdfRow => ({ ...row, cells: row.cells.map((c) => (c === "" ? UNKNOWN_CELL : c)) });

function readTable(page: PageGeometry, pageNo: number): { members: VotePdfMember[]; rows: VotePdfRow[] } {
  const label = `page ${pageNo}`;
  const xs = cluster(page.vlines.map((v) => v.x));
  const ys = cluster(page.hlines.map((h) => h.y)).reverse();
  if (ys.length < 4) throw new Error(`${label}: 横線が ${ys.length} 本しか無い`);
  const inColumn = xs.slice(1).map((_, k) => page.items.filter((it) => bandIndex(xs, it.cx) === k));
  const cell = (col: number, top: number, bottom: number): string => joinText(inColumn[col].filter((it) => within(it.cy, top, bottom)));

  const headers = inColumn.map((_, k) => cell(k, ys[0], ys[2]));
  const column = (name: LeftColumn): number => {
    const k = headers.indexOf(LEFT_HEADERS[name]);
    if (k < 0) throw new Error(`${label}: 見出し「${LEFT_HEADERS[name]}」が無い（${headers.slice(0, 11).join("｜")}）`);
    return k;
  };
  const left = Object.fromEntries(Object.keys(LEFT_HEADERS).map((name) => [name, column(name as LeftColumn)])) as Record<LeftColumn, number>;
  const seats = inColumn.map((_, k) => k).slice(left.no + 1);

  // 会派の境の縦線だけが、横線 1 を越えて横線 0 まで届く
  const groupEdges = cluster(page.vlines.filter((v) => v.y1 > ys[0] - EPS && v.x > xs[left.no + 1] - EPS).map((v) => v.x));
  const groupItems = page.items.filter((it) => within(it.cy, ys[0], ys[1]));
  const members = seats.map((k) => {
    const nameText = cell(k, ys[1], ys[2]);
    const g = bandIndex(groupEdges, (xs[k] + xs[k + 1]) / 2);
    const group = joinText(groupItems.filter((it) => g !== undefined && bandIndex(groupEdges, it.cx) === g));
    if (nameText === "" || group === "") throw new Error(`${label}: ${k + 1} 列目の氏名「${nameText}」か会派「${group}」が読めない`);
    return { nameText, group };
  });

  const rows = ys.slice(3).map((bottom, i): VotePdfRow => {
    const at = (col: number): string => cell(col, ys[i + 2], bottom);
    return {
      number: at(left.title - 1),
      title: at(left.title),
      dateText: at(left.date),
      result: at(left.result),
      remarks: at(left.remarks),
      counts: { present: at(left.present), voting: at(left.voting), yes: at(left.yes), no: at(left.no) },
      cells: seats.map(at),
    };
  });
  return { members, rows };
}
