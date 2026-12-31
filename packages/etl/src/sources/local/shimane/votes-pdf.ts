import { cluster, joinVertical, readPages, type Item, type PageGeometry } from "../pdf-table.ts";
import { joinText, textLines } from "../cell-text.ts";
import { readVotePages } from "./outlined-text.ts";
import { ruledCell, ruledRows, rowsInCell } from "./ruled-rows.ts";

/**
 * 島根県議会「議員別採決結果一覧」PDF の表復元（#221、会期ごとの差分は #232）。
 *
 * 罫線を描く本（2025-09 まで）は、罫線のセルで行を決める（ruled-rows.ts）。罫線を取り出せない本は、文字の位置で決める。
 *   - 列: 議員の欄は 1 ページ目の縦書き氏名の x。左側の 6 欄の x はその PDF のヘッダと本文の書き出しから引く（Columns）。
 *   - 行（罫線を取り出せない本）: 議案番号の欄の y を行の中心にする。件名・付託委員会・票はその中心に揃っている。
 * 会期ごとに PDF の作りが違うので、x も境目も決め打ちにしない。置けなかったセルは UNKNOWN_CELL にして数える（推定しない）。
 *
 * 議決日はこの PDF に無いので、同じ会期の「議決結果一覧」PDF（parseResultsPdf）から読む。
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

export interface VoteRow {
  /** 節見出しの原文から「（）」を外したもの。節見出しの無い会期は kindOf が決める */
  kind: string;
  /** 議案等番号の原文（番号の無い行は原文の「ー」。欄が空なら ""） */
  number: string;
  title: string;
  /** 付託委員会の原文（ページの並び順。付託省略は原文の「ー」。欄が空なら []） */
  referredCommittees: string[];
  result: string;
  /** PDF に書かれた賛成者数・反対者数（cells から数え直さない） */
  counts: { yes: number; no: number };
  /** 各議員の表決の原文（members と同じ並び。置けなければ UNKNOWN_CELL） */
  cells: string[];
  page: number;
  /** 件名のセルの中心と行の中心のずれ（pt）。大きければ隣の行の件名が混ざっている（#866） */
  titleOffset: number;
  /** 付託委員会の塊の中心と行の中心のずれ（pt。#896） */
  referredOffset: number;
}

export interface VotePdf {
  title: string;
  members: string[];
  legend: Map<string, string>;
  notes: string[];
  rows: VoteRow[];
  unknownCells: number;
  /** 2 つの行から同距離にあって行を決められず、置かなかった文字の数（#1023） */
  tiedItems: number;
  /** tiedItems のうち票（○ ●）だった数 */
  tiedMarks: number;
  /** 票の行き先を決めた入力（ページごと）。検査が本物の座標に摂動を当てるためのもので、出力には使わない（#1023 / #1056） */
  rowAssignments: {
    page: number;
    /** 行の中心（議案番号の欄の y） */
    anchors: number[];
    /** 置こうとした票の y */
    markYs: number[];
    /** ラベル（議⾧・除斥）の塊を持つ列。cells がラベルで埋める候補はこれに限られる */
    labelCols: number[];
    markCols: number[];
  }[];
}

/** 左側の欄の x の範囲。ヘッダの文字の位置と本文の書き出しから PDF ごとに引く（#232）。 */
interface Columns {
  number: readonly [number, number];
  title: readonly [number, number];
  /** 件名の書き出しの x。番号の文字列がここまで届いていれば件名も同じ文字列に入っている */
  titleLeft: number;
  /** 付託委員会の書き出しの x */
  referredLeft: number;
  referred: readonly [number, number];
  result: readonly [number, number];
  yes: readonly [number, number];
  no: readonly [number, number];
  membersFrom: number;
  numberHeader: string;
}

/** ヘッダの文字を探す縦の許容差（「賛 成」は 2 行に分かれて上下にずれる）。 */
const HEADER_Y = 26;
/** 欄の境目の隙間の下限。これより狭ければ表の形が変わったとして落とす（実測の最狭は 件名｜付託委員会 の 2.7pt）。 */
const MIN_COLUMN_GAP = 2;

const center = (i: Item): number => i.x + i.w / 2;

function columnsOf(page: PageGeometry, head: Item, pageNo: number): Omit<Columns, "number" | "title" | "titleLeft" | "referredLeft"> & { numberCenter: number; titleCenter: number; resultCenter: number } {
  const at = (s: string): Item | undefined => page.items.find((i) => i.str === s && Math.abs(i.y - head.y) < HEADER_Y);
  const numberHead = at("議案番号") ?? at("番号");
  const ken = at("件");
  const mei = at("名");
  const result = at("採決結果");
  const yes = at("賛");
  const no = at("反");
  if (!numberHead) throw new Error(`page ${pageNo}: 議案番号 header not found`);
  if (!ken || !mei) throw new Error(`page ${pageNo}: 件名 header not found`);
  if (!result) throw new Error(`page ${pageNo}: 採決結果 header not found`);
  if (!yes || !no) throw new Error(`page ${pageNo}: 賛成/反対 header not found`);
  const referredC = center(head);
  const resultC = center(result);
  const yesC = center(yes);
  const noC = center(no);
  const mid = (a: number, b: number): number => (a + b) / 2;
  const yesNo = mid(yesC, noC);
  return {
    referred: [mid(center(ken) + (center(mei) - center(ken)) / 2, referredC), mid(referredC, resultC)],
    result: [mid(referredC, resultC), mid(resultC, yesC)],
    yes: [mid(resultC, yesC), yesNo],
    no: [yesNo, noC + (noC - yesNo)],
    membersFrom: noC + (noC - yesNo),
    numberHeader: numberHead.str,
    numberCenter: center(numberHead),
    titleCenter: mid(center(ken), center(mei)),
    resultCenter: resultC,
  };
}

/**
 * 議案番号｜件名 の境目。件名は左揃えなので、[lo, hi) で一番多く並ぶ左端を件名の書き出し（right）とし、その左隣との中点で切る。
 * 一番広い隙間で切ると、件名の途中で分かれた文字列（2024-11 の 3 ページ目、2025-02 の 3 ページ目）を件名の書き出しと取り違える。
 */
function numberTitleBoundary(pages: PageGeometry[], bodyTops: number[], lo: number, hi: number): { boundary: number; right: number } {
  const xs = pages.flatMap((page, pi) => page.items.filter((i) => i.y < bodyTops[pi] && i.x > lo && i.x < hi).map((i) => i.x));
  const groups = cluster(xs, 1);
  const count = (x: number): number => xs.filter((v) => Math.abs(v - x) <= 1).length;
  // 件名がどれも 1 行なら議案番号と同数になるので、同数なら右を採る
  const k = groups.reduce((best, x, n) => (count(x) >= count(groups[best]) ? n : best), 0);
  if (k === 0) throw new Error("議案番号 and 件名 columns cannot be told apart (no text left of 件名)");
  const gap = groups[k] - groups[k - 1];
  if (gap < MIN_COLUMN_GAP) throw new Error(`議案番号 and 件名 columns cannot be told apart (gap ${gap.toFixed(1)}pt)`);
  return { boundary: (groups[k - 1] + groups[k]) / 2, right: groups[k] };
}

/** 欄の中心が同じとみなす x の差。 */
const COLUMN_CENTER_TOL = 1;

/**
 * 件名｜付託委員会 の境目。付託委員会の書き出しは、一番多く並ぶ左端を持つ文字の中心を欄の中心とみなし、
 * その中心を共有する文字の最小の左端にする（2025-11 は付託委員会が中央揃え。#901）。
 * 左揃えの本では最小＝最頻なので値は動かない。欄をまたいで結合された文字列は件名の右端に数えない。
 */
function leftAlignedBoundary(pages: PageGeometry[], bodyTops: number[], titleCenter: number, hi: number, titleLeft: number, what: string): { boundary: number; right: number } {
  const inBody = (i: Item, pi: number): boolean => i.y < bodyTops[pi];
  const lefts: number[] = [];
  const band: Item[] = [];
  for (const [pi, page] of pages.entries()) {
    for (const i of page.items) if (inBody(i, pi) && i.x > titleCenter && i.x < hi) { lefts.push(i.x); band.push(i); }
  }
  const groups = cluster(lefts, 1);
  if (groups.length === 0) throw new Error(`${what} columns cannot be told apart (no 付託委員会 text found)`);
  const count = (x: number): number => lefts.filter((v) => Math.abs(v - x) <= 1).length;
  const mode = groups.reduce((best, x) => (count(x) > count(best) ? x : best), groups[0]);
  const modeCenters = band.filter((i) => Math.abs(i.x - mode) <= 1).map(center);
  const centerCount = (c: number): number => modeCenters.filter((v) => Math.abs(v - c) <= COLUMN_CENTER_TOL).length;
  const columnCenter = modeCenters.reduce((best, c) => (centerCount(c) > centerCount(best) ? c : best), modeCenters[0]);
  const members = band.filter((i) => Math.abs(center(i) - columnCenter) <= COLUMN_CENTER_TOL);
  const right = Math.min(mode, ...members.map((i) => i.x));
  let titleRight = titleLeft;
  for (const [pi, page] of pages.entries()) {
    for (const i of page.items) {
      if (!inBody(i, pi) || i.x < titleLeft || i.x >= right) continue;
      if (i.x + i.w > right) continue; // 欄をまたいで結合された文字列は数えない
      titleRight = Math.max(titleRight, i.x + i.w);
    }
  }
  const gap = right - titleRight;
  if (gap < MIN_COLUMN_GAP) throw new Error(`${what} columns cannot be told apart (widest gap ${gap.toFixed(1)}pt)`);
  return { boundary: (titleRight + right) / 2, right };
}

/** 除斥の説明は「…議員」で終わる本と「…議員は、採決の際に退席…」と続く本がある。続く本の「は」は意味に入れない。 */
const LEGEND_LINE = /「(.+?)」\s*[･・.]{2,}\s*([^、。]+?)(?=は?(?:[、。]|$))/g;
const SECTION = /^[（(](.+?)[）)]$/;
const TITLE_LINE = /^第.+回島根県議会（.+）採決結果$/;
const FOOTNOTE = /^※/;
/** 表の外のページ番号「1 / 3 ページ」（2023-06）。議員の列の x に重なる。 */
const PAGE_NUMBER = /^\d+\s*\/\s*\d+\s*ページ$/;
const GICHO_CELL = /^議[長⾧]$/;
const GICHO_NOTE = /議[長⾧](?:の職務を行う者)?は採決に加わりません/;

/** ヘッダの字そのものを本文に入れないための余白。ヘッダ下端と次の字の隙間は実測 3.36〜6.86pt（#896）。 */
const HEADER_EPS = 0.5;
const HEADER_WORDS = ["議案番号", "番号", "件", "名", "付託委員会", "採決結果", "賛", "成", "反", "対"] as const;

/**
 * ヘッダ行と本文の境目。ヘッダの字（成・対 を含む）の y の最小のすぐ下からを本文にする。
 * 付託委員会から一律の距離では、成・対 が本文に漏れる本がある（2023-06 は 9.15pt 下。#896）。
 */
function bodyTopOf(page: PageGeometry, head: Item): number {
  const ys = page.items.filter((i) => HEADER_WORDS.includes(i.str.trim() as (typeof HEADER_WORDS)[number]) && Math.abs(i.y - head.y) < HEADER_Y).map((i) => i.y);
  return Math.min(...ys, head.y) - HEADER_EPS;
}

/** 節見出しの無い会期で、議案番号の欄のヘッダの語が表の種別を名乗るもの。 */
const NUMBER_HEADER_KIND: Record<string, string> = { "議案番号": "議案" };
/** 番号の接頭辞が種別を名乗るもの（「請願第17号」）。 */
const SELF_NAMED_KIND = ["請願", "陳情"] as const;
/** 番号の欄に番号ではなく「所管事務の調査に関する常任委員長報告」と書く行（2023-11、2025-02）。 */
export const CHAIR_REPORT_KIND = "委員長報告";

/** 行の kind。節見出し → 番号の接頭辞 → 議案番号の欄のヘッダの順に引き、どれも無ければ落とす。 */
function kindOf(section: string | undefined, numberHeader: string, number: string, pageNo: number): string {
  if (section !== undefined) return section;
  const self = SELF_NAMED_KIND.find((k) => number.startsWith(k));
  if (self) return self;
  if (number.endsWith(CHAIR_REPORT_KIND)) return CHAIR_REPORT_KIND;
  const kind = NUMBER_HEADER_KIND[numberHeader];
  if (!kind) throw new Error(`page ${pageNo} ${number}: no 節見出し and 議案番号 header "${numberHeader}" does not say what the table is`);
  return kind;
}

/** 件名のずれの上限。正しい側の最大 12.36pt と壊れた側の最小 17.88pt の間（#896）。 */
const MAX_TITLE_OFFSET = 15;
/** 付託委員会のずれの上限。正しい側の最大 0.30pt と壊れた側の最小 4.44pt の間（#896）。 */
const MAX_REFERRED_OFFSET = 2;
/** 罫線の無い本で、縦書きのセル（議⾧・除斥）を 1 つにまとめる距離。1 文字ぶん（約 11.4pt）より少し大きい。 */
const CELL_GAP = 13;

const inX = (it: Item, [lo, hi]: readonly [number, number]): boolean => it.x >= lo && it.x < hi;

/** 連合審査会の名前は欄に収まらず折り返される（2024-02 第1号）。「・」で始まる行と、「会」で終わっていない行の続きを前の行につなぐ。 */
function joinWrappedCommittees(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const last = out.at(-1);
    if (last !== undefined && (line.startsWith("・") || !last.endsWith("会"))) out[out.length - 1] = last + line;
    else out.push(line);
  }
  return out;
}

/** セルの文字の y の中心と行の中心 a のずれ（文字が無ければ 0）。 */
const centreOffset = (ys: number[], a: number): number => (ys.length === 0 ? 0 : (Math.max(...ys) + Math.min(...ys)) / 2 - a);

/**
 * 隣り合う 2 欄の中身が 1 つの文字列で書かれているとき（令和8年2月）、最後の空白で 2 つに切る。
 * 議案番号は字間に空白を入れて書かれるので、一番近い空白では番号の途中で切れる。
 * 空白が無ければ変わり目を決められないので切らない。切ったあとの x・幅は等幅とみなした概算。
 */
function splitAtBoundary(it: Item, boundary: number): { left: Item; right: Item } | undefined {
  const chars = [...it.str];
  if (chars.length < 2) return undefined;
  const isSpace = (c: string): boolean => c === " " || c === "　";
  let n = -1;
  for (let i = chars.length - 1; i >= 0; i--) {
    if (isSpace(chars[i])) { n = i + 1; break; }
  }
  if (n <= 0 || n >= chars.length) return undefined;
  const leftStr = chars.slice(0, n).join("");
  const rightStr = chars.slice(n).join("");
  if (leftStr.trim() === "" || rightStr.trim() === "") return undefined;
  return {
    left: { ...it, str: leftStr, w: boundary - it.x, cx: (it.x + boundary) / 2 },
    right: { ...it, str: rightStr, x: boundary, w: it.x + it.w - boundary, cx: (boundary + it.x + it.w) / 2 },
  };
}

/**
 * y に最も近い行の中心。同距離の行が 2 つあれば undefined を返し、どちらにも置かない（#1023）。
 */
export function nearestAnchor(anchors: readonly number[], y: number): number | undefined {
  if (anchors.length === 0) return undefined;
  let best = anchors[0];
  let bestD = Math.abs(anchors[0] - y);
  let tied = false;
  for (let i = 1; i < anchors.length; i++) {
    const d = Math.abs(anchors[i] - y);
    if (d < bestD) { best = anchors[i]; bestD = d; tied = false; }
    else if (d === bestD) tied = true;
  }
  return tied ? undefined : best;
}

/**
 * 上から並んだ行（lines）を anchors の数の連続した塊に切り、各塊の中心と行の中心のずれの和を最小にする。
 * 件名・付託委員会は行の高さを越えて書かれるので、1 行ずつ近い行へ入れると隣の行に漏れる（#866 / #896）。
 * 行間の 2 倍を超える空きは塊の境目とみなす。中心のずれだけで比べると、長い件名が中心から 10pt ずれた行で、次の件名の 1 行目を取り込む（第501回 請願第32号）。
 * その空きで切れなければ中心のずれだけで切り、それでも切れなければ undefined（呼ぶ側が 1 行ずつの置き方に戻る）。
 */
export function splitTitleCells(lines: Item[][], anchors: number[]): Map<number, Item[]> | undefined {
  const gaps = lines.slice(1).map((line, i) => lines[i][0].y - line[0].y);
  return nearestCells(lines, anchors, 2 * Math.min(...gaps)) ?? nearestCells(lines, anchors, Number.POSITIVE_INFINITY);
}

function nearestCells(lines: Item[][], anchors: number[], maxGap: number): Map<number, Item[]> | undefined {
  const n = lines.length;
  const m = anchors.length;
  if (m === 0 || n < m) return undefined;
  const INF = Number.POSITIVE_INFINITY;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(INF));
  const back: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(-1));
  dp[0][0] = 0;
  for (let j = 1; j <= m; j++) {
    for (let i = j; i <= n; i++) {
      for (let k = i - 1; k >= j - 1; k--) {
        if (k < i - 1 && lines[k][0].y - lines[k + 1][0].y > maxGap) break;
        if (dp[j - 1][k] === INF) continue;
        const cost = dp[j - 1][k] + Math.abs((lines[k][0].y + lines[i - 1][0].y) / 2 - anchors[j - 1]);
        if (cost <= dp[j][i]) { dp[j][i] = cost; back[j][i] = k; }
      }
    }
  }
  if (dp[m][n] === INF) return undefined;
  const out = new Map<number, Item[]>();
  let i = n;
  for (let j = m; j >= 1; j--) {
    const k = back[j][i];
    out.set(anchors[j - 1], lines.slice(k, i).flat());
    i = k;
  }
  return out;
}

/** 件名のずれが MAX_TITLE_OFFSET を超えたら落とす（隣の行の件名が混ざっている）。 */
export function checkTitleOffset(page: number, number: string, title: string, titleOffset: number): void {
  if (Math.abs(titleOffset) > MAX_TITLE_OFFSET) {
    throw new Error(`page ${page} ${number}: 件名 is ${titleOffset.toFixed(1)}pt off the row centre (max ${MAX_TITLE_OFFSET}) — 隣の行の件名が混ざっている疑い: ${title.slice(0, 30)}`);
  }
}

/** 付託委員会のずれが MAX_REFERRED_OFFSET を超えたら落とす。 */
export function checkReferredOffset(page: number, number: string, committees: string[], referredOffset: number): void {
  if (Math.abs(referredOffset) > MAX_REFERRED_OFFSET) {
    throw new Error(`page ${page} ${number}: 付託委員会 is ${referredOffset.toFixed(1)}pt off the row centre (max ${MAX_REFERRED_OFFSET}) — 隣の行の付託委員会が混ざっている疑い: ${committees.join("／")}`);
  }
}

/**
 * 1 アイテムに入った複数の票（2025-11 の "○ ○"）を、アイテムがまたぐ列に 1 つずつ配る（#901）。
 * またいだ列の数と記号の数が合わなければ割らずに返す（合わないものを配らない）。
 */
export function splitJoinedMarks(items: readonly Item[], colX: readonly number[]): Item[] {
  const out: Item[] = [];
  for (const it of items) {
    const marks = [...it.str.replace(/\s+/g, "")];
    if (marks.length < 2 || !marks.every((m) => m === "○" || m === "●")) { out.push(it); continue; }
    const spanned = colX.map((x, k) => [x, k] as const).filter(([x]) => x >= it.x - 4 && x <= it.x + it.w + 4);
    if (spanned.length !== marks.length) { out.push(it); continue; }
    marks.forEach((m, k) => { out.push({ ...it, str: m, x: spanned[k][0], w: it.w / marks.length }); });
  }
  return out;
}

/**
 * 検査だけが渡す、行を決められなかった状況を人工的に起こす指定。本物の PDF にはタイが無いので、
 * タイのときの振る舞いはこれでしか測れない（#1023 / #1055 / #1056）。本番は渡さない。
 */
export interface DropTiedForTest {
  /** `"${ページ}:${列}"`。この列の票を行が決まらなかったものとして落とす */
  pageCol?: string;
  /** pageCol と同じ指定で、tiedCols だけを埋める（keepTiedColsForTest の単独では効かないことを測る） */
  tieColForTest?: string;
  /** tiedCols の防壁を外す。pageCol と組でなければ効かない */
  keepTiedColsForTest?: boolean;
  /** `"${ページ}:${yes|no}[:${行}]"`。その行の票数のアイテムを 1 桁ずつに割り、1 つを落とす（#1055） */
  splitCountForTest?: string;
  /** 落とし方: tie＝2 桁目を隣の行との中点へ動かす / vanish＝2 桁目以降を消す / inflate＝桁を足す（公表値 > ○● の向き） */
  splitCountModeForTest?: "tie" | "vanish" | "inflate";
}

/** 議員別採決結果一覧 PDF を表に戻す。 */
export async function parseVotePdf(bytes: Buffer, dropForTest?: DropTiedForTest): Promise<VotePdf> {
  const pages = await readVotePages(bytes);
  if (pages.length === 0) throw new Error("empty PDF");

  const heads = pages.map((page, pi) => {
    const head = page.items.find((i) => i.str === "付託委員会");
    if (!head) throw new Error(`page ${pi + 1}: 付託委員会 header not found`);
    return head;
  });
  const bodyTops = pages.map((page, pi) => bodyTopOf(page, heads[pi]));
  const raw = pages.map((page, pi) => columnsOf(page, heads[pi], pi + 1));
  const numberTitle = numberTitleBoundary(pages, bodyTops, raw[0].numberCenter - 40, raw[0].titleCenter);
  const titleReferred = leftAlignedBoundary(pages, bodyTops, raw[0].titleCenter, raw[0].referred[1], numberTitle.right, "件名 and 付託委員会");
  const cols: Columns[] = raw.map((r) => ({
    number: [0, numberTitle.boundary],
    title: [numberTitle.boundary, titleReferred.boundary],
    titleLeft: numberTitle.right,
    referredLeft: titleReferred.right,
    referred: [titleReferred.boundary, r.referred[1]],
    result: r.result,
    yes: r.yes,
    no: r.no,
    membersFrom: r.membersFrom,
    numberHeader: r.numberHeader,
  }));

  const head0 = heads[0];
  const topVoteY = Math.max(...pages[0].items.filter((i) => i.x >= cols[0].membersFrom && (i.str === "○" || i.str === "●")).map((i) => i.y));
  if (!Number.isFinite(topVoteY)) throw new Error("page 1: no ○/● vote cell found");
  const isNameChar = (i: Item): boolean => i.x >= cols[0].membersFrom && i.y > topVoteY + 6 && [...i.str].length === 1;
  const nameItems = pages[0].items.filter(isNameChar);
  if (nameItems.length === 0) throw new Error("page 1: no member name column found");
  const colX = cluster(nameItems.map((i) => i.x), 2);
  const members = colX.map((x) => joinVertical(nameItems.filter((i) => Math.abs(i.x - x) < 3)).replace(/\s+/g, ""));
  if (members.some((m) => m === "")) throw new Error("page 1: a member column has no name");

  const above = pages[0].items.filter((i) => i.y > head0.y && [...i.str].length > 1).sort((a, b) => b.y - a.y);
  const title = above.map((i) => i.str).find((s) => TITLE_LINE.test(s.replace(/\s+/g, "")))?.replace(/\s+/g, "");
  if (!title) throw new Error("page 1: 採決結果 title not found");
  const legend = new Map<string, string>();
  const notes: string[] = [];
  for (const it of above) {
    const s = it.str;
    if (TITLE_LINE.test(s.replace(/\s+/g, "")) || SECTION.test(s.trim()) || /^令和.+年度$/.test(s.trim())) continue;
    const hits = [...s.matchAll(LEGEND_LINE)];
    if (hits.length > 0) for (const h of hits) legend.set(h[1], h[2].trim());
    else notes.push(s.trim());
  }
  if (legend.size === 0) throw new Error("page 1: legend（「○」･･･賛成 …）not found");

  const rows: VoteRow[] = [];
  let unknownCells = 0;
  let tiedItems = 0;
  let tiedMarks = 0;
  const rowAssignments: VotePdf["rowAssignments"] = [];
  let section: string | undefined;
  for (const [pi, page] of pages.entries()) {
    const head = heads[pi];
    const band = cols[pi];
    for (const it of page.items.filter((i) => i.y > head.y && [...i.str].length > 1).sort((a, b) => b.y - a.y)) {
      const m = it.str.trim().match(SECTION);
      if (m && !/^[０-９0-9]/.test(m[1])) section = m[1];
    }
    const top = bodyTops[pi];
    const body: Item[] = [];
    for (const i of page.items) {
      if (i.y >= top) continue;
      if (PAGE_NUMBER.test(i.str.trim())) continue;
      if (FOOTNOTE.test(i.str)) { if (!notes.includes(i.str.trim())) notes.push(i.str.trim()); continue; }
      body.push(i);
    }
    const numItems: Item[] = [];
    const titleItems: Item[] = [];
    const refItems: Item[] = [];
    const place = (i: Item): void => {
      if (i.str.trim() === "") return;
      if (i.x < band.number[1] && i.x + i.w > band.titleLeft) {
        const split = splitAtBoundary(i, band.number[1]);
        if (split) { numItems.push(split.left); place(split.right); return; }
      } else if (i.x < band.title[1] && i.x + i.w > band.referredLeft) {
        const split = splitAtBoundary(i, band.title[1]);
        if (split) { titleItems.push(split.left); place(split.right); return; }
      }
      if (i.x < band.number[1]) numItems.push(i);
      else if (i.x < band.title[1]) titleItems.push(i);
      else if (inX(i, band.referred)) refItems.push(i);
    };
    for (const i of body) if (i.x < band.referred[1]) place(i);
    const ruled = ruledRows(page.hlines, (band.yes[0] + band.yes[1]) / 2, top);
    const anchors = ruled ?? cluster(numItems.map((i) => i.y), 4).sort((a, b) => b - a);
    if (anchors.length === 0) continue;
    const nearest = (y: number): number | undefined => nearestAnchor(anchors, y);
    const rowsOf = (it: Item): number[] => {
      if (ruled) return rowsInCell(page.hlines, it, ruled, pi + 1);
      const a = nearest(it.y);
      return a === undefined ? [] : [a];
    };
    const own = (items: Item[]): Map<number, Item[]> => {
      const map = new Map<number, Item[]>(anchors.map((a) => [a, [] as Item[]]));
      for (const it of items) {
        const rows = rowsOf(it);
        if (rows.length === 0) tiedItems++;
        for (const a of rows) map.get(a)!.push(it);
      }
      return map;
    };
    const numByRow = own(numItems);
    const titleByRow = (ruled ? undefined : splitTitleCells(textLines(titleItems), anchors)) ?? own(titleItems);
    const resultByRow = own(body.filter((i) => inX(i, band.result)));
    // 票数の欄で行を決められなかった文字があれば、どの行の数も切り詰められているかもしれない（#1055）
    let countDropped = false;
    const ownCount = (items: Item[]): Map<number, Item[]> => {
      const before = tiedItems;
      const map = own(items);
      if (tiedItems > before) countDropped = true;
      return map;
    };
    const splitForTest = (items: Item[], which: "yes" | "no"): Item[] => {
      const key = dropForTest?.splitCountForTest;
      if (key === undefined) return items;
      const parts = key.split(":");
      if (parts[0] !== String(pi + 1) || parts[1] !== which) return items;
      if (anchors.length < 2) return items;
      const k = parts.length > 2 ? Number(parts[2]) : 0;
      if (!Number.isInteger(k) || k < 0 || k + 1 >= anchors.length) return items;
      const mid = (anchors[k] + anchors[k + 1]) / 2;
      const mode = dropForTest?.splitCountModeForTest ?? "tie";
      const out: Item[] = [];
      let seen = 0;
      let done = false;
      for (const it of items) {
        const cs = [...it.str];
        if (done || cs.length < 2) { out.push(it); continue; }
        if (seen++ < k) { out.push(it); continue; }
        done = true;
        const w = it.w / cs.length;
        if (mode === "inflate") {
          out.push({ ...it, str: `${it.str}0` });
          continue;
        }
        out.push({ ...it, str: cs[0], w });
        if (mode === "tie") out.push({ ...it, str: cs[1], x: it.x + w, w, y: mid, cy: mid });
      }
      return out;
    };
    const yesByRow = ownCount(splitForTest(body.filter((i) => inX(i, band.yes)), "yes"));
    const noByRow = ownCount(splitForTest(body.filter((i) => inX(i, band.no)), "no"));

    const refLines = textLines(refItems);
    const refCells = ruled ? own(refItems) : splitTitleCells(refLines, anchors);
    const refByRow = new Map<number, string[]>(anchors.map((a) => [a, [] as string[]]));
    const refYs = new Map<number, number[]>(anchors.map((a) => [a, [] as number[]]));
    if (refCells) {
      for (const [a, items] of refCells) {
        refYs.set(a, items.map((i) => i.y));
        refByRow.set(a, joinWrappedCommittees(textLines(items).map((l) => l.map((i) => i.str.trim()).join("")).filter((t) => t !== "")));
      }
    } else {
      for (const l of refLines) {
        const a = nearest(l[0].y);
        if (a === undefined) { tiedItems++; continue; } // #1023: 行が決まらなければ置かない（付託委員会が空になり下で落ちる）
        refByRow.get(a)!.push(...l.map((i) => i.str.trim()));
        refYs.get(a)!.push(...l.map((i) => i.y));
      }
    }

    const pageTopVoteY = Math.max(...body.filter((i) => i.x >= band.membersFrom && (i.str === "○" || i.str === "●")).map((i) => i.y));
    if (!Number.isFinite(pageTopVoteY)) throw new Error(`page ${pi + 1}: no ○/● vote cell found`);
    const voteItems = body.filter((i) => i.x >= band.membersFrom && i.y < pageTopVoteY + 6);
    const markByRow = new Map<number, Map<number, Item>>(anchors.map((a) => [a, new Map<number, Item>()]));
    const labelByCol = new Map<number, Item[]>();
    const markYs: number[] = [];
    const tiedCols = new Set<number>();
    for (const it of splitJoinedMarks(voteItems, colX)) {
      const col = colX.findIndex((x) => Math.abs(it.x - x) < 4);
      if (col < 0) { unknownCells++; continue; }
      if (it.str === "○" || it.str === "●") {
        markYs.push(it.y); // #1023: 検査が本物の座標に摂動を当てられるように記録する
        const tieHere = dropForTest?.pageCol === `${pi + 1}:${col}`
          || dropForTest?.tieColForTest === `${pi + 1}:${col}`;
        const [a, ...others] = tieHere ? [] : rowsOf(it);
        if (a === undefined || others.length > 0) { tiedMarks++; tiedItems++; tiedCols.add(col); continue; }
        const row = markByRow.get(a)!;
        if (row.has(col)) throw new Error(`page ${pi + 1}: two vote marks in one cell (col ${col})`);
        row.set(col, it);
      } else {
        if (!labelByCol.has(col)) labelByCol.set(col, []);
        labelByCol.get(col)!.push(it);
      }
    }
    const markCols = [...new Set([...markByRow.values()].flatMap((m) => [...m.keys()]))].sort((a, b) => a - b);
    /** ラベルの塊と、それが覆う y の範囲 */
    const labelBlocks = new Map<number, { text: string; lo: number; hi: number; ruled: boolean }[]>();
    for (const [col, items] of labelByCol) {
      const sorted = [...items].sort((a, b) => b.y - a.y);
      const blocks: { items: Item[]; cell: ReturnType<typeof ruledCell> }[] = [];
      for (const it of sorted) {
        const last = blocks.at(-1);
        const cell = ruledCell(it, page.hlines);
        const joins = last && (cell && last.cell ? cell.lo === last.cell.lo : last.items.at(-1)!.y - it.y <= CELL_GAP);
        if (joins) last.items.push(it);
        else blocks.push({ items: [it], cell });
      }
      labelBlocks.set(col, blocks.map(({ items: b, cell }) => ({
        text: b.map((i) => i.str).join("").replace(/\s+/g, ""),
        ruled: cell !== undefined,
        ...(cell ?? { lo: b.at(-1)!.y - CELL_GAP, hi: b[0].y + CELL_GAP }),
      })));
    }
    rowAssignments.push({
      page: pi + 1, anchors: [...anchors], markYs, markCols,
      labelCols: [...labelBlocks.entries()].filter(([, b]) => b.length > 0).map(([c]) => c).sort((a, b) => a - b),
    });

    for (const a of anchors) {
      const number = joinText(numByRow.get(a)!);
      const rowCentre = a + centreOffset(numByRow.get(a)!.map((i) => i.y), a);
      const titleOffset = centreOffset(titleByRow.get(a)!.map((i) => i.y), rowCentre);
      const title = joinText(titleByRow.get(a)!);
      const result = joinText(resultByRow.get(a)!);
      const yesText = joinText(yesByRow.get(a)!).normalize("NFKC");
      const noText = joinText(noByRow.get(a)!).normalize("NFKC");
      const referredCommittees = refByRow.get(a)!;
      const referredOffset = centreOffset(refYs.get(a)!, rowCentre);
      if (!ruled && number === "") throw new Error(`page ${pi + 1} y=${a.toFixed(0)}: 議案番号 is empty`);
      if (title === "") throw new Error(`page ${pi + 1} ${number}: 件名 is empty`);
      // 罫線の中にある文字は、行の中心からずれていてもその行のもの
      if (!ruled) checkTitleOffset(pi + 1, number, title, titleOffset);
      if (result === "") throw new Error(`page ${pi + 1} ${number}: 採決結果 is empty`);
      if (!ruled && referredCommittees.length === 0) throw new Error(`page ${pi + 1} ${number}: 付託委員会 is empty`);
      if (!ruled) checkReferredOffset(pi + 1, number, referredCommittees, referredOffset);
      if (!/^\d+$/.test(yesText) || !/^\d+$/.test(noText)) throw new Error(`page ${pi + 1} ${number}: 賛成/反対 "${yesText}"/"${noText}" is not a number`);
      if (countDropped) throw new Error(`page ${pi + 1} ${number}: 賛成/反対 "${yesText}"/"${noText}" — 票数の欄に行が決まらなかった文字がある（切り詰められた数かもしれない。#1055）`);
      const marks = markByRow.get(a)!;
      const cells = colX.map((_, col) => {
        const mark = marks.get(col);
        if (mark) return mark.str;
        // ○ ● が無いセルは、その列の縦書きラベル（議⾧・除斥）が覆っている。
        // ただしタイで票を落とした列はラベルで埋めない（#1023）
        const unguard = dropForTest?.pageCol !== undefined && dropForTest.keepTiedColsForTest === true;
        if (tiedCols.has(col) && !unguard) { unknownCells++; return UNKNOWN_CELL; }
        const blocks = labelBlocks.get(col) ?? [];
        const hit = blocks.filter((b) => b.lo <= a && a <= b.hi);
        if (hit.length === 1) return hit[0].text;
        if (hit.length === 0 && blocks.length === 1 && !blocks[0].ruled) return blocks[0].text;
        unknownCells++;
        return UNKNOWN_CELL;
      });
      const yesMarks = cells.filter((c) => c === "○").length;
      const noMarks = cells.filter((c) => c === "●").length;
      const yesNum = Number(yesText);
      const noNum = Number(noText);
      // 票を落とした列があれば数えた数は本物より小さいので、公表値 >= 数えた数 で見る
      const someMarksDropped = tiedCols.size > 0;
      if (someMarksDropped ? (yesNum < yesMarks || noNum < noMarks) : (yesNum !== yesMarks || noNum !== noMarks)) {
        throw new Error(`page ${pi + 1} ${number}: 賛成/反対 の公表値 ${yesNum}/${noNum} が、同じ行に並んだ ○/● の数 ${yesMarks}/${noMarks} と合わない（票数が切り詰められた疑い。#1055）`);
      }
      rows.push({ kind: kindOf(section, band.numberHeader, number, pi + 1), number, title, referredCommittees, result, counts: { yes: yesNum, no: noNum }, cells, page: pi + 1, titleOffset, referredOffset });
    }
  }
  if (rows.length === 0) throw new Error("no rows found in the PDF");
  const gicho = [...new Set(rows.flatMap((r) => r.cells))].filter((c) => GICHO_CELL.test(c));
  if (gicho.length > 0) {
    if (!notes.some((n) => GICHO_NOTE.test(n))) throw new Error(`cell "${gicho[0]}" appears but the 議⾧ note is missing`);
    for (const c of gicho) legend.set(c, "議長");
  }
  return { title, members, legend, notes, rows, unknownCells, tiedItems, tiedMarks, rowAssignments };
}

/** 議決結果一覧 PDF の 1 行（議決日を読むためだけに使う）。 */
export interface ResultRow {
  /** 議決日（ISO） */
  date: string;
  /** 議決結果の原文 */
  result: string;
}

/** 「第77号議案 … （７月２日 原案可決）」の行。 */

const RESULT_LINE = /^(承認第|認定第|議員提出第|第)([0-9]+)号議案.*[（(]([0-9]{1,2})月([0-9]{1,2})日\s*([^）)]+)[）)]/;
/** 「知事提出議案（令和８年６月９日提出）」の年。議決日の年に使う。 */
const YEAR_LINE = /(令和|平成)([0-9]+|元)年[0-9]+月[0-9]+日提出/;

/** 議決結果一覧 PDF から、議案番号 → 議決日・議決結果。 */
export async function parseResultsPdf(bytes: Buffer): Promise<Map<string, ResultRow>> {
  const pages = await readPages(bytes);
  const out = new Map<string, ResultRow>();
  let year: number | undefined;
  for (const page of pages) {
    const byY = new Map<number, Item[]>();
    for (const it of page.items) {
      const k = [...byY.keys()].find((v) => Math.abs(v - it.y) < 3) ?? it.y;
      if (!byY.has(k)) byY.set(k, []);
      byY.get(k)!.push(it);
    }
    for (const [, items] of [...byY.entries()].sort((a, b) => b[0] - a[0])) {
      const line = [...items].sort((a, b) => a.x - b.x).map((i) => i.str).join("").normalize("NFKC").replace(/\s+/g, "");
      const y = line.match(YEAR_LINE);
      if (y) year = (y[1] === "令和" ? 2018 : 1988) + (y[2] === "元" ? 1 : Number(y[2]));
      const m = line.match(RESULT_LINE);
      if (!m) continue;
      if (year === undefined) throw new Error(`議決結果一覧: 提出年 not found before ${line.slice(0, 30)}`);
      const number = `${m[1]}${m[2]}号`;
      const month = Number(m[3]);
      const day = Number(m[4]);
      if (month < 1 || month > 12 || day < 1 || day > 31) throw new Error(`議決結果一覧 ${number}: 議決日 ${month}/${day} out of range`);
      out.set(number, { date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, result: m[5].trim() });
    }
  }
  if (out.size === 0) throw new Error("議決結果一覧: no rows found");
  return out;
}
