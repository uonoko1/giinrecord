import { bandIndex, cluster, EDGE, EPS, joinVertical, readPages, within, type Item, type PageGeometry } from "../pdf-table.ts";
import { legendKey } from "../glyph-variants.ts";

/**
 * 滋賀県議会「議案等賛否一覧」PDF の表復元（Issue #741）。1 本会議日に 1 本、1 会期に複数本。
 *
 * レイアウト（A4 横）:
 *   見出し: 「８月10日議決分」／「議案等賛否一覧」／凡例の文
 *   表の左: 議案等番号（件名を兼ねる。折り返しあり）｜議決日｜出席者数｜表決者数｜賛成数｜反対数｜議決結果
 *   表の右: 議員 1 人 1 列。上から 会派帯（結合セル）→ 議席番号帯 → 氏名帯（縦書き 1 文字 1 アイテム）
 *
 * 記号帯は会期で 2 つの形がある（1 行が 1 アイテム／1 記号が 1 アイテム。#718）。どちらも
 * 「行の中の、末尾が記号の連なりで終わるアイテム」を全部足し、その総数が議員の列の数と一致するときだけ置く。
 * 帯は 2 アイテムに割れて割れ目に `議` が 1 文字立つことがある（#705）ので、記号の個数でアイテムを選ばない。
 *
 * 凡例は PDF ごとに読む。同じ `-` が「表決に参加していない」と「欠席」の両方の意味で使われる（#694）。
 * 凡例の無い本では `legend` が空になり、全セルの意味は UNKNOWN_LEGEND になる（推定しない。#569）。
 *
 * 読めない本: `Kg337` は文字層が無い。`Kg265` / `Kg274` は文字層があるが `rotate=90` の縦置きで、
 * 回転したページの表の組み立ては未対応（#922）。
 *
 * 方針（既存の県と同じ）: 文字の位置を推定で並べ替えない。罫線から列と行の境界を取り、
 * 文字の中心が入るセルにだけ置く。凡例に無い記号は例外ではなく抽出不能として残す（#569）。
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

/**
 * 表決の記号とみなす文字（147 本の実測で拾った字。#694 / #718）。ここに無い字が記号の位置に出ると
 * 帯の記号数が議員数と合わなくなり、その行は丸ごと UNKNOWN_CELL に落ちる（別人の票にしない）。
 */
const VOTE_SYMBOLS = new Set([..."○×議〇✕－―ー欠退-"]);
const isVoteSymbol = (c: string): boolean => VOTE_SYMBOLS.has(c);

/** アイテムの末尾に連なる記号（空白は読み飛ばす）。凡例・本文・会派名は末尾が記号でないので空配列。 */
export function trailingVoteSymbols(str: string): string[] {
  const out: string[] = [];
  for (const c of [...str].reverse()) {
    if (isVoteSymbol(c)) out.unshift(c);
    else if (/\s/.test(c)) continue;
    else break;
  }
  return out;
}

export interface VotePdfLegend {
  /** セルの記号 → 凡例の意味（「○」→「賛成」）。凡例の無い PDF では空 */
  votes: Record<string, string>;
  /** 凡例の原文 */
  notes: string[];
}

export interface VotePdfMember {
  /** 縦書きの氏名を上から並べたもの（「辻 正隆」。空きは半角空白 1 つ） */
  nameText: string;
  /** 会派帯の原文（読めなければ空） */
  group: string;
  /** 議席番号帯の原文（読めなければ空） */
  seat: string;
}

export interface VotePdfRow {
  page: number;
  /** 議案等番号・件名の欄の原文（折り返しを繋いだもの） */
  title: string;
  /** 議決日の原文（「8/10」）。年は見出しから補う */
  dateText: string;
  /** 出席者数・表決者数・賛成数・反対数（数として読めたときだけ） */
  counts?: { present: number; voting: number; yes: number; no: number };
  /** 議決結果の原文（「可決」「否決」「不採択」「同意」）。2 段に書かれた 2 つの結果は空白で区切る（「可決 不採択」） */
  result: string;
  /** members と同じ順。置けなかったセルは UNKNOWN_CELL */
  cells: string[];
}

export interface VotePdf {
  /** 見出しの「８月10日議決分」の原文 */
  headingText: string;
  /** 見出しの議決日（月・日。年は PDF に無いので会期から補う） */
  month: number;
  day: number;
  legend: VotePdfLegend;
  members: VotePdfMember[];
  rows: VotePdfRow[];
  unknownCells: number;
  pages: number;
}

/** 見出し「８月10日議決分」（全角・半角どちらの数字も来る） */
const HEADING = /([０-９0-9]+)月([０-９0-9]+)日議決分/;
/** 凡例の行（「…を表す。」で終わる。句点が無い本もある） */
const LEGEND_LINE = /^「.+」.*表す。?$/;
/** 凡例の項目「「○」は賛成を、」「「-」欠席を、」（「は」が無い形もある） */
const LEGEND_ITEM = /「(.)」(?:は)?([^、。]+?)(?:を)?(?=[、。]|$)/g;
/** 凡例の最後の項目に付く述語（「…を表す。」）。意味には含めない */
const LEGEND_TAIL = /(こと)?を表す$/;
/** 1 アイテムで出る列見出し。氏名帯の下に罫線が無い会期では最初の行に混じる（実測 15 本） */
const COLUMN_HEADERS = new Set(["議案等番号", "件名", "議席番号", "会派名"]);
/** `trailingVoteSymbols` と同じ範囲（末尾の記号と空白）を文字列として切る */
const TRAILING_SYMBOL_RUN = /[○×議〇✕－―ー欠退\-\s]+$/u;

const squash = (s: string): string => s.replace(/\s+/g, "");
const isSingleChar = (i: Item): boolean => [...i.str].length === 1;

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  const pages = await readPages(bytes);
  if (pages.length === 0) throw new Error("PDF has no pages");
  if (pages.every((p) => p.items.length === 0)) throw new Error("PDF has no text layer (image PDF)");
  const head = parseHeading(pages);
  const legend = parseLegend(pages);
  // 議員の並びは表のある最初のページから取る。継続ページは列の数を引き継ぎ（縦罫線の本数・位置は
  // 147 本の全ページで 1 ページ目と一致。#705 / #718）、空の氏名列はここから補う。
  let members: VotePdfMember[] | undefined;
  const rows: VotePdfRow[] = [];
  for (let p = 0; p < pages.length; p++) {
    const grid = buildGrid(pages[p], p + 1, members?.length);
    if (!grid) continue; // 表の無いページ（討論の一覧だけのページ）
    const pageMembers = readMembers(pages[p], grid, members);
    if (pageMembers.length === 0) continue;
    if (!members) members = pageMembers;
    else if (members.length !== pageMembers.length) throw new Error(`page ${p + 1}: member columns ${pageMembers.length} !== page 1 ${members.length}`);
    rows.push(...readRows(pages[p], grid, p + 1, pageMembers.length));
  }
  if (!members || members.length === 0) throw new Error("no member columns found");
  if (rows.length === 0) throw new Error("no rows found");
  const unknownCells = rows.reduce((n, row) => n + row.cells.filter((c) => c === UNKNOWN_CELL).length, 0);
  return { ...head, legend, members, rows, unknownCells, pages: pages.length };
}

/* ---------- heading & legend ---------- */

function parseHeading(pages: readonly PageGeometry[]): { headingText: string; month: number; day: number } {
  for (const page of pages) {
    for (const it of page.items) {
      const m = it.str.match(HEADING);
      if (!m) continue;
      const month = Number(m[1].normalize("NFKC"));
      const day = Number(m[2].normalize("NFKC"));
      if (month < 1 || month > 12 || day < 1 || day > 31) throw new Error(`heading "${it.str}" has a date out of range`);
      return { headingText: it.str.trim(), month, day };
    }
  }
  throw new Error("heading (N月M日議決分) not found");
}

/** 凡例。PDF に凡例の文が無ければ `votes` は空（推定で埋めない。#569）。 */
export function parseLegend(pages: readonly PageGeometry[]): VotePdfLegend {
  const votes: Record<string, string> = {};
  const notes: string[] = [];
  for (const page of pages) {
    for (const it of page.items) {
      const text = it.str.trim();
      if (!LEGEND_LINE.test(text)) continue;
      notes.push(text);
      for (const m of text.matchAll(LEGEND_ITEM)) {
        const key = m[1];
        const meaning = m[2].replace(LEGEND_TAIL, "").trim();
        if (meaning === "") continue;
        if (key in votes && votes[key] !== meaning) throw new Error(`legend key ${key} appears twice with different meanings (${votes[key]} / ${meaning})`);
        votes[key] = meaning;
      }
    }
  }
  return { votes, notes };
}

/* ---------- grid ---------- */

export interface Grid {
  /** 表の上端（いちばん高い全幅の横罫線） */
  top: number;
  /** 本文の上端（＝氏名帯の下端） */
  bodyTop: number;
  /** 表の下端 */
  bottom: number;
  /** 本文の行境界（降順。[0] が bodyTop、最後が bottom） */
  rowLines: number[];
  /** 表の左端 */
  left: number;
  /** 議員の列の境界（議員数＋1 本）。[0] が議決結果の右＝賛否欄の左端 */
  voteCols: number[];
  /** 左の列の境界（表の左端から賛否欄の左端まで）。数は会期で違う */
  leftCols: number[];
  /** 会派帯・議席番号帯・氏名帯を区切る横罫線（降順。無いページもある） */
  headerLines: number[];
  /** 氏名帯の下端（氏名の文字の中心のいちばん低い y）。氏名帯が無いページは bodyTop */
  nameBottom: number;
}

/**
 * 表の骨格。行の境界は「議員の列の左端から右端まで届く横罫線」。表が無いページは undefined。
 * `inherit` は継続ページ（見出しの無いページ）が引き継ぐ 1 ページ目の議員の数。
 */
function buildGrid(page: PageGeometry, _pageNo: number, inherit?: number): Grid | undefined {
  if (page.vlines.length === 0 || page.hlines.length === 0) return undefined;
  const left = Math.min(...page.vlines.map((l) => l.x));
  const vxs = cluster(page.vlines.map((l) => l.x));
  if (vxs.length < 4) return undefined;
  const voteCols = voteColumns(page, vxs, inherit);
  if (!voteCols || voteCols.length < 3) return undefined;
  const right = voteCols[voteCols.length - 1];
  const leftCols = vxs.slice(0, vxs.indexOf(voteCols[0]) + 1);

  const extent = cluster(page.hlines.map((l) => l.y)).map((y) => {
    const segs = page.hlines.filter((l) => Math.abs(l.y - y) <= EPS);
    return { y, x0: Math.min(...segs.map((s) => s.x0)), x1: Math.max(...segs.map((s) => s.x1)) };
  });
  // 表の左端まで届くことは求めない。議案等番号の欄が結合セルの会期では行の境が左端に届かない
  // （`Kg243_241129-sanpi-new`）。右端は縦線の最大値ではない（表の外側にもう 1 本ある本がある）。
  const wide = extent.filter((e) => e.x1 >= right - 2 && e.x0 <= voteCols[0] + 2).map((e) => e.y).sort((a, b) => b - a);
  if (wide.length < 2) return undefined;
  const top = wide[0];
  const bottom = wide[wide.length - 1];
  // 会派帯・議席番号帯・氏名帯の境は議員の列のぶんしか無い（表の左端まで届かない）
  const headerLines = extent.filter((e) => e.y < top - EPS && e.y > bottom + EPS && e.x0 > left + 2 && e.x1 >= right - 2).map((e) => e.y).sort((a, b) => b - a);
  // 本文の上端は罫線の引き方が会期で違うので罫線だけでは決まらない。
  // 「いちばん上の票の行より上にある、最も低い横罫線」を採る。
  const firstVoteRow = topVoteRowY(page, voteCols[0], right);
  const bodyTop = wide.filter((y) => y > firstVoteRow + EPS).sort((a, b) => a - b)[0] ?? top;
  const rowLines = wide.filter((y) => y <= bodyTop + EPS);
  if (rowLines.length < 2) return undefined;
  const nameLow = Math.min(...page.items.filter((i) => isSingleChar(i) && within(i.cx, voteCols[0], right) && i.cy > firstVoteRow + EDGE && i.cy < top).map((i) => i.cy), Infinity);
  return { top, bodyTop, bottom, rowLines, left, voteCols, leftCols, headerLines, nameBottom: Number.isFinite(nameLow) ? nameLow : bodyTop };
}

/**
 * 議員の列の境界。左端は「議決結果」の縦書き見出しの列の右で決める。列の幅で切ると、
 * 議決結果の欄（19〜20pt）が議員の列（10〜13pt）の 1.5 倍に届かず、議員の列に数えてしまう（実測 28 本）。
 * 見出しの無い継続ページは、1 ページ目と同じ本数の列を右から取る。
 */
function voteColumns(page: PageGeometry, vxs: readonly number[], inherit: number | undefined): number[] | undefined {
  const headerIdx = findHeaderColumn(page, vxs, "議決結果");
  if (headerIdx !== undefined) {
    if (vxs.length - (headerIdx + 1) < 3) return undefined;
    return trimOuterColumns(vxs.slice(headerIdx + 1));
  }
  if (inherit === undefined || vxs.length < inherit + 2) return undefined;
  const trimmed = trimOuterColumns(vxs);
  if (trimmed.length < inherit + 1) return undefined;
  return trimmed.slice(trimmed.length - inherit - 1);
}

/**
 * **検査のためだけの別名**（Issue #1002）。`readVoteCells` に渡る `Grid` をフィクスチャの実ページから作るために要る
 * （合成した `Grid` では実データでどうかが分からない）。
 */
export const buildGridForTest = buildGrid;

/**
 * 表の外側の枠線を末尾から落とす。議員の列の幅は 1 本の中では一定なので、中央値の 1.5 倍より広い列
 * （`Kg361_sanpi-270716` は 46pt）と 0.5 倍より狭い列（`Kg815_1128sanpi-go` は 4.4pt）は枠線である。
 * 数えると記号の個数が列の数と合わなくなり、その本の全セルが不明に落ちる。
 */
function trimOuterColumns(cols: readonly number[]): number[] {
  let out = [...cols];
  for (let guard = 0; guard < out.length && out.length > 3; guard++) {
    const widths: number[] = [];
    for (let i = 1; i < out.length; i++) widths.push(out[i] - out[i - 1]);
    const medW = [...widths].sort((a, b) => a - b)[Math.floor(widths.length / 2)];
    const last = out[out.length - 1] - out[out.length - 2];
    if (last > medW * 1.5 || last < medW * 0.5) out = out.slice(0, -1);
    else break;
  }
  return out;
}

/**
 * いちばん高い票の行の y。無ければ -Infinity。同じ y の記号を足して 10 個以上になる帯だけを票の行と見る。
 * 1 個ずつ数えると、列見出し `議決日` の `議` や会派帯の `"賀県議"` を票の行と取り違える（実測 28 本）。
 */
function topVoteRowY(page: PageGeometry, voteLeft: number, voteRight: number): number {
  const items = page.items.filter((i) => trailingVoteSymbols(i.str).length > 0 && i.cx > voteLeft && i.cx < voteRight + EDGE);
  const byY: { cy: number; h: number; n: number }[] = [];
  for (const it of [...items].sort((a, b) => b.cy - a.cy)) {
    const last = byY[byY.length - 1];
    const n = trailingVoteSymbols(it.str).length;
    if (last && Math.abs(last.cy - it.cy) <= Math.max(it.h, last.h) * 0.5) last.n += n;
    else byY.push({ cy: it.cy, h: it.h, n });
  }
  const hit = byY.find((b) => b.n >= 10);
  return hit ? hit.cy : -Infinity;
}

/**
 * 縦書きの見出しが `name` を含む列の番号。無ければ undefined。見出しは 1 文字 1 アイテムなので列ごとに上から繋ぐ。
 * 前後に会派帯の文字が混じる本がある（`名議決結果`）ので「含む」で見る。
 */
function findHeaderColumn(page: PageGeometry, vxs: readonly number[], name: string): number | undefined {
  for (let c = 0; c + 1 < vxs.length; c++) {
    const chars = page.items.filter((i) => isSingleChar(i) && within(i.cx, vxs[c], vxs[c + 1]));
    const text = chars.sort((a, b) => b.y - a.y).map((i) => i.str).join("");
    if (text.includes(name)) return c;
  }
  return undefined;
}

/* ---------- members ---------- */

/**
 * 氏名帯と、そのすぐ上の議席番号帯の上端。罫線は会期で引き方が違うので文字の密度で決める。
 * いちばん上の票の行より上にある 1 文字アイテムを y で帯にまとめ、
 * 氏名の 1 文字目の帯から最後の帯までを氏名帯とする。見つからなければ undefined（継続ページ）。
 */
function nameBand(page: PageGeometry, grid: Grid): { top: number; bottom: number; seatTop: number } | undefined {
  const left = grid.voteCols[0];
  const right = grid.voteCols[grid.voteCols.length - 1];
  const firstRow = topVoteRowY(page, left, right);
  const chars = page.items.filter((i) => isSingleChar(i) && within(i.cx, left, right) && i.cy > firstRow + EDGE && i.cy < grid.top);
  if (chars.length === 0) return undefined;
  const bands: { cy: number; h: number; items: Item[] }[] = [];
  for (const it of [...chars].sort((a, b) => b.cy - a.cy)) {
    const last = bands[bands.length - 1];
    if (last && Math.abs(last.cy - it.cy) <= Math.max(it.h, last.h) * 0.6) last.items.push(it);
    else bands.push({ cy: it.cy, h: it.h, items: [it] });
  }
  const width = (b: { items: Item[] }) => new Set(b.items.map((i) => bandIndex(grid.voteCols, i.cx))).size;
  // 議席番号の帯は全列が埋まり密度では氏名と区別できない（`Kg898_sanpi2-080630`）。全部が数字の帯を外す。
  const nameBands = bands.filter((b) => b.items.some((i) => !/^[0-9０-９]$/.test(i.str)));
  if (nameBands.length === 0) return undefined;
  const widest = Math.max(...nameBands.map(width));
  if (widest < 2) return undefined;
  // 1 文字目は「いちばん広い帯とほぼ同じだけ埋まっている帯のうち、いちばん上」。
  // いちばん広い帯そのものは最後の文字の帯のことがある（幅 0 の `辻󠄀` が列に入らない。`Kg898`）。
  // 下は文字が 1 つでもある帯を全部繋ぐ（氏名の長さは列ごとに違う）。
  const first = nameBands.find((b) => width(b) >= widest * 0.9)!;
  const top = Math.max(...first.items.map((i) => i.cy));
  const bottom = Math.min(...nameBands[nameBands.length - 1].items.map((i) => i.cy));
  const firstIdx = bands.indexOf(first);
  const seatTop = firstIdx > 0 ? Math.max(...bands[firstIdx - 1].items.map((i) => i.cy)) : top;
  return { top, bottom, seatTop };
}

/**
 * 会派帯（結合セル）。会派帯まで届く縦線で区切り、セルの中の文字を上の行から繋ぐ
 * （会派名は `日本共` / `産党滋` / … と複数アイテムに割れる。#670）。
 *
 * 帯の上端は「会派帯の下の罫線より上にある罫線のうち、いちばん低いもの」（#901）。表の外枠（`grid.top`）を
 * 使うと、外枠との間にある注記や凡例が会派名の頭に流れ込む（25 本・825 列）。`group` は `unmatched.json` の
 * 鍵になるので、同じ議員が会派違いで 2 行に割れる。罫線が無ければ `grid.top` に戻す。
 */
function readGroups(page: PageGeometry, grid: Grid, seatTop: number): { x0: number; x1: number; name: string }[] {
  const left = grid.voteCols[0];
  const right = grid.voteCols[grid.voteCols.length - 1];
  const hys = cluster(page.hlines.map((l) => l.y));
  // 下端は罫線で取る。`seatTop`（議席番号の文字の中心）を境にすると、議席番号帯の上まで届く議員の列の境まで
  // 会派の境に数えてしまう。
  const ruleAbove = hys.filter((y) => y > seatTop + EDGE && y < grid.top - EPS).sort((a, b) => a - b)[0] ?? seatTop;
  const bandTop = hys.filter((y) => y > ruleAbove + EPS).sort((a, b) => a - b)[0] ?? grid.top;
  const xs = cluster(page.vlines.filter((l) => l.y1 > ruleAbove + EDGE && l.y0 < bandTop - EDGE).map((l) => l.x))
    .filter((x) => x >= left - EPS && x <= right + EPS);
  const bounds = xs.length >= 2 ? xs : [left, right];
  const out: { x0: number; x1: number; name: string }[] = [];
  for (let g = 0; g + 1 < bounds.length; g++) {
    const name = joinText(page.items.filter((i) => within(i.cx, bounds[g], bounds[g + 1]) && i.cy > ruleAbove + EDGE && i.cy < bandTop));
    out.push({ x0: bounds[g], x1: bounds[g + 1], name });
  }
  return out;
}

/** 縦書きの列を上から結合（空白は 1 つに寄せる）。 */
const columnText = (chars: readonly Item[]): string => joinVertical([...chars]).replace(/\s+/g, " ").trim();

/**
 * 議員の列。氏名が空の列だけ `page1`（1 ページ目の議員）から補う（#718。`Kg693_sanpi-040318` の 2 ページ目は
 * 1 列だけ氏名が欠ける）。いまは 2 ページ目以降の氏名は出力に届かないのでこの補いは効いていないが、
 * ページごとに氏名を取り直す形に変わったとき、議員 1 人の記録が合計の辻褄を保ったまま消えるのを防ぐ。
 */
function readMembers(page: PageGeometry, grid: Grid, page1: readonly VotePdfMember[] | undefined): VotePdfMember[] {
  const band = nameBand(page, grid);
  const groups = band ? readGroups(page, grid, band.seatTop) : [];
  const out: VotePdfMember[] = [];
  for (let c = 0; c + 1 < grid.voteCols.length; c++) {
    const x0 = grid.voteCols[c];
    const x1 = grid.voteCols[c + 1];
    const inCol = (keep: (cy: number) => boolean) => page.items.filter((i) => within(i.cx, x0, x1) && keep(i.cy));
    const nameText = band ? columnText(inCol((cy) => cy >= band.bottom - EDGE && cy <= band.top + EDGE)) : "";
    const seat = band ? squash(columnText(inCol((cy) => cy > band.top + EDGE && cy <= band.seatTop + EDGE))) : "";
    const group = groups.find((g) => within((x0 + x1) / 2, g.x0, g.x1))?.name ?? "";
    const borrowed = page1?.[c];
    out.push(nameText === "" && borrowed ? { ...borrowed } : { nameText, group, seat });
  }
  return out;
}

/* ---------- rows ---------- */

/** 文字を上の行から順に、行の中は左から結合（空白は除く）。 */
const joinText = (chars: readonly Item[]): string =>
  squash([...chars].sort((a, b) => b.y - a.y || a.x - b.x).map((c) => c.str).join(""));

/**
 * 議決結果の欄。1 つの採決に 2 つの結果が 2 段で書かれた行（議案は `可決`、請願は `不採択`）は空白で区切る。
 * 空白を潰すと、原文に無い `可決不採択` という 1 語になる。
 *
 * 欄の幅で折り返しただけの行（`知事の裁決` / `案は適当と` / `認める`）は繋ぐ。上の行の残りに次の 1 文字が
 * 入る余地があれば改行、無ければ折り返しと見る。
 */
export function readResultCell(chars: readonly Item[], x0: number, x1: number): string {
  const lines: Item[][] = [];
  for (const it of [...chars].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line[0].y - it.y) < Math.max(line[0].h, 1) / 2) line.push(it);
    else lines.push([it]);
  }
  let out = "";
  lines.forEach((line, k) => {
    if (k > 0) {
      const above = lines[k - 1];
      const used = Math.max(...above.map((i) => i.x + i.w)) - Math.min(...above.map((i) => i.x));
      if (x1 - x0 - used >= Math.max(...line.map((i) => i.h))) out += " ";
    }
    out += joinText(line);
  });
  return out;
}

function readRows(page: PageGeometry, grid: Grid, pageNo: number, memberCount: number): VotePdfRow[] {
  const rows: VotePdfRow[] = [];
  const voteLeft = grid.voteCols[0];
  const lc = grid.leftCols;
  // 左の欄は会期で数が違うので右から数える: [..., 議決日, 出席者数, 表決者数, 賛成数, 反対数, 議決結果]
  const nLeft = lc.length - 1;
  const dateIdx = nLeft - 6;
  for (let r = 0; r + 1 < grid.rowLines.length; r++) {
    const y1 = grid.rowLines[r];
    const y0 = grid.rowLines[r + 1];
    // 最初の行に混じる列見出しを落とす。横書き 1 アイテム（`議案等番号`）は文言で、縦書き 1 文字ずつ
    // （`議決結果`）は氏名帯と同じ高さにあるので位置で落とす。落とさないと件名が `議案等番号議第109号…` になる。
    const inRow = page.items.filter((i) => within(i.cy, y0, y1)
      && !COLUMN_HEADERS.has(squash(i.str))
      && !(isSingleChar(i) && i.cy >= grid.nameBottom - EDGE));
    if (inRow.length === 0) continue;
    const cells = readVoteCells(inRow, grid, [], memberCount);
    if (!cells) continue; // 記号帯の無い行（表題・注記の行）
    // 賛否欄まで伸びている記号のアイテムは位置で左の欄から除く（記号で終わるかで除くと、
    // `…動議` で終わる件名が丸ごと消える。実測 12 行）
    const leftItems = inRow.filter((i) => trailingVoteSymbols(i.str).length === 0 || i.x + i.w <= voteLeft + EDGE);
    const leftText = (a: number, b: number) => joinText(leftItems.filter((i) => within(i.cx, a, b)));
    const title = dateIdx >= 1 ? leftText(lc[0], lc[dateIdx]) : leftText(lc[0], lc[Math.max(0, nLeft - 1)]);
    const dateText = dateIdx >= 0 ? leftText(lc[dateIdx], lc[dateIdx + 1]) : "";
    const resultCell = readResultCell(leftItems.filter((i) => within(i.cx, lc[nLeft - 1], lc[nLeft])), lc[nLeft - 1], lc[nLeft]);
    const result = resultCell !== "" ? resultCell : resultFromSymbolItems(inRow, grid);
    // 集計の 4 欄は 1 アイテムにまとまることがある（`"44 43 43"` ＋ `"0"`）。空白を潰すと数が繋がるので区切りを残す。
    const numsText = dateIdx >= 0
      ? inRow.filter((i) => within(i.cx, lc[dateIdx + 1], lc[nLeft - 1])).sort((a, b) => b.y - a.y || a.x - b.x).map((i) => i.str).join(" ").replace(/[^\d]/g, " ").trim()
      : "";
    const nums = numsText === "" ? [] : numsText.split(/\s+/).map(Number);
    const counts = nums.length === 4 && nums.every((v) => Number.isInteger(v)) ? { present: nums[0], voting: nums[1], yes: nums[2], no: nums[3] } : undefined;
    rows.push({ page: pageNo, title, dateText, ...(counts ? { counts } : {}), result, cells });
  }
  return rows;
}

/**
 * 記号のアイテムに混ざった議決結果の原文（`"可決 ○ ○ … ○"` の `可決`）。無ければ空。
 * 議決結果の欄が空の会期では原文がここにある（#694）。集計数も混ざる形（`"44 43 19 24 不採択 × …"`）が
 * あるので数字は落とす（数字は `counts` として別に読む）。
 */
function resultFromSymbolItems(inRow: readonly Item[], grid: Grid): string {
  const voteLeft = grid.voteCols[0];
  for (const it of [...inRow].sort((a, b) => a.cx - b.cx)) {
    if (trailingVoteSymbols(it.str).length === 0) continue;
    if (it.x > voteLeft + EDGE) continue; // 記号帯が賛否欄から始まる＝結果は混ざっていない
    if (it.x + it.w <= voteLeft + EDGE) continue; // 賛否欄に届かない＝件名の `…動議` などで記号ではない
    const text = squash(it.str.replace(TRAILING_SYMBOL_RUN, "").replace(/[0-9０-９]/g, " "));
    if (text !== "") return text;
  }
  return "";
}

/**
 * この行の記号帯 → 議員ごとのセル。記号帯が無ければ undefined（表の行ではない）。
 * 行の中の「末尾が記号で終わるアイテム」の記号を全部足し、総数が議員の列の数と一致しなければ全セルを
 * UNKNOWN_CELL にする（数が合わない行を押し込むと、ずれた 1 列ぶん全員が別人の票になる。#689）。
 * 記号の x は、記号 1 文字だけのアイテムならその `cx`（推定しない。#718）、複数記号のアイテムなら右端から
 * セル幅ずつ左へ（左端からだと、結果列が混ざる `"可決 ○ ○ …"` の行で置けなくなる。#705）。
 * `_columns` は使わない（呼び手の形を保つために残している）。
 */
export function readVoteCells(inRow: readonly Item[], grid: Grid, _columns: readonly number[], memberCount: number): string[] | undefined {
  const voteLeft = grid.voteCols[0];
  const voteRight = grid.voteCols[grid.voteCols.length - 1];
  const symItems = inRow.filter((i) => trailingVoteSymbols(i.str).length > 0 && i.x + i.w > voteLeft && i.cx < voteRight + EDGE);
  if (symItems.length === 0) return undefined;
  const total = symItems.reduce((s, i) => s + trailingVoteSymbols(i.str).length, 0);
  if (total < 10) return undefined; // 表の行ではない（注記など）
  const cells: string[] = new Array(memberCount).fill(UNKNOWN_CELL);
  if (total !== memberCount) return cells;
  const cellW = (voteRight - voteLeft) / memberCount;
  const marks: { cx: number; ch: string }[] = [];
  for (const it of symItems) {
    const cs = trailingVoteSymbols(it.str);
    if ([...squash(it.str)].length === 1) { marks.push({ cx: it.cx, ch: cs[0] }); continue; }
    const r = it.x + it.w;
    for (let k = 0; k < cs.length; k++) marks.push({ cx: r - cellW * (cs.length - k - 0.5), ch: cs[k] });
  }
  marks.sort((a, b) => a.cx - b.cx);
  for (const m of marks) {
    const c = bandIndex(grid.voteCols, m.cx);
    if (c === undefined) continue; // 境界上＝どちらの列か分からない（UNKNOWN_CELL のまま）
    cells[c] = cells[c] === UNKNOWN_CELL ? m.ch : UNKNOWN_CELL; // 1 つの列に 2 個入ったら決められない
  }
  return cells;
}

/** セルの原文 → 凡例の意味。凡例に無ければ UNKNOWN_LEGEND（例外にしない＝読めた票は残す。#569） */
export function legendOf(raw: string, votes: Record<string, string>): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  return votes[legendKey(raw)] ?? UNKNOWN_LEGEND;
}
