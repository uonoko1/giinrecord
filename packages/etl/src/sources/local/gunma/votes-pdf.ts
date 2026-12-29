import { bandIndex, cluster, EPS, within, type PageGeometry } from "../pdf-table.ts";
import { joinText, textLines } from "../cell-text.ts";
import { readGlyphPages } from "../kochi/glyphs.ts";
import { inBox, readCells } from "../yamanashi/votes-pdf.ts";
import { parseSessionName, type SessionName } from "./sessions.ts";

/**
 * 群馬県議会「議決結果」PDF の表復元（#769）。
 *
 * 表は罫線で区切られ、左から 議案番号｜件名｜議決結果｜表決者数｜賛成者数｜反対者数、その右に議員が 1 人 1 列。
 * 見出しは上段が会派名（横書き）、下段が議員名（縦書き）。
 *
 * - 続きのページには見出しが無い本がある。縦の罫線の位置が前のページと同じときだけ、氏名を引き継ぐ
 * - 決算は、番号と件名の欄が 1 つに結合された行がある。そのうち記号の無い行は、下の行をまとめる見出しで、採決ではない
 * - `getTextContent` は記号を `○ ○ ○` のように 1 つにまとめるので、1 字ずつの位置で読む
 */
const HEADERS = ["議案番号", "件名", "議決結果", "表決者数", "賛成者数", "反対者数"];

export interface VotePdfMember {
  nameText: string;
  /** 会派の見出しの原文 */
  group: string;
}

export interface VotePdfRow {
  page: number;
  number: string;
  title: string;
  result: string;
  /** 人数の欄の原文 */
  counts: { voting: string; yes: string; no: string };
  /** members と同じ順。1 文字に決まらないセルは UNKNOWN_CELL */
  cells: string[];
}

export interface VotePdf extends SessionName {
  /** 表題の「（知事提出議案…」 */
  kind: string;
  /** 表題の「12/11議決分」。書かれていない本では undefined */
  voted?: { month: number; day: number };
  /** `※…議員の欄の「議」は議長の略です` の氏名。書かれていない本では undefined */
  chairNote?: string;
  members: VotePdfMember[];
  rows: VotePdfRow[];
}

const KIND = /議決結果(?:一覧)?[（(](.+?議案)/;
const VOTED = /(\d{1,2})[/月](\d{1,2})日?議決分/;
const CHAIR_NOTE = /※(.+?)議員の欄の「議」は議長の略です/;

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  // 件名の頭と末尾に、幅 0 の空白（U+200B）が入る本がある
  const pages = (await readGlyphPages(bytes)).map((p) => ({ ...p, items: p.items.map((t) => ({ ...t, str: t.str.replaceAll("\u200b", "") })) }));
  const lines = pages.flatMap((p) => textLines(p.items).map(joinText));
  const heading = lines.map((l) => l.normalize("NFKC")).find((l) => parseSessionName(l.replace(/^◎/, "")));
  const session = parseSessionName(heading?.replace(/^◎/, "") ?? "");
  const kind = heading?.match(KIND)?.[1];
  if (!heading || !session || !kind) throw new Error(`表題が読めない（${heading ?? lines[0] ?? "文字が無い"}）`);
  const voted = heading.match(VOTED);

  const rows: VotePdfRow[] = [];
  let table: Table | undefined;
  for (const [i, page] of pages.entries()) {
    const label = `page ${i + 1}`;
    table = readTable(page, table, label);
    rows.push(...readRows(page, table, i + 1));
  }
  if (!table || rows.length === 0) throw new Error("採決の行が 1 つも無い");
  return {
    ...session, kind,
    voted: voted ? { month: Number(voted[1]), day: Number(voted[2]) } : undefined,
    chairNote: lines.map((l) => l.match(CHAIR_NOTE)?.[1]).find((n) => n !== undefined),
    members: table.members, rows,
  };
}

interface Table {
  /** 縦の境界（左 6 列 ＋ 議員の列）。昇順 */
  xs: number[];
  /** 議案の行の境界。上から順 */
  rowYs: number[];
  members: VotePdfMember[];
}

export function readTable({ items, vlines, hlines }: PageGeometry, previous: Table | undefined, label: string): Table {
  const xs = cluster(vlines.map((l) => l.x));
  const seatX = (xs[xs.length - 2] + xs[xs.length - 1]) / 2;
  // 行がページの下端で終わるとき、その下の横線が無い本がある（657002.pdf の 2 ページ目）。右端の縦線の下端も境界に数える
  const bottom = Math.min(...vlines.filter((l) => Math.abs(l.x - xs[xs.length - 1]) <= EPS).map((l) => l.y0));
  const ys = cluster([bottom, ...hlines.filter((l) => l.x0 <= seatX && l.x1 >= seatX).map((l) => l.y)]).reverse();
  const [top, groupBottom, bodyTop] = ys;
  const headers = bodyTop === undefined ? [] : HEADERS.map((_, c) => joinText(inBox(items, xs[c], xs[c + 1], bodyTop, top)));
  if (headers.join("｜") === HEADERS.join("｜")) {
    const members = readMembers({ items, vlines, hlines }, xs, [top, groupBottom, bodyTop], label);
    if (previous && JSON.stringify(previous.members) !== JSON.stringify(members)) throw new Error(`${label}: 議員の並びが前のページと違う`);
    return { xs, rowYs: ys.slice(2), members };
  }
  // 見出しの無い続きのページ。列の位置が同じでなければ、氏名を当てる根拠が無い
  if (!previous || previous.xs.length !== xs.length || xs.some((x, i) => Math.abs(x - previous.xs[i]) > EPS)) {
    throw new Error(`${label}: 列の見出しが違う（${headers.join("｜")}）`);
  }
  return { xs, rowYs: ys, members: previous.members };
}

function readMembers({ items, vlines }: PageGeometry, xs: readonly number[], [top, groupBottom, bodyTop]: number[], label: string): VotePdfMember[] {
  const seats = xs.slice(HEADERS.length);
  // 会派の境の縦線だけが、会派名の段を通る
  const middle = (top + groupBottom) / 2;
  const groupXs = cluster(vlines.filter((l) => l.y0 <= middle && l.y1 >= middle && l.x > seats[0] - EPS).map((l) => l.x));
  // 「（無所属）」の開き括弧は字の中心が枠の上に出るので、枠の中かどうかは字の下端で決める
  const underTop = items.filter((t) => t.y < top);
  const groups = groupXs.slice(1).map((x1, g) => joinText(inBox(underTop, groupXs[g], x1, groupBottom, Infinity)));
  return seats.slice(1).map((x1, c) => {
    const nameText = joinText(inBox(items, seats[c], x1, bodyTop, groupBottom));
    const group = groups[bandIndex(groupXs, (seats[c] + x1) / 2) ?? -1] ?? "";
    if (nameText === "" || group === "") throw new Error(`${label}: 議員の列 ${c + 1} の氏名「${nameText}」か会派「${group}」が読めない`);
    return { nameText, group };
  });
}

export function readRows({ items, vlines }: PageGeometry, { xs, rowYs }: Table, page: number): VotePdfRow[] {
  const seats = xs.slice(HEADERS.length);
  const outside = inBox(items, seats[0], seats[seats.length - 1], -Infinity, rowYs[rowYs.length - 1]).filter((t) => /[○×]/.test(t.str));
  if (outside.length > 0) throw new Error(`page ${page}: 表の行に入らない記号が ${outside.length} 個ある`);
  return rowYs.slice(1).flatMap((y0, r) => {
    const y1 = rowYs[r];
    const middle = (y0 + y1) / 2;
    const text = (from: number, to: number) => joinText(inBox(items, xs[from], xs[to], y0, y1));
    const merged = !vlines.some((l) => Math.abs(l.x - xs[1]) <= EPS && within(middle, l.y0, l.y1));
    const [result, voting, yes, no] = [2, 3, 4, 5].map((c) => text(c, c + 1));
    const row = { page, number: merged ? "" : text(0, 1), title: merged ? text(0, 2) : text(1, 2), result, counts: { voting, yes, no } };
    const marks = inBox(items, seats[0], seats[seats.length - 1], y0, y1);
    if (merged && marks.length === 0 && [result, voting, yes, no].join("") === "") return [];
    if ([row.title, result].includes("")) throw new Error(`page ${page} の ${r + 1} 行目: 件名か議決結果が空（${row.number}｜${row.title}｜${result}）`);
    return [{ ...row, cells: readCells(items, seats, y0, y1) }];
  });
}
