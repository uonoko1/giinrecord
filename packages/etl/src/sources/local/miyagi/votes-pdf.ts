import { bandIndex, cluster, EPS, EDGE, joinVertical, readPages, within, type Item, type PageGeometry } from "../pdf-table.ts";
import { legendKey } from "../glyph-variants.ts";

/**
 * 宮城県議会「各議員の表決状況」PDF の表復元（Issue #157）。
 *
 * レイアウト（A4 横、1 ページに議案 20〜25 行）:
 *   見出し行: 「各議員の表決状況」「第398回宮城県議会（令和7年11月定例会）」、凡例（＜会派名＞ 略称：正式名称 / ＜表決方法＞ 簡易・起立 / ＜賛否欄＞ ○×議欠－除棄白）
 *   表: 左 10 列（議案等番号＝種別＋番号・件名・議決月日・出席者数・表決者数・賛成者数・反対者数・表決方法・議決結果）＋ 議員の列（1 人 1 列）。
 *       議員の列は上段に会派（結合セル）、その下に縦書きの氏名（1 文字 1 テキスト）。本文のセルは凡例の 1 文字。
 *
 * 方針: 文字の位置を推定で並べ替えない。罫線（PDF に細い矩形として描かれている）から列と行の境界を取り、
 * 各テキストの中心がどのセルに入るかだけで置く。1 セルに 1 文字が入らなければ（空・2 つ以上・境界上）そのセルは UNKNOWN_CELL。
 * 凡例に無い値が出たら例外（丸めない）。ページごとの議員の並びが違えば例外。
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

export interface VotePdfLegend {
  /** セルの値 → 凡例の意味（「○」→「賛成」） */
  votes: Record<string, string>;
  /** 表決方法 → 凡例の意味（「簡易」→「簡易表決(異議の有無を諮る)」） */
  methods: Record<string, string>;
  /** 会派略称 → 正式名称（「自民」→「自由民主党・県民会議」） */
  groups: Record<string, string>;
}

export interface VotePdfMember {
  /** 縦書きの氏名を上から並べたもの。空きマスは半角空白 1 つ（例「柚木 貴光」。5 文字で埋まる「さとう道昭」には入らない） */
  nameText: string;
  /** 会派見出しの原文（略称。「21世紀ｸ」は NFKC で「21世紀ク」） */
  groupText: string;
  /** 凡例で引いた正式名称 */
  group: string;
}

export interface VotePdfRow {
  page: number;
  kind: string;
  number: string;
  title: string;
  /** 議決月日の原文（「12/17」） */
  dateText: string;
  counts: { present: number; voting: number; yes: number; no: number };
  methodText: string;
  result: string;
  /** members と同じ順。置けなかったセルは UNKNOWN_CELL */
  cells: string[];
}

export interface VotePdf {
  sessionLabel: string;
  sessionId: string;
  /** 見出しの和暦（令和N年）を西暦にしたもの */
  sessionYear: number;
  /** 見出しの「M月定例会」の月 */
  sessionMonth: number;
  legend: VotePdfLegend;
  members: VotePdfMember[];
  rows: VotePdfRow[];
  unknownCells: number;
}

const LEFT_HEADERS = [/議案等番/, /号/, /件名/, /議決月日/, /出席者数/, /表決者数/, /賛成者数/, /反対者数/, /表決方法/, /議決結果/];
const SESSION_LABEL = /^第(\d+)回宮城県議会（(令和|平成)(\d+)年(\d+)月(定例会|臨時会)）$/;
const LEGEND_HEADING = /^＜.+＞$/;

/** 空白（全角を含む）を除く */
const squash = (s: string): string => s.replace(/\s+/g, "");

/** 上の行から、同じ行の中は左から読む */
const readingOrder = (items: Item[]): string => items.sort((a, b) => b.y - a.y || a.x - b.x).map((i) => i.str).join("");

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  const pages = await readPages(bytes);
  if (pages.length === 0) throw new Error("PDF has no pages");
  const head = parseHeader(pages[0].items);
  const legend = parseLegend(pages[0].items, head.tableTop);
  let members: VotePdfMember[] | undefined;
  const rows: VotePdfRow[] = [];
  for (const [p, page] of pages.entries()) {
    const pageNo = p + 1;
    const pageHead = parseHeader(page.items);
    if (pageHead.sessionLabel !== head.sessionLabel) throw new Error(`page ${pageNo}: session label ${pageHead.sessionLabel} !== ${head.sessionLabel}`);
    const grid = buildGrid(page, pageHead.tableTop, pageNo);
    const pageMembers = readMembers(page, grid, legend, pageNo);
    checkLeftHeaders(page, grid, pageNo);
    members ??= pageMembers;
    if (JSON.stringify(members) !== JSON.stringify(pageMembers)) throw new Error(`page ${pageNo}: member columns differ from page 1`);
    const pageRows = readRows(page, grid, pageNo, members.length);
    for (const row of pageRows) checkCellsAgainstLegend(row.cells, legend.votes, `page ${row.page} ${row.kind} ${row.number}`);
    rows.push(...pageRows);
  }
  if (!members || members.length === 0) throw new Error("no member columns found");
  if (rows.length === 0) throw new Error("no rows found");
  const unknownCells = rows.flatMap((r) => r.cells).filter((c) => c === UNKNOWN_CELL).length;
  return { ...head, legend, members, rows, unknownCells };
}

/**
 * 宮城だけの字形の揺れ: `-` U+002D → `－` U+FF0D（#901。第391回 `hyouketsu060313.pdf` の 1 セル）。
 *
 * 共有の `glyph-variants.ts` には足さない。滋賀の凡例は `-` U+002D そのものを「欠席」の鍵にしている
 * （`Kg220_240424-sanpi.pdf`）ので、共有の表で寄せると滋賀の凡例から `-` が引けなくなる（#950 の奈良と同じ判断）。
 * 宮城の 13 本の凡例に `-` U+002D は出てこない（`－` U+FF0D が「議場に不在」の鍵）ので、宮城の中では意味が衝突しない。
 * 第391回の 1 個は知事提出議案1 の最後の議員のセルで、公表数（出席59 / 表決57）と矛盾しない。
 * 寄せた先が凡例に無ければ、これまでどおり例外になる（#674 / #569）。
 */
const MIYAGI_GLYPH_VARIANTS: Readonly<Record<string, string>> = { "-": "－" };

/** セルの原文 → 凡例を引く鍵。共有の揺れ（〇 U+3007・✕ U+2715）に、宮城だけの `-` → `－` を足す。 */
export const miyagiLegendKey = (raw: string): string =>
  [...legendKey(raw)].map((c) => MIYAGI_GLYPH_VARIANTS[c] ?? c).join("");

/** 凡例に無い値が出たら例外（丸めない・推定しない）。UNKNOWN_CELL だけは通す。字形の揺れは凡例の記号に寄せて引く（#674 / #901）。 */
export function checkCellsAgainstLegend(cells: readonly string[], votes: Record<string, string>, label: string): void {
  for (const c of cells) {
    if (c === UNKNOWN_CELL) continue;
    if (!(miyagiLegendKey(c) in votes)) throw new Error(`${label}: cell value "${c}" is not in the legend (${Object.keys(votes).join("")})`);
  }
}

/* ---------- header & legend ---------- */

function parseHeader(items: Item[]): { sessionLabel: string; sessionId: string; sessionYear: number; sessionMonth: number; tableTop: number } {
  const label = items.find((i) => SESSION_LABEL.test(i.str));
  if (!label) throw new Error("session label (第N回宮城県議会（…）) not found in page header");
  const [, sessionId, era, eraYear, month] = label.str.match(SESSION_LABEL)!;
  // 表の上端 = 凡例の見出し（＜…＞）のうち最も低いもの。会派見出し・氏名・列見出しはこの下。
  const tableTop = Math.min(...items.filter((i) => LEGEND_HEADING.test(i.str)).map((i) => i.y));
  if (!Number.isFinite(tableTop)) throw new Error("legend headings (＜会派名＞ …) not found");
  const sessionYear = (era === "令和" ? 2018 : 1988) + Number(eraYear);
  return { sessionLabel: label.str, sessionId, sessionYear, sessionMonth: Number(month), tableTop };
}

function parseLegend(items: Item[], tableTop: number): VotePdfLegend {
  const heads = items.filter((i) => LEGEND_HEADING.test(i.str)).sort((a, b) => a.x - b.x);
  const methodsHead = heads.find((h) => h.str === "＜表決方法＞");
  const votesHead = heads.find((h) => h.str === "＜賛否欄＞");
  if (!heads.some((h) => h.str === "＜会派名＞") || !methodsHead || !votesHead) throw new Error(`legend headings missing: ${heads.map((h) => h.str).join(" ")}`);
  const legend: VotePdfLegend = { votes: {}, methods: {}, groups: {} };
  // 凡例の行は表の上端のすぐ上（60pt 以内）にある「X：Y」の形のアイテム。どの見出しの下かは x で決める。
  const legendRows = items.filter((i) => i.y < tableTop && /^[^：]+：.+$/.test(i.str) && i.y > tableTop - 60);
  for (const it of legendRows) {
    const [key, ...rest] = it.str.split("：");
    const target = it.x >= votesHead.x - 20 ? legend.votes : it.x >= methodsHead.x - 20 ? legend.methods : legend.groups;
    // 賛否の記号（－ など）は原文のまま。会派略称だけ NFKC（見出しの「21世紀ｸ」と合わせる）
    const k = squash(target === legend.groups ? key.normalize("NFKC") : key);
    if (k in target) throw new Error(`legend key ${k} appears twice`);
    target[k] = squash(rest.join("："));
  }
  if (Object.values(legend).some((t) => Object.keys(t).length === 0)) throw new Error(`legend incomplete: ${JSON.stringify(legend)}`);
  return legend;
}

/* ---------- grid ---------- */

interface Grid {
  /** 表の上端・本文の上端（列見出し・氏名の下の罫線）・下端 */
  top: number;
  bodyTop: number;
  bottom: number;
  /** 左 10 列の境界（11 本）。[0] が表の左端 */
  leftCols: number[];
  /** 議員の列の境界（議員数＋1 本）。[0] が左 10 列の右端 */
  voteCols: number[];
  /** 会派の結合セルの境界（会派数＋1 本） */
  groupCols: number[];
  /** 会派見出しの下（氏名の上）の罫線 */
  groupBottom: number;
  /** 本文の行境界（上から下へ降順） */
  rowLines: number[];
  /** 種別（議案等番号の左側）の結合セルの境界（降順） */
  kindLines: number[];
}

function buildGrid(page: PageGeometry, tableTop: number, pageNo: number): Grid {
  const label = `page ${pageNo}`;
  const vl = page.vlines.filter((l) => l.y1 <= tableTop + 2 && l.y1 - l.y0 > 20);
  const hl = page.hlines.filter((l) => l.y <= tableTop + 2);
  if (vl.length === 0 || hl.length === 0) throw new Error(`${label}: no table rules found`);
  const top = Math.max(...hl.map((l) => l.y));
  const bottom = Math.min(...hl.map((l) => l.y));
  const left = Math.min(...vl.map((l) => l.x));
  const right = Math.max(...vl.map((l) => l.x));
  // 会派見出しの下の罫線は表の右側だけに引かれている（左 10 列の見出しは 1 段）。表の上端の次に高い、右端まで届く線。
  const wide = hl.filter((l) => l.x1 >= right - 2).map((l) => l.y);
  const groupBottom = cluster(wide).filter((y) => y < top - 2).sort((a, b) => b - a)[0];
  // 本文の上端: 表の全幅に引かれた線のうち、表の上端の次に高いもの。
  const full = cluster(hl.filter((l) => l.x0 <= left + 2 && l.x1 >= right - 2).map((l) => l.y)).sort((a, b) => b - a);
  const bodyTop = full.find((y) => y < top - 2);
  if (groupBottom === undefined || bodyTop === undefined || groupBottom <= bodyTop) throw new Error(`${label}: header rules not found (top ${top}, groupBottom ${groupBottom}, bodyTop ${bodyTop})`);
  // 列境界は本文まで届く縦線。そのうち会派見出しの上端まで届く線が会派の境界。
  const colXs = cluster(vl.filter((l) => l.y0 <= bodyTop + 2).map((l) => l.x));
  const groupXs = cluster(vl.filter((l) => l.y1 >= top - 2 && l.y0 <= bodyTop + 2).map((l) => l.x));
  if (colXs.length < 12) throw new Error(`${label}: too few column rules (${colXs.length})`);
  // 議員の列は左 10 列の右端から始まり、そこは会派の境界でもあるはず。
  const voteStart = colXs[10];
  if (!groupXs.some((x) => Math.abs(x - voteStart) <= EPS)) throw new Error(`${label}: vote area does not start at a group boundary (col 10 at ${voteStart.toFixed(1)}, group rules ${groupXs.map((x) => x.toFixed(1)).join(" ")})`);
  const leftCols = colXs.slice(0, 11);
  // x を横切る本文の横罫線（上から下へ）。行は件名列、種別の結合セルは種別列で取る。
  const linesCrossing = (x: number) => cluster(hl.filter((l) => l.x0 <= x && l.x1 >= x && l.y <= bodyTop + 2).map((l) => l.y)).sort((a, b) => b - a);
  const rowLines = linesCrossing((leftCols[2] + leftCols[3]) / 2);
  const kindLines = linesCrossing((leftCols[0] + leftCols[1]) / 2);
  if (rowLines.length < 2 || kindLines.length < 2) throw new Error(`${label}: row rules not found`);
  if (Math.abs(rowLines[0] - bodyTop) > EPS || Math.abs(rowLines[rowLines.length - 1] - bottom) > EPS) throw new Error(`${label}: body rows do not span the table`);
  return {
    top,
    bodyTop,
    bottom,
    leftCols,
    voteCols: colXs.slice(10),
    groupCols: groupXs.filter((x) => x >= voteStart - EPS),
    groupBottom,
    rowLines,
    kindLines,
  };
}

/* ---------- members ---------- */

function readMembers(page: PageGeometry, grid: Grid, legend: VotePdfLegend, pageNo: number): VotePdfMember[] {
  const label = `page ${pageNo}`;
  const groups: { x0: number; x1: number; text: string; name: string }[] = [];
  for (let g = 0; g + 1 < grid.groupCols.length; g++) {
    const x0 = grid.groupCols[g];
    const x1 = grid.groupCols[g + 1];
    const chars = page.items.filter((i) => within(i.cx, x0, x1) && within(i.cy, grid.groupBottom, grid.top));
    const text = squash(readingOrder(chars)).normalize("NFKC");
    if (text === "") throw new Error(`${label}: group heading at [${x0.toFixed(1)},${x1.toFixed(1)}] has no text`);
    // 凡例の＜会派名＞は略称と正式名称が同じ会派を書かない本がある（第394〜397回の `無所属`。第388・389回は
    // `無所属：無所属` と書いている）。凡例に無ければ見出しの原文をそのまま会派名にする（文字を足さない。#901 / #569）。
    const name = legend.groups[text] ?? text;
    groups.push({ x0, x1, text, name });
  }
  const members: VotePdfMember[] = [];
  for (let c = 0; c + 1 < grid.voteCols.length; c++) {
    const x0 = grid.voteCols[c];
    const x1 = grid.voteCols[c + 1];
    const chars = page.items.filter((i) => within(i.cx, x0, x1) && within(i.cy, grid.bodyTop, grid.groupBottom));
    if (chars.length === 0) throw new Error(`${label}: member column ${c} has no name`);
    const nameText = joinVertical(chars);
    const group = groups.find((g) => within((x0 + x1) / 2, g.x0, g.x1));
    if (!group) throw new Error(`${label}: member column "${nameText}" is not under any group heading`);
    members.push({ nameText, groupText: group.text, group: group.name });
  }
  return members;
}

/** 左 10 列の見出しが期待どおりか（レイアウト変化の検出） */
function checkLeftHeaders(page: PageGeometry, grid: Grid, pageNo: number): void {
  for (const [c, expected] of LEFT_HEADERS.entries()) {
    const text = readingOrder(page.items.filter((i) => within(i.cx, grid.leftCols[c], grid.leftCols[c + 1]) && within(i.cy, grid.bodyTop, grid.top)));
    if (!expected.test(text)) throw new Error(`page ${pageNo}: column ${c} header "${text}" does not match ${expected}`);
  }
}

/* ---------- rows ---------- */

/** 種別の結合セル。縦書き 1 文字ずつのことも、横書き 1 アイテム（「決議案」。番号列にはみ出す）のこともあるので、左端の x で列を決める */
function readKinds(body: Item[], grid: Grid): { y0: number; y1: number; text: string }[] {
  const kinds: { y0: number; y1: number; text: string }[] = [];
  for (let k = 0; k + 1 < grid.kindLines.length; k++) {
    const y1 = grid.kindLines[k];
    const y0 = grid.kindLines[k + 1];
    const chars = body.filter((i) => within(i.x + 1, grid.leftCols[0], grid.leftCols[1]) && within(i.cy, y0, y1));
    kinds.push({ y0, y1, text: squash(joinVertical(chars)) });
  }
  return kinds;
}

function readRows(page: PageGeometry, grid: Grid, pageNo: number, memberCount: number): VotePdfRow[] {
  const body = page.items.filter((i) => within(i.cy, grid.bottom, grid.bodyTop));
  const kinds = readKinds(body, grid);
  const rows: VotePdfRow[] = [];
  for (let r = 0; r + 1 < grid.rowLines.length; r++) {
    const y1 = grid.rowLines[r];
    const y0 = grid.rowLines[r + 1];
    const inRow = body.filter((i) => within(i.cy, y0, y1));
    if (inRow.length === 0) continue; // 空の行（余白）
    const cellText = (c: number) => squash(readingOrder(inRow.filter((i) => within(i.cx, grid.leftCols[c], grid.leftCols[c + 1]))));
    const [number, title, dateText, present, voting, yes, no, methodText, result] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(cellText);
    const nums = [present, voting, yes, no];
    const rowLabel = `page ${pageNo} row ${r + 1} (${number} ${title})`;
    // 番号は空のことがある（決議案）。他は必須
    if (title === "" || dateText === "" || methodText === "" || result === "") throw new Error(`${rowLabel}: incomplete row (title/date/method/result)`);
    if (!/^\d{1,2}\/\d{1,2}$/.test(dateText)) throw new Error(`${rowLabel}: date "${dateText}" is not M/D`);
    if (nums.some((n) => !/^\d+$/.test(n))) throw new Error(`${rowLabel}: counts "${nums.join(",")}" are not numbers`);
    const kind = kinds.find((k) => within((y0 + y1) / 2, k.y0, k.y1));
    if (!kind || kind.text === "") throw new Error(`${rowLabel}: 議案種別 not found`);
    // 表決のセル: 各議員の列に、この行の文字がちょうど 1 つ入るときだけ採用
    const cells: string[] = new Array(memberCount).fill(UNKNOWN_CELL);
    const hits: Item[][] = Array.from({ length: memberCount }, () => []);
    const unplaced: Item[] = [];
    for (const it of inRow) {
      if (it.cx <= grid.voteCols[0]) continue;
      // 行境界に近い文字も置かない
      if (!within(it.cy, y0 + EDGE, y1 - EDGE)) { unplaced.push(it); continue; }
      const c = bandIndex(grid.voteCols, it.cx);
      if (c === undefined) unplaced.push(it);
      else hits[c].push(it);
    }
    for (const [c, hit] of hits.entries()) {
      if (hit.length === 1 && hit[0].str.length === 1) cells[c] = hit[0].str;
    }
    // 境界上の文字: 隣り合う列のどちらか分からないので両方を不明にする
    for (const it of unplaced) {
      for (let c = 0; c < memberCount; c++) {
        if (it.cx >= grid.voteCols[c] - EDGE && it.cx <= grid.voteCols[c + 1] + EDGE) cells[c] = UNKNOWN_CELL;
      }
    }
    rows.push({
      page: pageNo,
      kind: kind.text,
      number,
      title,
      dateText,
      counts: { present: Number(present), voting: Number(voting), yes: Number(yes), no: Number(no) },
      methodText,
      result,
      cells,
    });
  }
  return rows;
}
