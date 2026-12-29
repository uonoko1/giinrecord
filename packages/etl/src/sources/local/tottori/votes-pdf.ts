import { bandIndex, cluster, EDGE, EPS, readPages, within, type Item, type PageGeometry, type RotatedPageGeometry, type VLine } from "../pdf-table.ts";
import { unrotate } from "../aomori/votes-pdf.ts";
import { toIsoDate } from "./site.ts";
import { legendKey } from "../glyph-variants.ts";

/**
 * 鳥取県議会「議決結果（令和N年M月D日議決分）」PDF の表復元（Issue #184）。
 *
 * レイアウト（A4 横）:
 *   1 ページ目の見出し: 「令和8年6月定例会」「議決結果（令和8年6月29日議決分）」（議決日は PDF 全体で 1 つ）
 *   表: 左 2 列（議案等番号＝種別（縦書き「知事提案」「議員提案」「陳情」「請願」）＋番号（「第１号」「7年－11」）、件名）、
 *       議員の列（上段に会派の結合セル「自由民主党」…、その下に縦書き「入江議員」。同姓は「浜田一議員」のように名の 1 文字付き）、
 *       右 5 列（賛成者数・反対者数・表決者数・議決結果・表決方法）。
 *       節見出しの行（「【議案】 … 議案に対する賛否」「【請願・陳情】 委員長報告 … 委員長報告に対する賛否」）が節の先頭にある。
 *       請願・陳情の節では 件名 と議員の列の間に「委員長報告」の列が入る（賛否は委員長報告に対するもの）。
 *   凡例: 表の最終ページの表の下「【凡例】 賛否欄 「○」賛成 「×」反対 「議」議長 …」。表決方法の凡例は無い。
 *   凡例より後ろに「別紙」（陳情の本文）のページが付くことがある。表ではないので読まない（trailingPages に数える）。
 *
 * 方針（宮城と同じ）: 文字の位置を推定で並べ替えない。罫線（細い矩形）から列と行の境界を取り、各テキストの中心が入るセルにだけ置く。
 * 1 セルに 1 文字が入らなければ UNKNOWN_CELL。凡例に無い値が出たら例外。ページごとの議員の並びが違えば例外。
 * 件名は「件名」列の左端に揃った行だけ（陳情の本文の引用は 1 文字分インデントされているので含めない）。
 * 長い陳情の行がページをまたぐと、次のページの先頭に本文の続きだけの行（番号・件名・賛否が無い）が入り、表の上端より上（罫線の外）に
 * 同じ番号の行が繰り返されることがある（陳情だけの PDF の 2 ページ目）。罫線の外の文字は置けないので読まず、本文だけの行は行として数えない。
 * 同じ番号の行が 2 回出た場合は、ここでは消さず呼び出し側（rollcalls.ts）が内容の一致を確かめて 1 件にする。
 *
 * 令和5年6月定例会の請願 05-19 と陳情 05-17 だけ、委員長報告が「審議未了」で、各議員の欄が「不採択」「採択」「趣旨採択」の語、
 * 人数の欄が「不採択24」「採択・趣旨採択9」になっている（#1273）。賛成・反対に置き換えず、どちらも原文のまま残す。
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

export interface VotePdfLegend {
  /** セルの値 → 凡例の意味（「○」→「賛成」）。語で書かれたセルは、語そのもの（「不採択」→「不採択」）か、※ の注記の原文 */
  votes: Record<string, string>;
}

export interface VotePdfMember {
  /** 縦書きの原文（「入江議員」「浜田一議員」） */
  nameText: string;
  /** 会派見出しの原文（「自由民主党」） */
  group: string;
}

export interface VotePdfRow {
  page: number;
  /** 種別の原文（「知事提案」「議員提案」「陳情」「請願」） */
  kind: string;
  /** 番号（NFKC。「第1号」「7年-11」） */
  number: string;
  /** 件名の原文（列の左端に揃った行を上から結合）。繰り返しの行では空 */
  title: string;
  /**
   * 節見出しの行にある賛否の対象の原文（「議案に対する賛否」「委員長報告に対する賛否」）。節見出しの無い PDF（議員提出議案だけの版）では省略。
   * 各議員の欄が賛否の記号でなく「不採択」などの語の行でも省略（県の議決結果ページも、その行の「委員長報告に対する賛否」を「－」にしている）
   */
  voteSubject?: string;
  /** 委員長報告の列の原文（請願・陳情の節だけ） */
  committeeReport?: string;
  /** 人数の欄。数字だけでない行（「不採択24」）では省略し、countsRaw に列見出しごとの原文を残す */
  counts?: { yes: number; no: number; voting: number };
  countsRaw?: string;
  methodText: string;
  result: string;
  /** members と同じ順。置けなかったセルは UNKNOWN_CELL */
  cells: string[];
}

export interface VotePdf {
  /** 「令和8年6月定例会」 */
  sessionLabel: string;
  /** 議決日（ISO） */
  date: string;
  legend: VotePdfLegend;
  members: VotePdfMember[];
  rows: VotePdfRow[];
  unknownCells: number;
  /** 凡例より後のページ（陳情の「別紙」など、表ではないページ）の数。読まない */
  trailingPages: number;
}

/** 件名の見出しセルには前ページから続く陳情の本文がはみ出すことがある（陳情だけの PDF の 2 ページ目）ので前方一致 */
const LEFT_HEADERS = [/^議案等番号$/, /^件名/];
const RIGHT_HEADERS = [/^賛成者数$/, /^反対者数$/, /^表決者数$/, /^議決結果$/, /^表決方法$/];
/** 種別（縦書き）は議案等番号の列の左端に寄っている。 */
const KIND_INDENT = 8;
/** 太い罫線（会派や提出者の境）は 2pt を超える本がある（令和5年8月臨時会。拾わないと 2 件の採決が 1 行に潰れる）。奈良と同じ値 */
const MAX_RULE_THICKNESS = 3;
/** 記号の代わりに議員の欄に書かれる語（「採択※１」の ※ は表の下の注記を指す）と、そのときの人数の欄 */
const WORD_CELL = /^(不採択|採択|趣旨採択)(※\d+)?$/;
const WORD_COUNT = /^(不採択|採択|趣旨採択)(・(不採択|採択|趣旨採択))*\d+$/;
/**
 * 件名のセルには件名そのものと、その下に引用された陳情・条文の本文が入る（#901）。
 * 読める 43 本・1,678 行で数えた字下げ（2026-09-21）:
 *   件名 1.3〜5.6pt / 引用の 1 行目 10.8〜12.5pt / 引用の折り返し 6.4〜7.4pt / 前ページから続く本文だけの行 7.4pt
 * 件名と引用の折り返しは 0.8pt しか離れていないので、x の閾値 1 本では分けない。
 *
 * QUOTE_INDENT: 件名は必ずセルの上から始まるので、上から読んで 10pt 以上字下げされた行に当たったら、そこから下は全部引用。
 *   （直す前は字下げ 4pt でふるっていて、令和6年2月定例会の 5.5pt 字下げの件名が空になり会期ごと落ちていた）
 * CONTINUATION_INDENT: 件名の列にしか文字が無い行は前ページから続く本文で、採決ではないので行に数えない。
 *   6.5 に上げると 7.4pt のその行を採決と読み違えて例外になる。
 */
const CONTINUATION_INDENT = 4;
const QUOTE_INDENT = 10;
/** 令和5年6月・9月定例会は引用の 1 行目が罫線から 6.5〜9.4pt しか下がらず、件名は 1.2〜1.7pt（#1273）。同じセルの件名の 1 行目と比べれば 5pt 以上離れている */
const QUOTE_STEP = 4.5;

/**
 * `/Rotate 90` の本（令和5年5月臨時会・9月定例会。#1273）を表示どおりの向きに直す。
 * 青森の `unrotate` は文字を字の高さ 1 つぶん下に置く。鳥取は会派の見出しの段が低く、そのままでは PDF の題名が会派の段に入るので戻す。
 */
function upright(page: RotatedPageGeometry): PageGeometry {
  if (page.rotate === 0) return page;
  const turned = unrotate(page);
  return { ...turned, items: turned.items.map((i) => ({ ...i, y: i.y + i.h, cy: i.cy + i.h })) };
}

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  const pages = (await readPages(bytes, { maxRuleThickness: MAX_RULE_THICKNESS })).map(upright);
  if (pages.length === 0) throw new Error("PDF has no pages");
  const head = parseHeader(pages[0]);
  let legend: VotePdfLegend | undefined;
  let members: VotePdfMember[] | undefined;
  const rows: VotePdfRow[] = [];
  const footnotes: Record<string, string> = {};
  let subject: string | undefined;
  let trailingPages = 0;
  for (let p = 0; p < pages.length; p++) {
    if (legend) { trailingPages++; continue; } // 凡例の後ろは表ではない（「別紙」の陳情文など）
    const page = pages[p];
    const pageNo = p + 1;
    const grid = buildGrid(page, pageNo);
    const pageMembers = readMembers(page, grid, pageNo);
    checkColumnHeaders(page, grid, pageNo);
    if (!members) members = pageMembers;
    else if (JSON.stringify(members) !== JSON.stringify(pageMembers)) throw new Error(`page ${pageNo}: member columns differ from page 1`);
    const read = readRows(page, grid, pageNo, members.length, subject);
    subject = read.subject;
    rows.push(...read.rows);
    Object.assign(footnotes, readFootnotes(page, grid.bottom));
    legend = parseLegend(page, grid.bottom);
  }
  if (!members || members.length === 0) throw new Error("no member columns found");
  if (rows.length === 0) throw new Error("no rows found");
  if (!legend) throw new Error("legend (【凡例】 賛否欄) not found");
  let unknownCells = 0;
  for (const row of rows) {
    for (const c of row.cells) {
      const word = c.normalize("NFKC").match(WORD_CELL);
      if (word) legend.votes[c] = wordMeaning(word, footnotes, `page ${row.page} ${row.kind} ${row.number}`);
    }
    checkCellsAgainstLegend(row.cells, legend.votes, `page ${row.page} ${row.kind} ${row.number}`);
    unknownCells += row.cells.filter((c) => c === UNKNOWN_CELL).length;
  }
  return { ...head, legend, members, rows, unknownCells, trailingPages };
}

/** 凡例に無い値が出たら例外（丸めない・推定しない）。UNKNOWN_CELL だけは通す。字形の揺れ（〇 U+3007・✕ U+2715）は凡例の記号に寄せて引く（#674）。 */
export function checkCellsAgainstLegend(cells: readonly string[], votes: Record<string, string>, label: string): void {
  for (const c of cells) {
    if (c === UNKNOWN_CELL) continue;
    if (!(legendKey(c) in votes)) throw new Error(`${label}: cell value "${c}" is not in the legend (${Object.keys(votes).join("")})`);
  }
}

/** 語で書かれたセルの意味。語はそのまま出し、※ が付いていれば表の下の注記を出す。注記が見つからなければ例外。 */
function wordMeaning([word, , mark]: RegExpMatchArray, footnotes: Record<string, string>, label: string): string {
  if (!mark) return word;
  const note = footnotes[mark];
  if (!note) throw new Error(`${label}: footnote ${mark} for "${word}" not found`);
  return note;
}

/** 文字を上から下・左から右に並べて結合（空白は除く）。 */
function joinText(chars: readonly Item[]): string {
  return [...chars].sort((a, b) => b.y - a.y || a.x - b.x).map((c) => c.str).join("").replace(/[\s　]+/g, "");
}

/* ---------- header & legend ---------- */

/**
 * 同じ y に並ぶ文字アイテムを x 順につないだ行（#901）。見出しが 1 アイテムの本も、
 * `令和` / `7` / `年` / `2` / `月定例会` のように割れている本（令和7年2月定例会）もあるので、行にしてから探す。
 */
function textLines(source: readonly Item[]): string[] {
  const rows = new Map<number, Item[]>();
  for (const it of source) {
    const key = [...rows.keys()].find((y) => Math.abs(y - it.y) <= EPS) ?? it.y;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key)!.push(it);
  }
  return [...rows.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, items]) => [...items].sort((a, b) => a.x - b.x).map((i) => i.str).join(""));
}

/** 同じ行に「令和7年2月定例会」と「議決結果（令和7年3月24日議決分）」が並ぶので、行の中のどこかに当てる。 */
const SESSION_LABEL_IN_LINE = /(令和|平成)(\d+|元)年\d{1,2}月(定例会|臨時会)/;
/** NFKC の後なので全角の括弧は半角になっている。 */
const DATE_HEADING_IN_LINE = /議決結果\((.+?)議決分\)/;

function parseHeader(page: PageGeometry): { sessionLabel: string; date: string } {
  const lines = textLines(page.items).map((l) => l.normalize("NFKC").replace(/\s+/g, ""));
  const label = lines.map((l) => l.match(SESSION_LABEL_IN_LINE)?.[0]).find((v) => v !== undefined);
  if (!label) throw new Error("session label (令和N年M月定例会) not found in page 1 header");
  const dated = lines.map((l) => l.match(DATE_HEADING_IN_LINE)?.[1]).find((v) => v !== undefined);
  if (!dated) throw new Error("議決結果（…議決分） not found in page 1 header");
  const date = toIsoDate(dated);
  if (!date) throw new Error(`cannot read 議決日 from ${dated}`);
  return { sessionLabel: label, date };
}

/** 表の下の番号付きの注記（「※１　…」）。同じ行の左に番号の無い「※議案等の詳細については…」が並ぶ。 */
function readFootnotes(page: PageGeometry, bottom: number): Record<string, string> {
  const notes = textLines(page.items.filter((i) => i.cy < bottom)).flatMap((l) => l.match(/※[0-9０-９]+\s*[^※]+/g) ?? []);
  return Object.fromEntries(notes.map((n) => {
    const [, mark, text] = n.match(/^(※[0-9０-９]+)\s*(.+)$/)!;
    return [mark.normalize("NFKC"), text.trim()];
  }));
}

const isLegendHeading = (i: Item): boolean => i.str.replace(/\s+/g, "") === "【凡例】";

/**
 * 表の下の「【凡例】」ブロックから「「○」賛成」の形の項目を集める。このページに無ければ undefined。
 * 同じ凡例を同じページに何度も刷った本がある（令和6年9月・6月定例会。123 本で値が食い違うページは 0）。
 * 同じ値の重なりは通し、値が違えばどちらが正か決められないので例外（#901）。
 */
function parseLegend(page: PageGeometry, bottom: number): VotePdfLegend | undefined {
  const below = page.items.filter((i) => i.cy < bottom);
  if (!below.some(isLegendHeading)) return undefined;
  const votes: Record<string, string> = {};
  for (const it of below) {
    const m = it.str.trim().match(/^「(.)」(.+)$/);
    if (!m) continue;
    const [, key, raw] = m;
    const value = raw.trim();
    if (key in votes && votes[key] !== value) throw new Error(`legend key ${key} has two different meanings: "${votes[key]}" / "${value}"`);
    votes[key] = value;
  }
  if (Object.keys(votes).length === 0) throw new Error("legend block has no 「X」… entries");
  return { votes };
}

/* ---------- grid ---------- */

interface Grid {
  top: number;
  groupBottom: number;
  bodyTop: number;
  bottom: number;
  /** 左端から賛否欄の左端までの列境界（[議案等番号 | 件名 |]） */
  leftCols: number[];
  /** 議員の列境界（議員数＋1 本） */
  voteCols: number[];
  /** 会派の結合セル */
  groups: { x0: number; x1: number; name: string }[];
  /** 賛否欄の右端からの列境界（賛成者数・反対者数・表決者数・議決結果・表決方法） */
  rightCols: number[];
  /** 本文の行境界（降順。[0] は bodyTop、最後は bottom。ページの下端で切れる行があれば最後は縦線の下端） */
  rowLines: number[];
  /** 本文の縦線（件名と議員の間の「委員長報告」列の検出に使う） */
  bodyVlines: VLine[];
}

function buildGrid(page: PageGeometry, pageNo: number): Grid {
  const label = `page ${pageNo}`;
  if (page.vlines.length === 0 || page.hlines.length === 0) throw new Error(`${label}: no table rules found`);
  const left = Math.min(...page.vlines.map((l) => l.x));
  const right = Math.max(...page.vlines.map((l) => l.x));
  // 表の全幅を覆う y だけを横罫線とする（凡例の枠線は全幅でないので入らない）
  const ys = cluster(page.hlines.map((l) => l.y));
  const wide = ys
    .filter((y) => {
      const segs = page.hlines.filter((l) => Math.abs(l.y - y) <= EPS);
      return Math.min(...segs.map((s) => s.x0)) <= left + 2 && Math.max(...segs.map((s) => s.x1)) >= right - 2;
    })
    .sort((a, b) => b - a);
  // 最終ページが見出しの段と凡例だけの本がある（令和5年6月定例会）。凡例の無いページで行が無ければ罫線の読み落とし
  const headingOnly = wide.length === 2 && page.items.some((i) => i.cy < wide[1] && isLegendHeading(i));
  if (wide.length < 3 && !headingOnly) throw new Error(`${label}: too few full-width rules (${wide.length})`);
  const top = wide[0];
  const bodyTop = wide[1];
  const bottom = wide[wide.length - 1];
  const between = ys.filter((y) => y < top - 2 && y > bodyTop + 2).sort((a, b) => b - a);
  if (between.length === 0) throw new Error(`${label}: group heading rule (between table top ${top} and body top ${bodyTop}) not found`);
  const groupBottom = between[0];
  const groups = readGroups(page, top, groupBottom, label);
  const voteStart = groups[0].x0;
  const voteEnd = groups[groups.length - 1].x1;
  // 氏名の段（bodyTop〜groupBottom）を区切る縦線 = 列境界
  const colXs = cluster(page.vlines.filter((l) => l.y0 <= bodyTop + 2 && l.y1 >= groupBottom - 2).map((l) => l.x));
  const leftCols = colXs.filter((x) => x <= voteStart + EPS);
  const voteCols = colXs.filter((x) => x >= voteStart - EPS && x <= voteEnd + EPS);
  const rightCols = colXs.filter((x) => x >= voteEnd - EPS);
  if (leftCols.length !== LEFT_HEADERS.length + 1) throw new Error(`${label}: expected ${LEFT_HEADERS.length} columns left of the vote area, got ${leftCols.length - 1}`);
  if (rightCols.length !== RIGHT_HEADERS.length + 1) throw new Error(`${label}: expected ${RIGHT_HEADERS.length} columns right of the vote area, got ${rightCols.length - 1}`);
  if (voteCols.length < 3) throw new Error(`${label}: too few member columns (${voteCols.length - 1})`);
  // 行境界は本文の全幅の横罫線（節見出しの行も含む）
  const rowLines = wide.filter((y) => y <= bodyTop + EPS);
  if (rowLines.length < 2 && !headingOnly) throw new Error(`${label}: row rules not found`);
  const bodyVlines = page.vlines.filter((l) => l.y1 <= bodyTop + 2);
  // ページの下端で切れる行（次のページに続く長い陳情）: 列の縦線が最後の横罫線より下に伸びていれば、その下端までを 1 行とする
  const columnVlines = bodyVlines.filter((l) => l.y1 >= bottom - 2 && colXs.some((x) => Math.abs(x - l.x) <= EPS));
  const vBottom = Math.min(...columnVlines.map((l) => l.y0));
  const cutOff = Number.isFinite(vBottom) && vBottom < bottom - 5;
  if (cutOff) rowLines.push(vBottom);
  return { top, groupBottom, bodyTop, bottom: cutOff ? vBottom : bottom, leftCols, voteCols, groups, rightCols, rowLines, bodyVlines };
}

/** 会派の結合セル: 表の上端から会派行の下まで届く縦線で区切られ、会派行に文字がある帯。隙間なく並んでいなければ例外。 */
function readGroups(page: PageGeometry, top: number, groupBottom: number, label: string): Grid["groups"] {
  const xs = cluster(page.vlines.filter((l) => l.y1 >= top - 2 && l.y0 <= groupBottom + 2).map((l) => l.x));
  const groups: Grid["groups"] = [];
  for (let g = 0; g + 1 < xs.length; g++) {
    const chars = page.items.filter((i) => within(i.cx, xs[g], xs[g + 1]) && within(i.cy, groupBottom, top));
    if (chars.length > 0) groups.push({ x0: xs[g], x1: xs[g + 1], name: joinText(chars) });
  }
  if (groups.length === 0) throw new Error(`${label}: no group headings found`);
  for (let g = 1; g < groups.length; g++) {
    if (Math.abs(groups[g].x0 - groups[g - 1].x1) > EPS) throw new Error(`${label}: group headings are not contiguous (${groups[g - 1].name} → ${groups[g].name})`);
  }
  return groups;
}

/* ---------- members ---------- */

function readMembers(page: PageGeometry, grid: Grid, pageNo: number): VotePdfMember[] {
  const label = `page ${pageNo}`;
  const members: VotePdfMember[] = [];
  for (let c = 0; c + 1 < grid.voteCols.length; c++) {
    const x0 = grid.voteCols[c];
    const x1 = grid.voteCols[c + 1];
    const chars = page.items.filter((i) => within(i.cx, x0, x1) && within(i.cy, grid.bodyTop, grid.groupBottom));
    if (chars.length === 0) throw new Error(`${label}: member column ${c} has no name`);
    const nameText = joinText(chars);
    if (!/議員$/.test(nameText)) throw new Error(`${label}: member column "${nameText}" does not end with 議員`);
    const mid = (x0 + x1) / 2;
    const group = grid.groups.find((g) => within(mid, g.x0, g.x1));
    if (!group) throw new Error(`${label}: member column "${nameText}" is not under any group heading`);
    members.push({ nameText, group: group.name });
  }
  return members;
}

/** 左右の列見出しが期待どおりか（レイアウト変化の検出）。 */
function checkColumnHeaders(page: PageGeometry, grid: Grid, pageNo: number): void {
  const check = (cols: number[], expected: RegExp[], side: string) => {
    for (let c = 0; c + 1 < cols.length; c++) {
      const text = joinText(page.items.filter((i) => within(i.cx, cols[c], cols[c + 1]) && within(i.cy, grid.bodyTop, grid.top)));
      if (!expected[c].test(text)) throw new Error(`page ${pageNo}: ${side} column ${c} header "${text}" does not match ${expected[c]}`);
    }
  };
  check(grid.leftCols, LEFT_HEADERS, "left");
  check(grid.rightCols, RIGHT_HEADERS, "right");
}

/* ---------- rows ---------- */

function readRows(page: PageGeometry, grid: Grid, pageNo: number, memberCount: number, subjectIn: string | undefined): { rows: VotePdfRow[]; subject: string | undefined } {
  const label = `page ${pageNo}`;
  const body = page.items.filter((i) => within(i.cy, grid.bottom, grid.bodyTop)).flatMap((i) => splitAtRule(i, [...grid.leftCols, ...grid.rightCols]));
  const [kindLeft, titleLeft] = grid.leftCols;
  const voteStart = grid.voteCols[0];
  const voteEnd = grid.voteCols[grid.voteCols.length - 1];
  let subject = subjectIn;
  const rows: VotePdfRow[] = [];
  for (let r = 0; r + 1 < grid.rowLines.length; r++) {
    const y1 = grid.rowLines[r];
    const y0 = grid.rowLines[r + 1];
    const inRow = body.filter((i) => within(i.cy, y0, y1));
    if (inRow.length === 0) continue; // 空の行（余白）
    // 件名の列にしか文字が無い行は前ページから続く陳情の本文だけ。行として数えない
    if (inRow.every((i) => within(i.cx, titleLeft, voteStart) && i.x >= titleLeft + CONTINUATION_INDENT)) continue;
    const firstCol = inRow.filter((i) => within(i.cx, kindLeft, titleLeft));
    // 節見出しの行（「【議案】」）: 賛否の対象を読み、以後の行に付ける
    if (firstCol.some((i) => i.str.trim().startsWith("【"))) {
      const subjectText = joinText(inRow.filter((i) => within(i.cx, voteStart, voteEnd)));
      if (subjectText === "") throw new Error(`${label}: section heading ${joinText(firstCol)} has no 賛否の対象 text over the vote area`);
      subject = subjectText;
      continue;
    }
    const kind = joinText(firstCol.filter((i) => i.x < kindLeft + KIND_INDENT));
    const number = joinText(firstCol.filter((i) => i.x >= kindLeft + KIND_INDENT)).normalize("NFKC");
    const rowLabel = `${label} row ${r + 1} (${kind} ${number})`;
    // 件名と議員の間の縦線（委員長報告の列）
    const splits = cluster(grid.bodyVlines.filter((l) => l.x > titleLeft + 5 && l.x < voteStart - 5 && l.y0 <= y0 + 2 && l.y1 >= y1 - 2).map((l) => l.x));
    if (splits.length > 1) throw new Error(`${rowLabel}: unexpected columns between 件名 and the vote area (${splits.map((x) => x.toFixed(1)).join(" ")})`);
    const titleRight = splits[0] ?? voteStart;
    const title = readTitle(inRow.filter((i) => within(i.cx, titleLeft, titleRight)), titleLeft);
    const committeeReport = splits.length === 1 ? joinText(inRow.filter((i) => within(i.cx, titleRight, voteStart))) : undefined;
    const [yes, no, voting, result, methodText] = grid.rightCols.slice(0, -1).map((x0, c) => joinText(inRow.filter((i) => within(i.cx, x0, grid.rightCols[c + 1]))));
    const nums = [yes, no, voting];
    // 番号だけは空を許す（#901）: 令和7年12月定例会の「決算認定に係る指摘事項…」は番号のセルが空で、番号は件名に書いてある。
    // 件名から拾って埋めない（推定しない。#569）。種別が空なら表が決まらず、表決方法・議決結果が空なら採決として出せない
    if (kind === "" || methodText === "" || result === "") throw new Error(`${rowLabel}: incomplete row (kind/method/result)`);
    const worded = /^\d+$/.test(voting) && [yes, no].every((n) => WORD_COUNT.test(n));
    if (!worded && nums.some((n) => !/^\d+$/.test(n))) throw new Error(`${rowLabel}: counts "${nums.join(",")}" are not numbers`);
    if (splits.length === 1 && committeeReport === "") throw new Error(`${rowLabel}: 委員長報告 column is empty`);
    // 表決のセル: 各議員の列に、この行の文字がちょうど 1 つ（1 文字）入るときだけ採用
    const hits: Item[][] = Array.from({ length: memberCount }, () => []);
    const unplaced: Item[] = [];
    for (const it of inRow) {
      if (it.cx <= voteStart - EDGE || it.cx >= voteEnd + EDGE) continue;
      if (!within(it.cy, y0 + EDGE, y1 - EDGE)) { unplaced.push(it); continue; }
      const c = bandIndex(grid.voteCols, it.cx);
      if (c === undefined) unplaced.push(it);
      else hits[c].push(it);
    }
    const cells = hits.map((h) => {
      const text = joinText(h);
      const readable = (h.length === 1 && text.length === 1) || (worded && WORD_CELL.test(text.normalize("NFKC")));
      return readable ? text : UNKNOWN_CELL;
    });
    // 境界上の文字: 隣り合う列のどちらか分からないので両方を不明にする
    for (const it of unplaced) {
      for (let c = 0; c < memberCount; c++) {
        if (it.cx >= grid.voteCols[c] - EDGE && it.cx <= grid.voteCols[c + 1] + EDGE) cells[c] = UNKNOWN_CELL;
      }
    }
    // 1 人も読めない行は、行の境の罫線を拾えず 2 件の採決を 1 行に潰した形（令和5年8月臨時会で実測）
    if (cells.every((c) => c === UNKNOWN_CELL)) throw new Error(`${rowLabel}: no member cell is readable`);
    rows.push({
      page: pageNo,
      kind,
      number,
      title,
      ...(subject !== undefined && !worded ? { voteSubject: subject } : {}),
      ...(committeeReport !== undefined ? { committeeReport } : {}),
      ...(worded
        ? { countsRaw: `賛成者数「${yes}」、反対者数「${no}」、表決者数「${voting}」` }
        : { counts: { yes: Number(yes), no: Number(no), voting: Number(voting) } }),
      methodText,
      result,
      cells,
    });
  }
  return { rows, subject };
}

/**
 * 隣の列の文字と 1 つにまとめられた「32 継続審査」「議案第１０号 損害賠償に…」（令和5年9月定例会）を、間の罫線で 2 つに分ける。
 * 罫線 1 本をまたぎ、空白で 2 つに分かれるときだけ。それ以外は触らず、読めなければ後の検査で止まる。
 */
function splitAtRule(item: Item, rules: readonly number[]): Item[] {
  const end = item.x + item.w;
  const crossed = rules.filter((x) => x > item.x + EPS && x < end - EPS);
  const words = item.str.trim().split(/\s+/);
  if (crossed.length !== 1 || words.length !== 2) return [item];
  const [rule] = crossed;
  const part = (str: string, x: number, right: number): Item => ({ ...item, str, x, w: right - x, cx: (x + right) / 2 });
  return [part(words[0], item.x, rule), part(words[1], rule, end)];
}

/** 上から読み、引用の本文（QUOTE_INDENT 以上の字下げか、件名の 1 行目より QUOTE_STEP 以上の字下げ）に当たったらそこで打ち切る。引用の折り返しは件名と同じくらいまで戻るので x だけでは切れない。 */
function readTitle(items: readonly Item[], titleLeft: number): string {
  const lines = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const quoteX = Math.min(titleLeft + QUOTE_INDENT, (lines[0]?.x ?? titleLeft) + QUOTE_STEP);
  const quoteAt = lines.findIndex((i) => i.x >= quoteX);
  return (quoteAt < 0 ? lines : lines.slice(0, quoteAt)).map((i) => i.str.trim()).join("");
}

