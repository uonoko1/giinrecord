import { cluster, joinVertical, readPages, type Item, type PageGeometry, type RotatedPageGeometry } from "../pdf-table.ts";
import { joinText } from "../cell-text.ts";
import { legendKey } from "../glyph-variants.ts";

/**
 * 青森県議会「議決結果」PDF の表復元（Issue #750）。1 会期 1 本。
 *
 * レイアウト（A4/A3 横）:
 *   見出し: 「令和８年６月」「第３２６回定例会」「議決結果」（ページ上端）
 *   表の左: 議案等番号｜件名｜議決月日｜表決方法｜議決結果
 *   表の右: 議員 1 人 1 列（縦書き 1 文字 1 アイテム）、その右に 賛成者数／反対者数／表決者数
 *   最下段: 凡例 1 行 ＋ 注記 2 行
 *
 * #743 が 56 本 / 118 ページ / 113,911 対で測ったことをそのまま設計にしている:
 *   1. `/Rotate 90` のページ（11 本）はここで打ち消す。共通層は直さない（既存 8 県の出力が変わる）
 *   2. 議員の列は罫線ではなく氏名の 1 文字アイテムの x で決める
 *   3. 議員の帯の外（左端の単独の `議`）の記号は拾わない。拾うと全員が 1 列ずれ、しかも数は合う
 *   4. 行アイテム型（`"○ ○ … ○ 45"`）は等分せず、半角を全角の半分の送り幅として割る
 *   5. `議` が同じ 1 人であることは前提にしない（会期の途中で議長が替わる本がある）
 *   6. 凡例にある `副` は 56 本に 1 個も出ないが、未知の記号として落とさない
 *
 * `櫛引ユキ子` の欠落（#749）: ① `櫛`+IVS が 2 コードポイントになる → `isSingleGlyph` で直す。
 * ② `櫛` が文字層に無い → 直せない（列だけ戻し、氏名は空のまま）。③ `噰` に化ける → `sourceConflict`。
 *
 * 方針（既存 8 県と同じ）: 位置を推定で並べ替えない。凡例に無い記号は `抽出不能` として残す（#569）。
 * 記号の数が議員の列の数と合わない行は丸ごと `不明`。
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

/** 表決の記号。凡例の 7 記号そのもの（56 本で不変。#743）。ここに無い字が出た行は数が合わず `不明` に落ちる */
const VOTE_SYMBOLS = new Set([..."○×議副除欠退-"]);
/**
 * 凡例に無いが賛否欄に実在する記号。`-` が `276_25.11_giketsukekka.pdf` に 40 個ある。
 * 意味は決めない（`抽出不能`。#569）が、落とすと列の数と合わずその本の全セルが `不明` になるので数える。
 */
export const UNLISTED_MARKS = new Set([..."-"]);
export const isVoteSymbol = (c: string): boolean => VOTE_SYMBOLS.has(c);

/** 異体字セレクタ（SVS U+FE00–FE0F / IVS U+E0100–E01EF）。`name-match.ts` の `localNameKey` と同じ範囲 */
const VARIATION_SELECTORS = /[︀-️\u{E0100}-\u{E01EF}]/gu;
const stripVariationSelectors = (str: string): string => str.replace(VARIATION_SELECTORS, "");

/** 異体字セレクタを除いて 1 文字か（#749 の機序 ①。素朴に数えると `櫛`+IVS が氏名から落ちる） */
export const isSingleGlyph = (str: string): boolean => [...stripVariationSelectors(str)].length === 1;

export interface VotePdfLegend {
  /** セルの記号 → 凡例の意味（「○」→「賛成」）。凡例の無い PDF では空 */
  votes: Record<string, string>;
  /** 凡例・注記の原文 */
  notes: string[];
}

export interface VotePdfMember {
  /** 縦書きの氏名を上から並べたもの（「田 中 順 造」。空きは半角空白 1 つ） */
  nameText: string;
  /** 会派帯の原文（「自由民主党」。読めなければ空） */
  group: string;
}

export interface VotePdfRow {
  page: number;
  /** 議案等番号の欄の原文（「第 1 号」「№４」。空の行もある） */
  number: string;
  /** 件名の欄の原文（折り返しを繋いだもの） */
  title: string;
  /** 委員長報告の欄の原文（「不採択」「棄却すべき」）。この欄がある請願・陳情・諮問の行だけ */
  committeeReport?: string;
  /** その節の小見出しに書かれた賛否の対象の原文（「委員長報告に対する賛否」） */
  voteSubject?: string;
  /** 議決月日の欄の原文（「6/29」「継続審査」）。ISO には直さない（年は見出しから補う） */
  dateText: string;
  /** 表決方法の欄の原文（「起立」「簡易」「－」） */
  method: string;
  /** 議決結果の欄の原文（「原案可決」「否決」「－」） */
  result: string;
  /** 賛成者数・反対者数・表決者数（数として読めたときだけ） */
  counts?: { yes: number; no: number; voting: number };
  /** members と同じ順。置けなかったセルは UNKNOWN_CELL */
  cells: string[];
  /**
   * この行の `title` と `cells` を読んだ元（#829。`data/` には書かない）。
   * `counts` は `cells` と同じ帯から読むので、`title` だけがずれる壊れ方は出力から検出できない。
   * テストが検算できるよう、パーサの内部をここに出す。
   */
  provenance: {
    /** `cells` を作った記号アイテムそのもの。y だけを出すと錨の y にすり替えても区別が付かず、検算が恒真になる */
    cellItems: readonly Item[];
    /** この行に配られた左の欄のアイテムの cy。空の行もある */
    leftYs: number[];
  };
}

export interface VotePdf {
  /** 見出しの原文（「令和８年６月 第３２６回定例会 議決結果」） */
  headingText: string;
  /** 見出しから読めた年・月・回次（無い本がある。#743） */
  year?: number;
  month?: number;
  round?: number;
  legend: VotePdfLegend;
  members: VotePdfMember[];
  rows: VotePdfRow[];
  unknownCells: number;
  pages: number;
  /** `/Rotate 90` を打ち消したページ数 */
  rotatedPages: number;
}

/** 凡例の行（`賛否欄：「○」は賛成、…「退」は退席`） */
const LEGEND_LINE = /^賛否欄[：:]/;
const LEGEND_ITEM = /「(.)」は([^、。]+)/g;
/** 注記の 2 行。2 行目は `注` で始まらない（`退席とは、…`） */
const NOTE_LINE = /^(注\s*[：:]|(欠席|退席)とは)/;
/** 見出しの年。完結した形だけを見て、議案名「平成29年度…」を拾わない */
const HEADING_YEAR = /^(令和|平成|昭和)\s*([０-９0-9]+|元)年\s*([０-９0-9]+)月$/;
const HEADING_ROUND = /^第\s*([０-９0-9]+)\s*回/;

/* ---------- 回転の打ち消し ---------- */

/**
 * `/Rotate 90` のページの座標を表示どおりの向きに直す（表示の x = PDF の y、表示の y = 幅 − PDF の x）。
 * 文字の `w`/`h` は送り方向に沿った量なので入れ替えない。0 のページは触らない。180 / 270 は 56 本に無いので例外。
 */
export function unrotate(page: RotatedPageGeometry): PageGeometry {
  if (page.rotate === 0) return page;
  if (page.rotate !== 90) throw new Error(`unsupported page rotation ${page.rotate}`);
  const width = page.view[2] - page.view[0];
  const flip = (x: number): number => width - x;
  return {
    ...page,
    items: page.items.map((it) => {
      const x = it.y;
      const y = flip(it.x + it.h);
      return { ...it, x, y, cx: x + it.w / 2, cy: y + it.h / 2 };
    }),
    vlines: page.hlines.map((l) => ({ x: l.y, y0: flip(l.x1), y1: flip(l.x0) })),
    hlines: page.vlines.map((l) => ({ y: flip(l.x), x0: l.y0, x1: l.y1 })),
  };
}

/* ---------- 本体 ---------- */

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  // 第322〜325回は罫線を 1 回の描画にまとめている。割らずに読むと 1 本も無いように見える（#1024）
  const raw = await readPages(bytes, { splitBatchedPaths: true });
  if (raw.length === 0) throw new Error("PDF has no pages");
  if (raw.every((p) => p.items.length === 0)) throw new Error("PDF has no text layer (image PDF)");
  const pages = raw.map(unrotate);
  const head = parseHeading(pages[0]);
  const legend = parseLegend(pages);
  let members: VotePdfMember[] | undefined;
  let firstBand: NameBand | undefined;
  const rows: VotePdfRow[] = [];
  let report: ReportColumn | undefined;
  for (let p = 0; p < pages.length; p++) {
    const band = findNameBand(pages[p]);
    if (band) {
      // 議員の並びは 1 ページ目から取る。後のページで列の数が食い違えば例外
      const pageMembers = readMembers(pages[p], band);
      if (!members) { members = pageMembers; firstBand = band; }
      else if (members.length !== pageMembers.length) throw new Error(`page ${p + 1}: member columns ${pageMembers.length} !== page 1 ${members.length}`);
    }
    if (!firstBand) continue;
    // 列の境界はページごとに取り直す（ページで x が少しずれる本がある）。取れなければ 1 ページ目のもの
    // 委員長報告の欄の小見出しは節の頭に 1 度だけ立つので、次のページへ引き継ぐ
    const heading = findReportHeading(pages[p], band ?? firstBand);
    rows.push(...readRows(pages[p], band ?? firstBand, p + 1, { heading, carried: report }));
    report = heading ?? report;
  }
  if (!members || members.length === 0) throw new Error("no member columns found");
  if (rows.length === 0) throw new Error("no rows found");
  return {
    ...head,
    legend,
    members,
    rows,
    unknownCells: rows.reduce((n, row) => n + row.cells.filter((c) => c === UNKNOWN_CELL).length, 0),
    pages: pages.length,
    rotatedPages: raw.filter((p) => p.rotate !== 0).length,
  };
}

/* ---------- heading & legend ---------- */

/** ページ上端の見出し。年が無い本・回次が無い本がある（#743）ので、無くても例外にしない */
function parseHeading(page: PageGeometry): { headingText: string; year?: number; month?: number; round?: number } {
  const top = Math.max(...page.items.map((i) => i.cy), -Infinity);
  if (!Number.isFinite(top)) throw new Error("page 1 has no items");
  const line = page.items.filter((i) => Math.abs(i.cy - top) <= Math.max(i.h, 1)).sort((a, b) => a.x - b.x);
  let year: number | undefined;
  let month: number | undefined;
  let round: number | undefined;
  for (const it of line) {
    const y = it.str.trim().match(HEADING_YEAR);
    if (y) {
      const n = y[2] === "元" ? 1 : Number(y[2].normalize("NFKC"));
      year = y[1] === "令和" ? 2018 + n : y[1] === "平成" ? 1988 + n : 1925 + n;
      month = Number(y[3].normalize("NFKC"));
      if (month < 1 || month > 12) throw new Error(`heading "${it.str}" has a month out of range`);
      continue;
    }
    const r = it.str.trim().match(HEADING_ROUND);
    if (r) round = Number(r[1].normalize("NFKC"));
  }
  return { headingText: line.map((i) => i.str.trim()).join(" ").trim(), ...(year !== undefined ? { year, month } : {}), ...(round !== undefined ? { round } : {}) };
}

/** 凡例。56 本で不変だが PDF ごとに読む。凡例が無い本では `votes` が空（推定しない。#569） */
export function parseLegend(pages: readonly PageGeometry[]): VotePdfLegend {
  const votes: Record<string, string> = {};
  const notes: string[] = [];
  for (const page of pages) {
    for (const it of page.items) {
      const text = it.str.trim();
      const isLegend = LEGEND_LINE.test(text);
      if (!isLegend && !NOTE_LINE.test(text)) continue;
      if (!notes.includes(text)) notes.push(text);
      if (!isLegend) continue;
      for (const m of text.matchAll(LEGEND_ITEM)) {
        const key = m[1];
        const meaning = m[2].trim();
        if (meaning === "") continue;
        if (key in votes && votes[key] !== meaning) throw new Error(`legend key ${key} appears twice with different meanings (${votes[key]} / ${meaning})`);
        votes[key] = meaning;
      }
    }
  }
  return { votes, notes };
}

/* ---------- 氏名帯と議員の列 ---------- */

export interface NameBand {
  /** 氏名帯の上端・下端（文字の中心の y） */
  top: number;
  bottom: number;
  /** 議員の列の境界（議員数 + 1 本） */
  cols: number[];
  /** 会派帯の下端（＝氏名帯の上） */
  groupBottom: number;
  /** 議員の帯の x 範囲。左端の stray な `議` はこの外 */
  left: number;
  right: number;
}

/** 列の x を復元するのに使える氏名の 1 文字（記号・数字・空白ではない） */
const isNameChar = (it: Item): boolean => {
  if (!isSingleGlyph(it.str)) return false;
  const c = stripVariationSelectors(it.str);
  return !isVoteSymbol(c) && !/^[\s　0-9０-９]$/.test(c);
};

const withinXRange = (page: PageGeometry, left: number, right: number): PageGeometry =>
  ({ ...page, items: page.items.filter((i) => i.x + i.w > left && i.cx < right) });

/** 票の行（同じ y の記号を足して 10 個以上になる帯）。上から順に返す */
export function voteRowBands(page: PageGeometry): { cy: number; h: number; items: Item[] }[] {
  const symItems = page.items.filter((i) => trailingVoteSymbols(i.str).length > 0);
  const bands: { cy: number; h: number; items: Item[] }[] = [];
  for (const it of [...symItems].sort((a, b) => b.cy - a.cy)) {
    const last = bands[bands.length - 1];
    if (last && Math.abs(last.cy - it.cy) <= Math.max(it.h, last.h, 1) * 0.5) { last.items.push(it); continue; }
    bands.push({ cy: it.cy, h: it.h, items: [it] });
  }
  return bands.filter((b) => b.items.reduce((s, i) => s + trailingVoteSymbols(i.str).length, 0) >= 10);
}

const gapsOf = (centers: readonly number[]): number[] => centers.slice(1).map((c, i) => c - centers[i]);
const median = (a: readonly number[]): number => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

/**
 * 1 列ぶん空いた所に列を戻す（中身は戻さない）。`櫛` が文字層に無い本（#749 の機序 ②）では
 * 列が 1 つ詰まり、記号の数と合わず全セルが `不明` になり、右隣の氏名も混ざる。
 * 間隔が中央値の 1.75〜2.25 倍のときだけ戻す（実測の欠けは 2.00 倍。`櫛`+IVS の中心のずれは戻さない）。
 */
export function fillLatticeGaps(centers: readonly number[]): number[] {
  if (centers.length < 4) return [...centers];
  const gaps = gapsOf(centers);
  const step = median(gaps);
  const out: number[] = [centers[0]];
  for (let i = 0; i < gaps.length; i++) {
    const k = gaps[i] / step;
    if (k > 1.75 && k < 2.25) out.push(centers[i] + gaps[i] / 2);
    out.push(centers[i + 1]);
  }
  return out;
}

/**
 * 両端から、間隔が外れた列を落とす。氏名帯と同じ高さに右端の列見出し（`賛成者数` の `賛`）が並ぶ本がある
 * （`290_sanpi.pdf`）。途中では切らない——`櫛`（幅 0 の IVS）は中心が半セルずれるので、切ると議員が減る。
 */
export function trimUnevenEnds(centers: readonly number[]): number[] {
  if (centers.length < 4) return [...centers];
  let out = [...centers];
  for (let guard = 0; guard < centers.length && out.length >= 4; guard++) {
    const gaps = gapsOf(out);
    const step = median(gaps);
    const dFirst = Math.abs(gaps[0] - step) / step;
    const dLast = Math.abs(gaps[gaps.length - 1] - step) / step;
    if (dFirst <= 0.25 && dLast <= 0.25) break;
    out = dFirst > dLast ? out.slice(1) : out.slice(0, -1);
  }
  return out;
}

/**
 * 氏名帯と議員の列。罫線も票の行も使わない——罫線は本ごとに引き方が違い、
 * 票の行は 2 アイテムに割れる本（`276_25.11_giketsukekka.pdf`）で帯が右にずれて先頭 7 人が落ちる。
 *   1. 氏名の 1 文字アイテムを y でまとめて帯にする
 *   2. 両端の外れた列を落とし、1 列ぶん空いた所を戻す
 *   3. 列数のいちばん多い帯を氏名の 1 文字目とし、その x を列の中心にする
 */
export function findNameBand(page: PageGeometry): NameBand | undefined {
  const chars = page.items.filter(isNameChar);
  if (chars.length === 0) return undefined;
  const bands: { cy: number; items: Item[] }[] = [];
  for (const it of [...chars].sort((a, b) => b.cy - a.cy)) {
    const last = bands[bands.length - 1];
    // 許容は 0.45×h。0.6 では右端の列見出しが氏名の帯に入る（`290_sanpi.pdf` で差 4.0pt）
    if (last && Math.abs(last.cy - it.cy) <= Math.max(it.h, 1) * 0.45) last.items.push(it);
    else bands.push({ cy: it.cy, items: [it] });
  }
  const lattices = bands.map((b) => fillLatticeGaps(trimUnevenEnds(cluster(b.items.map((t) => t.cx), 3))));
  let best = -1;
  for (let i = 0; i < lattices.length; i++) if (best < 0 || lattices[i].length > lattices[best].length) best = i;
  if (best < 0 || lattices[best].length < 10) return undefined; // 氏名帯の無いページ
  const centers = lattices[best];
  // 列の境界は中心の中点（外側は半セルぶん外に伸ばす）
  const step = (centers[centers.length - 1] - centers[0]) / (centers.length - 1);
  const cols: number[] = [centers[0] - step / 2];
  for (let i = 1; i < centers.length; i++) cols.push((centers[i - 1] + centers[i]) / 2);
  cols.push(centers[centers.length - 1] + step / 2);
  const left = cols[0];
  const right = cols[cols.length - 1];
  const top = Math.max(...bands[best].items.map((t) => t.cy));
  // 氏名帯の下端はいちばん高い票の行のすぐ上で切る。氏名は長さがまちまちで、
  // 「文字が無くなったら切る」では途中に挟まる列見出しで止まってしまう（275）
  const firstVoteRow = voteRowBands(withinXRange(page, left, right))[0]?.cy ?? -Infinity;
  const below = bands.slice(best + 1).flatMap((b) => b.items).filter((t) => t.cx > left && t.cx < right && t.cy > firstVoteRow);
  const bottom = below.length > 0 ? Math.min(...below.map((t) => t.cy)) : top;
  const groupBottom = top + Math.max(...bands[best].items.map((t) => t.h), 1) * 0.6;
  return { top, bottom, cols, groupBottom, left, right };
}

/**
 * アイテムの末尾に連なる記号。空白と、記号より後ろの半角数字（行アイテム型の賛成者数 `45`）は読み飛ばす。
 * 件名の `…動議` も記号で終わるが、議員の帯の外なので拾われない。
 */
export function trailingVoteSymbols(str: string): string[] {
  const out: string[] = [];
  let sawSymbol = false;
  for (const c of [...str].reverse()) {
    if (isVoteSymbol(c)) { out.unshift(c); sawSymbol = true; continue; }
    if (/[\s　]/.test(c)) continue;
    if (!sawSymbol && /[0-9]/.test(c)) continue;
    break;
  }
  return out;
}

/** 縦書きの列を上から結合（空白は 1 つに寄せる） */
const columnText = (chars: readonly Item[]): string => joinVertical([...chars]).replace(/[\s　]+/g, " ").trim();

/** 値が区間 [lo, hi) のどこに入るか。外なら undefined */
export function columnOf(cols: readonly number[], v: number): number | undefined {
  if (v < cols[0] || v >= cols[cols.length - 1]) return undefined;
  for (let i = 0; i + 1 < cols.length; i++) if (v >= cols[i] && v < cols[i + 1]) return i;
  return undefined;
}

/** 議員の列（氏名と会派）。会派は `readGroupCells` で取れたときだけ付き、取れなければ空（推定しない） */
export function readMembers(page: PageGeometry, band: NameBand): VotePdfMember[] {
  const groups = readGroupCells(page, band);
  const out: VotePdfMember[] = [];
  for (let c = 0; c + 1 < band.cols.length; c++) {
    const x0 = band.cols[c];
    const x1 = band.cols[c + 1];
    const nameText = columnText(page.items.filter((i) => isNameChar(i) && i.cx >= x0 && i.cx < x1 && i.cy >= band.bottom - 0.5 && i.cy <= band.top + 0.5));
    const mid = (x0 + x1) / 2;
    const group = groups.find((g) => mid > g.x0 && mid < g.x1)?.name ?? "";
    out.push({ nameText, group });
  }
  return out;
}

/**
 * 会派のセル（x の範囲と原文）。会派のラベルは覆う列の上に中央揃えで 1 つ置かれるだけで、
 * 幅は覆う列の幅ではない。境はラベルの上まで届く縦罫線で決める（議員の列の境は氏名帯の上までしか
 * 届かない）。取れなければ空配列。会派名は突き合わせに使わない。
 */
export function readGroupCells(page: PageGeometry, band: NameBand): { x0: number; x1: number; name: string }[] {
  const left = band.cols[0];
  const right = band.cols[band.cols.length - 1];
  const labels = withinXRange(page, left, right).items.filter((i) => i.cy > band.groupBottom);
  if (labels.length === 0) return [];
  const labelTop = Math.max(...labels.map((i) => i.cy));
  const xs = cluster(page.vlines.filter((l) => l.y1 > labelTop && l.y0 < band.groupBottom).map((l) => l.x))
    .filter((x) => x >= left - 2 && x <= right + 2);
  if (xs.length < 2) return [];
  const out: { x0: number; x1: number; name: string }[] = [];
  for (let g = 0; g + 1 < xs.length; g++) {
    // 会派名は複数アイテムに割れる（`"立憲民主・"` ＋ `"無所属の会"`）ので上の行から繋ぐ
    const name = page.items
      .filter((i) => i.cx > xs[g] && i.cx < xs[g + 1] && i.cy > band.groupBottom)
      .sort((a, b) => b.y - a.y || a.x - b.x)
      .map((i) => i.str)
      .join("")
      .replace(/[\s　]+/g, "");
    out.push({ x0: xs[g], x1: xs[g + 1], name });
  }
  return out;
}

/* ---------- 議案の行 ---------- */

/** 委員長報告の欄。請願・陳情・諮問の節だけ、件名の欄の右側が縦線で仕切られている */
export interface ReportColumn {
  /** 小見出しの行の y（文字の中心） */
  cy: number;
  /** 小見出しの文字の高さ */
  h: number;
  /** 件名との間の縦線の x */
  left: number;
  /** 賛否欄の側に書かれた賛否の対象の原文 */
  voteSubject: string;
}

/** 節の小見出しの行（`請願・陳情｜委員長報告｜委員長報告に対する賛否`）。議案ではないので、どの行にも配らない */
export function findReportHeading(page: PageGeometry, band: NameBand): ReportColumn | undefined {
  const label = page.items.find((i) => i.x < band.left && joinText([i]) === "委員長報告");
  if (!label) return undefined;
  const left = Math.max(...page.vlines.filter((l) => l.x < label.cx && l.y0 < label.cy && l.y1 > label.cy).map((l) => l.x));
  const heading = { cy: label.cy, h: label.h, left };
  return { ...heading, voteSubject: joinText(page.items.filter((i) => i.x > band.left && inHeading(heading, i))) };
}

const inHeading = (heading: Pick<ReportColumn, "cy" | "h">, it: Item): boolean => Math.abs(it.cy - heading.cy) < heading.h / 2;

/** 同じ縦線とみなす x の差。件名の欄の右に 1.8pt 離れた二重線が立つ本がある（313） */
const SAME_RULE = 3;

/**
 * 議案の行。行は罫線ではなく票の行（記号の帯）で決める。左の欄は議決月日の y を錨にして配る——
 * 議決月日は 1 議案に 1 アイテムだけ立ち、件名の折り返しで増えない。y の帯で切ると、
 * 番号より上に出る件名（275 第12号）や、票の無い `継続審査` の行が隣の議案に付く。
 * 議案等番号は錨にならない（276・287 では番号と件名が 1 アイテムに繋がる）。
 */
function readRows(page: PageGeometry, band: NameBand, pageNo: number, { heading, carried }: { heading?: ReportColumn; carried?: ReportColumn }): VotePdfRow[] {
  const voteRows = voteRowBands(withinXRange(page, band.left, band.right));
  if (voteRows.length === 0) return [];
  const isLeftCell = (i: Item): boolean => i.x + i.w <= band.left + 1 && !(heading && inHeading(heading, i));
  const bounds = leftColumnBounds(page, band, voteRows.map((b) => b.cy));
  if (!bounds) throw new Error(`page ${pageNo}: 左の欄（議案等番号〜議決結果）の罫線がそろわない`);
  const [, , dateLeft, methodLeft] = bounds;
  const anchors = [...new Set(page.items.filter((i) => i.cx >= dateLeft && i.cx < methodLeft && i.cy < band.bottom).map((i) => i.cy))].sort((a, b) => b - a);
  // 票の行ごとに、まだ使っていない錨のうちいちばん近いものを上から取る（1 つの錨を 2 行に付けない）。
  // 近くに錨が無い行は、その票の行の y を錨にする
  const used = new Set<number>();
  const rowAnchor = voteRows.map((b) => {
    let best: number | undefined;
    for (const y of anchors) {
      if (used.has(y)) continue;
      if (best === undefined || Math.abs(y - b.cy) < Math.abs(best - b.cy)) best = y;
    }
    if (best === undefined || Math.abs(best - b.cy) > Math.max(b.h, 1) * 3) return b.cy;
    used.add(best);
    return best;
  });
  // 左の欄の文字をいちばん近い錨に配る。行に付かなかった錨（票の無い議案）に近い文字は捨てる
  const allAnchors = [...new Set([...rowAnchor, ...anchors])];
  const rowItems: Item[][] = voteRows.map(() => []);
  for (const it of page.items) {
    if (!isLeftCell(it) || it.cy >= band.bottom) continue;
    const nearest = allAnchors.reduce((best, y) => (Math.abs(y - it.cy) < Math.abs(best - it.cy) ? y : best), allAnchors[0] ?? Infinity);
    const r = rowAnchor.indexOf(nearest);
    if (r >= 0) rowItems[r].push(it);
  }
  return voteRows.map((b, r) => ({
    page: pageNo,
    ...readLeftCells(rowItems[r], bounds, reportAt(page, b.cy, heading && b.cy < heading.cy ? heading : carried)),
    ...readCounts(page, b, band.right),
    cells: readVoteCells(b.items, band),
    provenance: { cellItems: b.items, leftYs: rowItems[r].map((i) => i.cy) },
  }));
}

/** 左の欄の境: 議案等番号・件名・議決月日・表決方法・議決結果の左端と、議決結果の右端 */
type LeftBounds = readonly [number: number, title: number, date: number, method: number, result: number, end: number];

/**
 * 左の欄の境界。線は左から [外枠, 番号の左, 件名の左, (件名の中の分割線), 議決月日の左, 表決方法の左, 議決結果の左, 議員の帯の左]。
 * 外枠は欄に数えず、左から 2・3 本目と右から 4 本を採る。
 */
export function leftColumnBounds(page: PageGeometry, band: NameBand, rowYs: readonly number[]): LeftBounds | undefined {
  const top = Math.max(...rowYs);
  const bottom = Math.min(...rowYs);
  const xs = cluster(page.vlines.filter((l) => l.y0 < top && l.y1 > bottom).map((l) => l.x), SAME_RULE).filter((x) => x <= band.left + 1);
  if (xs.length < 7) return undefined;
  const [date, method, result, end] = xs.slice(-4);
  return [xs[1], xs[2], date, method, result, end];
}

/** この行に委員長報告の欄があれば返す。欄の縦線は請願・陳情・諮問の行にだけ引かれている */
function reportAt(page: PageGeometry, cy: number, report: ReportColumn | undefined): ReportColumn | undefined {
  return report && page.vlines.some((l) => Math.abs(l.x - report.left) <= SAME_RULE && l.y0 < cy && l.y1 > cy) ? report : undefined;
}

type LeftCells = Pick<VotePdfRow, "number" | "title" | "committeeReport" | "voteSubject" | "dateText" | "method" | "result">;

/** 左の欄を境界で切る。委員長報告の欄がある行は、件名をその手前で切る */
function readLeftCells(items: readonly Item[], [number, title, date, method, result, end]: LeftBounds, report: ReportColumn | undefined): LeftCells {
  const text = (a: number, b: number) => joinText(items.filter((i) => i.cx >= a && i.cx < b));
  return {
    number: text(number, title),
    title: text(title, report?.left ?? date),
    ...(report ? { committeeReport: text(report.left, date), voteSubject: report.voteSubject } : {}),
    dateText: text(date, method),
    method: text(method, result),
    result: text(result, end),
  };
}

/**
 * 右端の 賛成者数／反対者数／表決者数。行アイテム型では賛成者数が記号アイテムの末尾にあるので先頭に足す
 * （原文がそこにある）。3 つ揃わなければ counts 無し。
 */
function readCounts(page: PageGeometry, b: { cy: number; h: number; items: readonly Item[] }, voteRight: number): { counts?: { yes: number; no: number; voting: number } } {
  const inItem = b.items.map((i) => i.str.trim().match(/(\d+)$/)?.[1]).filter((v): v is string => v !== undefined);
  const right = page.items
    .filter((i) => i.cx >= voteRight && Math.abs(i.cy - b.cy) <= Math.max(i.h, b.h, 1) * 0.5)
    .sort((a, b2) => a.x - b2.x)
    .map((i) => i.str.trim());
  const nums = [...inItem, ...right];
  if (nums.length !== 3 || !nums.every((t) => /^\d+$/.test(t))) return {};
  return { counts: { yes: Number(nums[0]), no: Number(nums[1]), voting: Number(nums[2]) } };
}

/**
 * この行の記号帯 → 議員ごとのセル。記号の総数が列の数と合わなければ全セル `不明`（押し込むと全員が別人の票になる）。
 * 記号 1 個のアイテムは実 `cx`、行アイテム型は `splitRowItem` で割る。1 列に 2 個入れば、その列は `不明`。
 */
export function readVoteCells(symItems: readonly Item[], band: NameBand): string[] {
  const cells: string[] = new Array(band.cols.length - 1).fill(UNKNOWN_CELL);
  const total = symItems.reduce((s, i) => s + trailingVoteSymbols(i.str).length, 0);
  if (total !== cells.length) return cells;
  for (const it of symItems) {
    const cs = trailingVoteSymbols(it.str);
    const marks = cs.length === 1 && isSingleGlyph(it.str) ? [{ cx: it.cx, ch: cs[0] }] : splitRowItem(it);
    for (const m of marks) {
      const c = columnOf(band.cols, m.cx);
      if (c !== undefined) cells[c] = cells[c] === UNKNOWN_CELL ? m.ch : UNKNOWN_CELL;
    }
  }
  return cells;
}

/**
 * 行アイテム（`"○ ○ … ○ 45"`）を記号ごとの x に割る。半角（ASCII）は全角の半分の送り幅として単位数を数え、
 * `w ÷ 単位数` を 1 単位とする。アイテム自身の文字列と `w` だけから決まる。
 * この実装の格子では等分でも 56 本 64,424 個の列が変わらない（等価。2026-09-13 実測）が、
 * 誤差の平均は半角モデルが小さい（0.077 対 0.103 セル）ので残す。
 */
export function splitRowItem(it: Item): { cx: number; ch: string }[] {
  const advance = (c: string): number => (c.codePointAt(0)! < 0x80 ? 0.5 : 1);
  const cs = [...it.str];
  const units = cs.reduce((s, c) => s + advance(c), 0);
  if (units === 0) return [];
  const u = it.w / units;
  const out: { cx: number; ch: string }[] = [];
  let pos = 0;
  for (const c of cs) {
    const adv = advance(c);
    if (isVoteSymbol(c)) out.push({ cx: it.x + (pos + adv / 2) * u, ch: c });
    pos += adv;
  }
  return out;
}

/** セルの原文 → 凡例の意味。凡例に無ければ `抽出不能`（例外にしない。#569） */
export function legendOf(raw: string, votes: Record<string, string>): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  return votes[legendKey(raw)] ?? UNKNOWN_LEGEND;
}
