import { bandIndex, cluster, EPS, joinVertical, readPages, type Item, type PageGeometry } from "../pdf-table.ts";
import { textLines } from "../cell-text.ts";
import { loadGlyphTable, readOutlinedPages } from "../outlined-text.ts";

/**
 * 佐賀県議会「議案採決結果一覧表」PDF の表復元（#768）。1 会期に 1 本。
 *
 * ```
 *   令和８年６月定例会  議案採決結果一覧表                              ← 表題
 *   （表の記載について）○：賛成 ×：反対 △：退席 欠：欠席 議：議長     ← 凡例
 *   知事提出議案                                     ７月１日採決    ← 表の見出し（区分・議決日）
 *   ┌議案番号│件名│集計 6 欄│採決結果│議員名（1 人 1 列、縦書き 1 文字 1 アイテム）┐
 *   │甲第36号議案│令和…補正予算（第１号）│37│0│36│36│0│0│可決│○ ○ ○ … ○      │
 * ```
 *
 * - **1 本に表が何枚もあり、表ごとに議決日と議員の並びが違う**（同じページの上下で議決日が違う本、
 *   欠席者が列ごと落ちた表がある）。行ごとに自分の表の並びを持たせる。
 * - **続きのページには見出しが無いことがある**。直前の表の議決日・並び・区分を引き継ぐ
 *   （飛ばすと令和4年9月定の 10 行が消える）。
 * - **記号は「1 セル 1 アイテム」と「1 行 1 アイテム」が会期を問わず混ざる**。アイテムごとに判定する。
 * - **列は縦罫線から採る**。議員の列は「右端から、幅が中央値 ±`MEMBER_COLUMN_TOLERANCE` に収まる run」。
 *   集計欄は議員の列より 13〜17% 広いのでそこで切れる。議員の数は 36 と 37 があるので本数は決め打ちしない。
 * - **氏名の列には列見出し `議員名` とページ番号が混ざる**。氏名の下からの連なり（`bottomRun`）だけを採る。
 * - **字を輪郭の図形だけで描いた本がある**（いまの任期に 5 本）。形の対応表で文字に戻してから、同じ読み方をする（`outlined-text.ts`）。
 * - **`/Rotate ≠ 0` のページがある本は読まない**。平成27〜29年の 16 本で、表の作りも違う（集計 4 欄）。
 *   測っていない形は読まずに例外にし、呼び出し側が `unreadableSources` に理由つきで残す（#569）。
 */

/** 字が輪郭だけで描かれた本（令和6年6月・9月・11月、令和7年6月・11月）の、輪郭の形と字の対応表（ＭＳ ゴシックと、表題のＭＳ 明朝） */
const GLYPHS = loadGlyphTable(new URL("./outlined-glyphs.json", import.meta.url));

/** 不明なセル。別人の票を作るより「不明」を出す（#569） */
export const UNKNOWN_CELL = "不明";
/** 凡例から意味が引けなかったときの印 */
export const UNKNOWN_LEGEND = "抽出不能";

/**
 * 票のセルに出る記号。本文に出るのは `○` `×`(U+00D7) `議` `欠` `△` `除` の 6 種（#765 の実測）。
 * `退` はセルに出ないが入れておく。出たときに凡例が引けず `抽出不能` になり、原文が残る。
 */
const VOTE_SYMBOLS = new Set([..."○×△欠議退除〇✕◯"]);
export const isVoteSymbol = (c: string): boolean => VOTE_SYMBOLS.has(c);

/** 凡例の 1 項目（`○：賛成`） */
const LEGEND_ITEM = /^(.)[：:](.+)$/;
/** 表の見出しの右にある議決日（`７月１日採決`） */
const DECIDED_ON = /^([０-９0-9]{1,2})月([０-９0-9]{1,2})日採決$/;
const SECTION = /^(知事|議員)提出議案$/;
/** PDF の表題は `令和８年６月定例会` と `議案採決結果一覧表` の隣り合う 2 アイテム */
const TITLE_TAIL = /議案採決結果一覧表$/;
const TITLE_HEAD = /^(令和|平成)([元０-９0-9]+)年([０-９0-9]{1,2})月(定例会|臨時会)$/;

export interface VotePdfLegend {
  /** 記号 → 意味の原文（`○` → `賛成`）。PDF ごとに読む（`除` の語が 2 通りある） */
  votes: Record<string, string>;
}

export interface VotePdfMember {
  /** 氏名の原文（縦書きを上から繋いだもの。空白は落とす） */
  nameText: string;
  /** 会派。佐賀の賛否 PDF に会派の列は無いので常に空 */
  group: string;
}

export interface VotePdfRow {
  /** 議案番号の欄の原文（`甲第36号議案`）。番号と件名が 1 アイテムに入る行では空 */
  number: string;
  title: string;
  /** 集計欄の原文（数に直さない） */
  counts: { present: string; absent: string; voting: string; yes: string; no: string; withdrew: string };
  /** 採決結果の欄の原文（`可決` `同意` `採択` …） */
  result: string;
  /** 議決日の月日（表の見出しから。続きのページでは直前の表から引き継ぐ） */
  month: number;
  day: number;
  /** 区分の見出しの原文（`知事提出議案`）。無ければ空 */
  section: string;
  /** 議員 1 人ぶんの記号（その行の議員の並びと同じ長さ）。読めなければ `不明` */
  cells: string[];
  /** 1 始まり */
  page: number;
}

export interface VotePdf {
  /** 表題の原文（`令和８年６月定例会 議案採決結果一覧表`） */
  headingText: string;
  year: number;
  month: number;
  /** `定例会` / `臨時会` */
  kind: string;
  legend: VotePdfLegend;
  /** 1 つ目の表の議員の並び。表ごとに違うので行ごとの並びは `rowMembers` を見る */
  members: VotePdfMember[];
  rows: VotePdfRow[];
  /** `rows[i]` の議員の並び */
  rowMembers: VotePdfMember[][];
  unknownCells: number;
  pages: number;
  /** 表の数（氏名帯の数） */
  tables: number;
}

/** 全角・半角の空白を落とす */
const squash = (s: string): string => s.replace(/[\s　]/g, "");
/** 空白を除いた文字 */
const chars = (s: string): string[] => [...squash(s)];
const fullwidthNumber = (s: string): number => Number(s.normalize("NFKC"));

/* ---------- 列 ---------- */

/**
 * 議員の列の幅の許容（中央値からの相対）。
 *
 * **フィクスチャ 9 本 29 ページで出力が変わらない安全帯は [0.020162, 0.086955]**（#1004）。
 * 上の余裕は 0.007 しかない。越えると集計欄が議員の列に混ざり、議員の並びが丸ごと 1 つずれる
 * （`members[0]` が `可` や `出席者数` になる）。そのとき票が別人に付かないのは、
 * 記号の個数は PDF の定数なので `readVoteCells` の `placed.length !== n` が必ず成り立ち、
 * 行が `不明` に倒れるからである。並びそのものは壊れたまま通る。
 * 下に外すと列が取れず表が読めなくなる。**誤帰属より欠落のほうが軽いので、迷ったら下げる**（#569）。
 * 相対にしたのは列の幅が本ごとに 10.92〜15.88pt と違うため。
 * `test/saga-threshold.test.ts` が境界の両側を固定している。
 */
export const MEMBER_COLUMN_TOLERANCE = 0.08;

/** 議員の列の境界。列が 10 本に満たなければ空（表紙のページ）。 */
export function memberColumns(vlines: readonly { x: number }[]): number[] {
  const vx = cluster(vlines.map((v) => v.x));
  if (vx.length < 10) return [];
  const gaps = vx.slice(1).map((v, k) => v - vx[k]);
  let i = gaps.length - 1;
  while (i > 0) {
    const run = gaps.slice(i - 1);
    const sorted = [...run].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    if (run.some((g) => Math.abs(g - med) > med * MEMBER_COLUMN_TOLERANCE)) break;
    i--;
  }
  const cols = vx.slice(i);
  return cols.length >= 10 ? cols : [];
}

/**
 * アイテムの中の記号を x つきで返す。1 文字ならアイテムの `cx`、
 * 複数ならアイテムの幅を文字数で等分した k 番目の中心（佐賀の行アイテムは末尾に空白が付かない）。
 */
export function splitRowItem(it: Item): { ch: string; x: number }[] {
  const cs = chars(it.str);
  if (cs.length === 0) return [];
  if (cs.length === 1) return [{ ch: cs[0], x: it.cx }];
  const pitch = it.w / cs.length;
  return cs.map((ch, k) => ({ ch, x: it.x + (k + 0.5) * pitch }));
}

/**
 * 列の文字を下からの連なりだけに切り、`議員名` の見出しとページ番号を落とす。
 * 氏名は 11〜12pt 間隔、見出しは 18pt 以上離れているので、文字の高さの 1.4 倍で切る。
 */
export function bottomRun(items: readonly Item[]): Item[] {
  const sorted = [...items].sort((a, b) => a.cy - b.cy);
  const out: Item[] = [];
  for (const it of sorted) {
    const prev = out[out.length - 1];
    if (prev && it.cy - prev.cy > Math.max(it.h, prev.h, 1) * 1.4) break;
    out.push(it);
  }
  return out;
}

/* ---------- 本体 ---------- */

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  const textPages = await readPages(bytes);
  if (textPages.length === 0) throw new Error("PDF has no pages");
  const rotated = textPages.filter((p) => p.rotate !== 0).length;
  if (rotated > 0) throw new Error(`/Rotate ≠ 0 のページが ${rotated} / ${textPages.length} ある（平成27〜29年の形。#768 では読まない）`);
  const pages: PageGeometry[] = textPages.every((p) => p.items.length === 0) ? await readOutlinedPages(bytes, GLYPHS, "upright") : textPages;

  const head = parseHeading(pages);
  const legend = parseLegend(pages);
  const rows: VotePdfRow[] = [];
  const rowMembers: VotePdfMember[][] = [];
  let date: { month: number; day: number } | undefined;
  let members: VotePdfMember[] | undefined;
  let section = "";
  let tables = 0;
  for (let p = 0; p < pages.length; p++) {
    const cols = memberColumns(pages[p].vlines);
    if (cols.length === 0) continue;
    const n = cols.length - 1;
    const leftBounds = leftColumns(pages[p], cols[0]);
    for (const band of readRowBands(pages[p], cols)) {
      if (band.members) { members = band.members; tables++; }
      if (band.decided) date = band.decided;
      if (band.section !== undefined) section = band.section;
      if (!members) throw new Error(`page ${p + 1}: 氏名帯が 1 つも見つかっていないのに票の行がある`);
      if (!date) throw new Error(`page ${p + 1}: 議決日の見出し（M月D日採決）が 1 つも見つかっていないのに票の行がある`);
      if (members.length !== n) throw new Error(`page ${p + 1}: 議員 ${members.length} 人 / 列 ${n} 本 で合わない`);
      const cells = readVoteCells(band.items, cols, n);
      const left = readLeftCells(pages[p], leftBounds, band.y);
      rows.push({ ...left, month: date.month, day: date.day, section, cells, page: p + 1 });
      rowMembers.push(members);
    }
  }
  if (rows.length === 0) throw new Error("票の行が 1 行も読めない");
  const unknownCells = rows.reduce((s, r) => s + r.cells.filter((c) => c === UNKNOWN_CELL).length, 0);
  return { ...head, legend, members: rowMembers[0], rows, rowMembers, unknownCells, pages: pages.length, tables };
}

/* ---------- 表題・凡例 ---------- */

/**
 * PDF の表題。会期ページとの突き合わせに使う（#689 の罠 7: 会期ページが前の会期の一覧表で埋まっている）。
 * 表題が無ければ例外。どの会期の票か分からないものを出さない。
 */
export function parseHeading(pages: readonly PageGeometry[]): { headingText: string; year: number; month: number; kind: string } {
  for (const page of pages) {
    const items = textLines(page.items).flat();
    for (let i = 0; i + 1 < items.length; i++) {
      const a = squash(items[i].str);
      const b = squash(items[i + 1].str);
      if (!TITLE_TAIL.test(b)) continue;
      const m = TITLE_HEAD.exec(a);
      if (!m) continue;
      const y = m[2] === "元" ? 1 : fullwidthNumber(m[2]);
      const year = m[1] === "令和" ? 2018 + y : 1988 + y;
      return { headingText: `${a} ${b}`, year, month: fullwidthNumber(m[3]), kind: m[4] };
    }
  }
  throw new Error("表題（「令和N年M月定例会」＋「議案採決結果一覧表」）が読めない");
}

/**
 * 凡例。`除` は `地方自治法第117条による除斥` と `除席` の 2 通りがあるので PDF ごとに原文で読む。
 * 同じ記号に違う語が付いていたら例外。凡例はどの本にもあるので、1 つも無ければ読み方が壊れている。
 */
export function parseLegend(pages: readonly PageGeometry[]): VotePdfLegend {
  const votes: Record<string, string> = {};
  for (const page of pages) {
    for (const it of page.items) {
      const m = LEGEND_ITEM.exec(squash(it.str));
      if (!m || !isVoteSymbol(m[1])) continue;
      const prev = votes[m[1]];
      if (prev !== undefined && prev !== m[2]) throw new Error(`凡例の ${m[1]} に 2 通りの意味がある（${prev} / ${m[2]}）`);
      votes[m[1]] = m[2];
    }
  }
  if (Object.keys(votes).length === 0) throw new Error("凡例（「○：賛成」の形）が 1 つも無い");
  return { votes };
}

/** 凡例から意味を引く。引けなければ `抽出不能`（推定しない）。 */
export function legendOf(raw: string, votes: Record<string, string>): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  return votes[raw] ?? UNKNOWN_LEGEND;
}

/* ---------- 行と列 ---------- */

/** 議員の列より左の欄の境界（議案番号・件名・集計 6 欄・採決結果の 9 欄） */
export function leftColumns(page: PageGeometry, memberLeft: number): number[] {
  const vx = cluster(page.vlines.map((v) => v.x));
  const i = vx.indexOf(memberLeft);
  return i < 0 ? [] : vx.slice(0, i + 1);
}

export interface RowBand {
  /** 行の y（記号の `cy`） */
  y: number;
  /** この行の記号アイテム */
  items: Item[];
  /** この行と 1 つ上の行のあいだに氏名帯があれば、その議員の並び */
  members?: VotePdfMember[];
  /** 同じく議決日の見出しがあれば、その月日 */
  decided?: { month: number; day: number };
  /** 同じく区分の見出しがあれば、その原文 */
  section?: string;
}

/**
 * 1 ページの票の行を上から順に、行の上にある氏名帯・見出しを添えて返す。
 *
 * 行は「議員の帯にある記号が列の数の半分以上ある y」に限る。列見出し `議員名` の `議` が
 * 記号として帯の中にあり、1 個で行にすると氏名帯の上に幻の行ができて、その表の議員が読めなくなる。
 */
export function readRowBands(page: PageGeometry, cols: readonly number[]): RowBand[] {
  const bounds = [...cols];
  const n = cols.length - 1;
  const lo = cols[0];
  const hi = cols[n];
  const lines: { y: number; items: Item[]; count: number }[] = [];
  for (const it of page.items) {
    const cs = chars(it.str);
    if (cs.length === 0) continue;
    const isRowItem = cs.length >= 10 && cs.every(isVoteSymbol);
    const isCell = cs.length === 1 && isVoteSymbol(cs[0]) && it.cx > lo && it.cx < hi;
    if (!isRowItem && !isCell) continue;
    let line = lines.find((l) => Math.abs(l.y - it.cy) < EPS);
    if (!line) lines.push(line = { y: it.cy, items: [], count: 0 });
    line.items.push(it);
    line.count += cs.length;
  }
  const rows = lines.filter((r) => r.count >= n / 2).sort((a, b) => b.y - a.y);
  const nameChars = page.items.filter((it) => {
    const cs = chars(it.str);
    return cs.length === 1 && !isVoteSymbol(cs[0]) && bandIndex(bounds, it.cx) !== undefined;
  });
  const decided = page.items
    .map((it) => ({ it, m: DECIDED_ON.exec(squash(it.str)) }))
    .filter((x): x is { it: Item; m: RegExpExecArray } => x.m !== null);
  const sections = page.items.filter((it) => SECTION.test(squash(it.str)));

  return rows.map((row, k) => {
    const above = k === 0 ? Infinity : rows[k - 1].y;
    const inGap = (cy: number): boolean => cy < above && cy > row.y;
    const band: RowBand = { y: row.y, items: row.items };
    const byCol = new Map<number, Item[]>();
    for (const it of nameChars.filter((c) => inGap(c.cy))) {
      const b = bandIndex(bounds, it.cx);
      if (b === undefined) continue;
      byCol.set(b, [...(byCol.get(b) ?? []), it]);
    }
    if (byCol.size === n) {
      band.members = [...byCol.entries()].sort((a, b) => a[0] - b[0])
        .map(([, v]) => ({ nameText: squash(joinVertical(bottomRun(v))), group: "" }));
    }
    const d = decided.filter((x) => inGap(x.it.cy)).sort((a, b) => b.it.cy - a.it.cy)[0];
    if (d) band.decided = { month: fullwidthNumber(d.m[1]), day: fullwidthNumber(d.m[2]) };
    const s = sections.filter((x) => inGap(x.cy)).sort((a, b) => b.cy - a.cy)[0];
    if (s) band.section = squash(s.str);
    return band;
  });
}

/**
 * 1 行の記号を議員の列に置く。記号の数が列の数と合わない行、k 番目の記号が k 番目の列に
 * 落ちない行は丸ごと `不明`。1 つでもずれていれば全部が別人の票になりうる。
 * 個数の検査は `MEMBER_COLUMN_TOLERANCE` が外れたときに誤帰属を止める番人なので弱めない。
 */
export function readVoteCells(items: readonly Item[], cols: readonly number[], n: number): string[] {
  const unknown = (): string[] => Array<string>(n).fill(UNKNOWN_CELL);
  const placed = [...items].sort((a, b) => a.cx - b.cx).flatMap(splitRowItem).sort((a, b) => a.x - b.x);
  if (placed.length !== n) return unknown();
  const bounds = [...cols];
  if (placed.some((p, k) => bandIndex(bounds, p.x) !== k)) return unknown();
  return placed.map((p) => p.ch);
}

/**
 * 左の欄のアイテムを、2 つ以上の欄にまたがるときだけ空白で割り、幅を文字数で按分した位置に置き直す。
 * 議決者数と賛成が `35 33` の 1 アイテムに入る本があり、割らないと `counts` が原文でなくなる。
 * 件名には空白が入りうるので、1 つの欄に収まるものは割らない。
 */
export function splitLeftItem(it: Item, bounds: readonly number[]): Item[] {
  const left = bandIndex([...bounds], it.x + 0.5);
  const right = bandIndex([...bounds], it.x + it.w - 0.5);
  if (left === undefined || right === undefined || left === right) return [it];
  const all = [...it.str];
  if (all.length === 0) return [it];
  const per = it.w / all.length;
  const out: Item[] = [];
  let i = 0;
  for (const token of it.str.split(/[\s　]+/)) {
    const start = it.str.indexOf(token, i);
    if (token === "" || start < 0) continue;
    i = start + token.length;
    const x = it.x + [...it.str.slice(0, start)].length * per;
    const w = [...token].length * per;
    out.push({ ...it, str: token, x, w, cx: x + w / 2 });
  }
  return out.length > 0 ? out : [it];
}

/** 縦書きの「（可決）」の括弧は、紙面に見える所より 1 字ぶん上に置いたことになっている（令和5年11月。始めの括弧は欄の外に出る） */
const settleBracket = (it: Item): Item => (/^[（）]$/.test(it.str) ? { ...it, y: it.y - it.h, cy: it.cy - it.h } : it);

/**
 * 左側の 9 欄。議案番号が空の行（番号と件名が 1 アイテムの意見書案）は件名から番号を切り出さない。
 * `rollcalls.ts` が件名から id を作る。
 */
export function readLeftCells(page: PageGeometry, bounds: readonly number[], y: number): Pick<VotePdfRow, "number" | "title" | "counts" | "result"> {
  const pieces = page.items
    .map(settleBracket)
    .filter((it) => it.cx < bounds[bounds.length - 1] && Math.abs(it.cy - y) < 14)
    .flatMap((it) => splitLeftItem(it, bounds));
  const cell = (i: number): string => {
    if (i + 1 >= bounds.length) return "";
    const parts = pieces.filter((piece) => piece.cx > bounds[i] && piece.cx < bounds[i + 1]);
    return joinVertical(parts).replace(/[\s　]+/g, " ").trim();
  };
  return {
    number: cell(0),
    title: cell(1),
    counts: { present: cell(2), absent: cell(3), voting: cell(4), yes: cell(5), no: cell(6), withdrew: cell(7) },
    result: cell(8),
  };
}
