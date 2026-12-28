import { bandIndex, cluster, EDGE, EPS, joinVertical, within, type Item, type PageGeometry } from "../pdf-table.ts";
import { readGlyphPages } from "./glyphs.ts";
import { warekiYear } from "./site.ts";
import { legendKey } from "../glyph-variants.ts";

/**
 * 三重県議会「議員別の賛否等の状況」PDF（月ごとに 1 本）の表復元（Issue #203）。
 *
 * 表は左 8 列（議案等番号・件名・議決月日・出席者数・表決者数・賛成・反対・議決結果）と議員 1 人 1 列。
 * 議員の列は上段が会派の結合セル、その下が縦書きの氏名。ヘッダは全ページで繰り返される。
 *
 * 文字の位置を推定で並べ替えない。罫線から列と行の境界を取り、各文字の中心が入るセルにだけ置く。
 * 1 セルに 1 文字が入らなければ UNKNOWN_CELL。凡例に無い値、ページごとに違う議員の並びは例外。
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

export interface VotePdfMember {
  /** 縦書きの氏名を上から並べたもの。空きマスは半角空白 1 つ（例「市野 修平」。5 文字で埋まる「中瀬古初美」には入らない）。異体字セレクタも原文のまま */
  nameText: string;
  /** 会派見出しの原文（正式名称。「新政みえ」「日本共産党」） */
  group: string;
}

export interface VotePdfRow {
  page: number;
  /** 議案等番号の接頭辞（「議案」「諮問」「請願」「意見書案」「議提議案」…） */
  kind: string;
  /** 議案等番号の番号部分の原文（「第79号」「第26案」「３号」） */
  number: string;
  title: string;
  /** 議決月日の原文（「2/27」） */
  dateText: string;
  counts: { present: number; voting: number; yes: number; no: number };
  result: string;
  /** members と同じ順。置けなかったセルは UNKNOWN_CELL */
  cells: string[];
}

export interface VotePdf {
  /** 表題の原文（「令和８年定例会（２月）」） */
  title: string;
  /** 表題の会期部分の原文（「令和８年定例会」）。会期 index の h2 と突合する */
  sessionName: string;
  year: number;
  month: number;
  /** セルの値 → 凡例の意味（「○」→「賛成」） */
  legend: Record<string, string>;
  members: VotePdfMember[];
  rows: VotePdfRow[];
  unknownCells: number;
  pages: number;
}

// 表題の showText は「議案等の審議結果」まで繋がることがあるので末尾は縛らない
const TITLE = /^((令和|平成)([０-９0-9]+|元)年(?:第[０-９0-9]+回)?(?:定例会|臨時会))（([０-９0-9]+)月）/;
/**
 * 凡例の 1 項目「{記号}：{意味}」。6 項目が 1 つの showText に繋がった本があるので `g` で全部拾う（#841）。
 * 意味は次の「{1 文字}：」の直前まで。貪欲な `(.+)` だと 1 件にまとまり、残りの記号が凡例から落ちる。
 */
const LEGEND_ITEM = /(.)：(.+?)(?=.：|$)/gu;
/** テキスト全体が凡例項目の並びなら項目を返す。余りがあれば凡例ではないので空 */
function splitLegendText(raw: string): { key: string; desc: string }[] {
  const text = raw.trim();
  const out: { key: string; desc: string }[] = [];
  let end = 0;
  for (const m of text.matchAll(LEGEND_ITEM)) {
    if (m.index !== end) return [];
    out.push({ key: m[1], desc: m[2] });
    end = m.index + m[0].length;
  }
  return end === text.length ? out : [];
}
export const splitLegendTextForTest = splitLegendText;
// 賛成・反対の列見出しは 2 文字（「者数」は付かない）
const LEFT_HEADERS = ["議案等番号", "件名", "議決月日", "出席者数", "表決者数", "賛成", "反対", "議決結果"] as const;
/**
 * 議案等番号のセル →（種別, 番号）。どちらも原文のまま返す（#569）。採決 id が一次資料と一致するよう、
 * `意見書案３号` を `意見書案第３号` に直さず、`意見書第26案` を `第26号` にしない（#901。151 本で 3 形を実測）。
 * 先頭の `(.+?)` が最短一致なので `議案第79号` は（議案, 第79号）に割れる。
 */
const NUMBER_CELL = /^(.+?)(?:(第[0-9０-９]+号)|(第[0-9０-９]+案)|([0-9０-９]+号))$/;

/**
 * 割らずに読み、例外で止まった本だけグリフに割って読み直す（#982）。
 *
 * 1 つの showText に複数セルぶんの文字を入れる本は、割らないと 1 アイテムが 1 列に落ちる。
 * 全部の本を割ると表題と凡例が 1 文字ずつになり、読めていた本が読めなくなる。どのアイテムを割るかの
 * 規則は作らない（誤れば別人の列に票が落ちる。#569）。2 段目も同じ `parseFrom` の検査をすべて通る。
 */
export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  try {
    return await parseFrom(await readGlyphPages(bytes));
  } catch (first) {
    let pages;
    try {
      pages = await readGlyphPages(bytes, { splitGlyphs: true });
    } catch {
      throw first;
    }
    try {
      return await parseFrom(pages);
    } catch (second) {
      throw new Error(`${(first as Error).message} / after splitting glyphs: ${(second as Error).message}`);
    }
  }
}

async function parseFrom(pages: PageGeometry[]): Promise<VotePdf> {
  if (pages.length === 0) throw new Error("PDF has no pages");
  const head = parseHeader(pages[0].items, 1);
  const legend = parseLegend(pages[0].items, head.tableTop, 1);
  let members: VotePdfMember[] | undefined;
  const rows: VotePdfRow[] = [];
  let unknownCells = 0;
  for (let p = 0; p < pages.length; p++) {
    const page = pages[p];
    const pageHead = parseHeader(page.items, p + 1);
    if (pageHead.title !== head.title) throw new Error(`page ${p + 1}: title ${pageHead.title} !== ${head.title}`);
    const grid = buildGrid(page, pageHead.tableTop, p + 1);
    const pageMembers = readMembers(page, grid, p + 1);
    if (!members) members = pageMembers;
    else if (JSON.stringify(members) !== JSON.stringify(pageMembers)) throw new Error(`page ${p + 1}: member columns differ from page 1`);
    const pageRows = readRows(page, grid, p + 1, members.length);
    for (const row of pageRows) {
      checkCellsAgainstLegend(row.cells, legend, `page ${row.page} ${row.kind}${row.number}`);
      unknownCells += row.cells.filter((c) => c === UNKNOWN_CELL).length;
    }
    rows.push(...pageRows);
  }
  if (!members || members.length === 0) throw new Error("no member columns found");
  if (rows.length === 0) throw new Error("no rows found");
  return { title: head.title, sessionName: head.sessionName, year: head.year, month: head.month, legend, members, rows, unknownCells, pages: pages.length };
}

/** 凡例に無い値が出たら例外。UNKNOWN_CELL は通す。字形の揺れ（〇 U+3007・✕ U+2715）は凡例の記号に寄せて引く（#674） */
export function checkCellsAgainstLegend(cells: readonly string[], legend: Record<string, string>, label: string): void {
  for (const c of cells) {
    if (c === UNKNOWN_CELL) continue;
    if (!(legendKey(c) in legend)) throw new Error(`${label}: cell value "${c}" is not in the legend (${Object.keys(legend).join("")})`);
  }
}

/**
 * 上から下、同じ行なら左から右に並べる（#999）。三重の中だけで使う。
 *
 * 同じ行の y が丸め誤差で最下位ビットだけ違うと、`(b.y - a.y || a.x - b.x)` は左右を誤差で決める
 * （`000073636.pdf` で `議案等番号` が `案等番号議` になっていた）。比較関数に許容差を入れると
 * 非推移的になり、`sort` の結果が入力の順序で変わる。だから先に `cluster()` で y を行に丸め、
 * 整数の行番号と x で比べる。
 *
 * 許容差は一群の最大の文字高さの 1e-5。三重の 151 本では d/h が 1e-12〜1e-9 と 1e-5 の帯に 1 対も無く、
 * 本物の行の差は群の許容差の 11.95 倍以上離れている。他県には同じ空白帯が無い（佐賀は余裕 1.04 倍）ので、
 * 共有層（`pdf-table.ts`）には置かない（#953）。
 */
function rowOrdered(chars: readonly Item[]): Item[] {
  if (chars.length <= 1) return [...chars];
  // 対ごとではなく一群でひとつ（対ごとだと比較が非対称になる）
  const tol = Math.max(...chars.map((c) => c.h), 1) * 1e-5;
  const rows = cluster(chars.map((c) => c.y), tol);
  const rowOf = new Map<Item, number>();
  for (const c of chars) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < rows.length; i++) {
      const d = Math.abs(rows[i] - c.y);
      if (d < bestD) { bestD = d; best = i; }
    }
    rowOf.set(c, best);
  }
  // `rows` は昇順（下から上）なので、行番号の降順が上から下
  return [...chars].sort((a, b) => rowOf.get(b)! - rowOf.get(a)! || a.x - b.x);
}
export const rowOrderedForTest = rowOrdered;

function squash(text: string): string {
  return text.replace(/[\s　]+/g, "");
}

function joinRow(chars: readonly Item[]): string {
  return squash(rowOrdered(chars).map((i) => i.str).join(""));
}

/* ---------- header & legend ---------- */

/**
 * 同じ行の文字を x の順に繋ぎ、行ごとに `{ y, text }` を上から返す（#867 A-2）。
 *
 * 表題と凡例を 1 文字ずつ別の showText で置く本がある（151 本中 19 本）。繋ぐのは並べ替えだけで、
 * 繋いでも `TITLE` / 凡例の形に当たらなければ従来どおり例外になる。行は、y の差が行頭の文字の高さの
 * 半分以上で切る（表題と凡例の行間は 8.5pt、表題の文字は 11.8pt）。
 */
function joinedLines(items: Item[]): { y: number; text: string }[] {
  if (items.length === 0) return [];
  const sorted = rowOrdered(items);
  const out: { y: number; text: string }[] = [];
  let line: Item[] = [];
  const flush = () => { if (line.length > 0) out.push({ y: line[0].y, text: line.map((i) => i.str).join("") }); };
  for (const it of sorted) {
    if (line.length > 0 && Math.abs(it.y - line[0].y) >= Math.max(line[0].h, 1) / 2) {
      flush();
      line = [];
    }
    line.push(it);
  }
  flush();
  return out;
}

function parseHeader(items: Item[], pageNo: number): { title: string; sessionName: string; year: number; month: number; tableTop: number } {
  // 1 アイテムで当たるものを先に使い、無ければ繋いだ行から探す（#867 A-2）
  const lines = joinedLines(items);
  const single = items.find((i) => TITLE.test(i.str.trim()));
  const raw = single ? single.str.trim() : lines.map((l) => l.text.trim()).find((l) => TITLE.test(l));
  if (raw === undefined) throw new Error(`page ${pageNo}: title (令和N年定例会（M月）) not found`);
  const m = raw.match(TITLE)!;
  const singleYs = items.filter((i) => splitLegendText(i.str).length > 0).map((i) => i.y);
  const legendYs = singleYs.length > 0 ? singleYs : lines.filter((l) => splitLegendText(l.text).length > 0).map((l) => l.y);
  if (legendYs.length === 0) throw new Error(`page ${pageNo}: legend (○：賛成 …) not found`);
  // tableTop は凡例の最下行。表の境界そのものは buildGrid が罫線から取る
  return { title: m[0], sessionName: m[1], year: warekiYear(m[2], m[3]), month: Number(m[4].normalize("NFKC")), tableTop: Math.min(...legendYs) };
}

function parseLegend(items: Item[], tableTop: number, pageNo: number): Record<string, string> {
  const legend: Record<string, string> = {};
  // 単体で凡例と読めるアイテムが 1 つでもあれば繋いだ行は見ない（読めていた本の凡例を変えない）
  const singles = items.filter((i) => splitLegendText(i.str).length > 0).map((i) => ({ y: i.y, text: i.str }));
  const sources = singles.length > 0 ? singles : joinedLines(items);
  for (const src of sources) {
    if (src.y < tableTop - EPS) continue;
    for (const { key, desc } of splitLegendText(src.text)) {
      if (key in legend) throw new Error(`page ${pageNo}: legend key ${key} appears twice`);
      legend[key] = squash(desc);
    }
  }
  if (Object.keys(legend).length === 0) throw new Error(`page ${pageNo}: legend empty`);
  return legend;
}

/* ---------- grid ---------- */

interface Grid {
  /** 表の上端（会派見出しの上の罫線）・本文の上端（氏名の下の罫線）・下端 */
  top: number;
  bodyTop: number;
  bottom: number;
  /** 会派見出しの下（氏名の上）の罫線 */
  groupBottom: number;
  /** 左 8 列の境界（9 本）。[8] が表決エリアの左端 */
  leftCols: number[];
  /** 議員の列の境界（議員数＋1 本）。[0] が左 8 列の右端 */
  voteCols: number[];
  /** 会派の結合セルの境界 */
  groupCols: number[];
  /** 本文の行境界（全幅の罫線。上から下へ降順） */
  rowLines: number[];
}

function buildGrid(page: PageGeometry, legendBottom: number, pageNo: number): Grid {
  const label = `page ${pageNo}`;
  const vl = page.vlines.filter((l) => l.y0 < legendBottom);
  const hl = page.hlines.filter((l) => l.y < legendBottom);
  if (vl.length === 0 || hl.length === 0) throw new Error(`${label}: no table rules found`);
  const colXs = cluster(vl.map((l) => l.x));
  const left = colXs[0];
  const right = colXs[colXs.length - 1];
  // 全幅の罫線 = 表の上端＋本文の行境界（見出し行・会派・氏名の区切りは全幅ではない）
  const full = cluster(hl.filter((l) => l.x0 <= left + 2 && l.x1 >= right - 2).map((l) => l.y)).sort((a, b) => b - a);
  if (full.length < 3) throw new Error(`${label}: too few full-width rules (${full.length})`);
  const top = full[0];
  const bodyTop = full[1];
  const rowLines = full.slice(1);
  const bottom = full[full.length - 1];
  // 会派見出しの下の罫線: 表決エリアだけに引かれた線（全幅ではない）で、top と bodyTop の間にあるもの
  const seg = cluster(hl.filter((l) => l.y < top - EPS && l.y > bodyTop + EPS).map((l) => l.y));
  if (seg.length !== 1) throw new Error(`${label}: expected one group-bottom rule between top and body, got ${seg.length}`);
  const groupBottom = seg[0];
  if (colXs.length < LEFT_HEADERS.length + 2) throw new Error(`${label}: too few column rules (${colXs.length})`);
  const leftCols = colXs.slice(0, LEFT_HEADERS.length + 1);
  const voteCols = colXs.slice(LEFT_HEADERS.length);
  // 表決エリアの左端は会派の結合セルの境界（表の上端まで届く縦線）でもある
  const groupXs = cluster(vl.filter((l) => l.y1 >= top - EPS).map((l) => l.x));
  const voteStart = voteCols[0];
  if (!groupXs.some((x) => Math.abs(x - voteStart) <= EPS)) throw new Error(`${label}: vote area does not start at a group boundary (${voteStart.toFixed(1)})`);
  const groupCols = groupXs.filter((x) => x >= voteStart - EPS);
  if (groupCols.length < 2) throw new Error(`${label}: no group boundaries found`);
  return { top, bodyTop, bottom, groupBottom, leftCols, voteCols, groupCols, rowLines };
}

/* ---------- members ---------- */

/**
 * 見出しを読む。全部の文字が同じ高さに並ぶなら横書きなので左から右へ、そうでなければ縦書きなので
 * 列を右から左へ、各列を上から下へ読む（#901）。
 *
 * 横書きは、グリフに割って読み直した本にだけ 1 文字ずつ現れる（`001277412.pdf` は会派見出し 4 つが
 * 1 つの showText に入っている）。縦書きとして読むと `新政みえ` が `えみ政新` になる（#1535）。
 *
 * 長い会派名は 2 列に折り返す。y を先に見て並べると左右の列が 1 文字ずつ混ざり、
 * `草の根運動いが` が `運草動のい根が` になっていた。x を文字高さの半分の幅でクラスタに分け、
 * クラスタを右から、各クラスタを上から読む。1 列の見出しではクラスタが 1 つなので結果は変わらない。
 */
export function readVerticalHeading(chars: readonly Item[]): string {
  if (chars.length === 0) return "";
  const w = Math.max(...chars.map((c) => c.h), 1) / 2;
  const ys = chars.map((c) => c.y);
  if (Math.max(...ys) - Math.min(...ys) < w) return squash([...chars].sort((a, b) => a.x - b.x).map((c) => c.str).join(""));
  const xs = cluster(chars.map((c) => c.x), w).sort((a, b) => b - a);
  let out = "";
  for (const cx of xs) {
    const col = chars.filter((c) => Math.abs(c.x - cx) <= w).sort((a, b) => b.y - a.y);
    out += col.map((c) => c.str).join("");
  }
  return squash(out);
}

function readMembers(page: PageGeometry, grid: Grid, pageNo: number): VotePdfMember[] {
  const label = `page ${pageNo}`;
  // 左 8 列の見出し（bodyTop〜top の結合セル）が期待どおりか（レイアウト変化の検出）
  for (let c = 0; c < LEFT_HEADERS.length; c++) {
    const chars = page.items.filter((i) => within(i.cx, grid.leftCols[c], grid.leftCols[c + 1]) && within(i.cy, grid.bodyTop, grid.top));
    const text = joinRow(chars);
    if (text !== LEFT_HEADERS[c]) throw new Error(`${label}: column ${c} header "${text}" !== ${LEFT_HEADERS[c]}`);
  }
  // 会派見出し（結合セル。正式名称がそのまま載る。凡例は無い）
  const groups: { x0: number; x1: number; name: string }[] = [];
  for (let g = 0; g + 1 < grid.groupCols.length; g++) {
    const x0 = grid.groupCols[g];
    const x1 = grid.groupCols[g + 1];
    const chars = page.items.filter((i) => within(i.cx, x0, x1) && within(i.cy, grid.groupBottom, grid.top));
    const name = readVerticalHeading(chars);
    if (name === "") throw new Error(`${label}: group heading between ${x0.toFixed(1)} and ${x1.toFixed(1)} is empty`);
    groups.push({ x0, x1, name });
  }
  const members: VotePdfMember[] = [];
  for (let c = 0; c + 1 < grid.voteCols.length; c++) {
    const x0 = grid.voteCols[c];
    const x1 = grid.voteCols[c + 1];
    const chars = page.items.filter((i) => within(i.cx, x0, x1) && within(i.cy, grid.bodyTop, grid.groupBottom));
    if (chars.length === 0) throw new Error(`${label}: member column ${c} has no name`);
    const nameText = joinVertical(chars);
    const mid = (x0 + x1) / 2;
    const group = groups.find((g) => within(mid, g.x0, g.x1));
    if (!group) throw new Error(`${label}: member column "${nameText}" is not under any group heading`);
    members.push({ nameText, group: group.name });
  }
  return members;
}

/* ---------- rows ---------- */

function readRows(page: PageGeometry, grid: Grid, pageNo: number, memberCount: number): VotePdfRow[] {
  const label = `page ${pageNo}`;
  const body = page.items.filter((i) => within(i.cy, grid.bottom, grid.bodyTop));
  const rows: VotePdfRow[] = [];
  for (let r = 0; r + 1 < grid.rowLines.length; r++) {
    const y1 = grid.rowLines[r];
    const y0 = grid.rowLines[r + 1];
    const inRow = body.filter((i) => within(i.cy, y0, y1));
    if (inRow.length === 0) continue; // 空の行（余白）
    const cellText = (c: number) => joinRow(inRow.filter((i) => within(i.cx, grid.leftCols[c], grid.leftCols[c + 1])));
    const numberCell = cellText(0);
    const title = cellText(1);
    const dateText = cellText(2).normalize("NFKC");
    const nums = [3, 4, 5, 6].map(cellText).map((n) => n.normalize("NFKC"));
    const result = cellText(7);
    const rowLabel = `${label} row ${r + 1} (${numberCell} ${title})`;
    if (title === "" || dateText === "" || result === "") throw new Error(`${rowLabel}: incomplete row (title/date/result)`);
    const nm = numberCell.match(NUMBER_CELL);
    if (!nm) throw new Error(`${rowLabel}: 議案等番号 "${numberCell}" is not {種別}第N号`);
    if (!/^\d{1,2}\/\d{1,2}$/.test(dateText)) throw new Error(`${rowLabel}: date "${dateText}" is not M/D`);
    if (nums.some((n) => !/^\d+$/.test(n))) throw new Error(`${rowLabel}: counts "${nums.join(",")}" are not numbers`);
    // 表決のセル: 各議員の列に、この行の文字がちょうど 1 つ入るときだけ採用（境界上・空・複数は UNKNOWN_CELL）
    const cells: string[] = new Array(memberCount).fill(UNKNOWN_CELL);
    const hits: Item[][] = Array.from({ length: memberCount }, () => []);
    const unplaced: Item[] = [];
    for (const it of inRow) {
      if (it.cx <= grid.voteCols[0]) continue;
      if (!within(it.cy, y0 + EDGE, y1 - EDGE)) { unplaced.push(it); continue; }
      const c = bandIndex(grid.voteCols, it.cx);
      if (c === undefined) unplaced.push(it);
      else hits[c].push(it);
    }
    for (let c = 0; c < memberCount; c++) {
      if (hits[c].length === 1 && [...hits[c][0].str].length === 1) cells[c] = hits[c][0].str;
    }
    // 境界上の文字: 隣り合う列のどちらか分からないので両方を不明にする
    for (const it of unplaced) {
      for (let c = 0; c < memberCount; c++) {
        if (it.cx >= grid.voteCols[c] - EDGE && it.cx <= grid.voteCols[c + 1] + EDGE) cells[c] = UNKNOWN_CELL;
      }
    }
    rows.push({
      page: pageNo,
      kind: nm[1],
      number: nm[2] ?? nm[3] ?? nm[4],
      title,
      dateText,
      counts: { present: Number(nums[0]), voting: Number(nums[1]), yes: Number(nums[2]), no: Number(nums[3]) },
      result,
      cells,
    });
  }
  return rows;
}
