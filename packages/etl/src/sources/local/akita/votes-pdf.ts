import { joinVertical, readPages, type Item, type PageGeometry } from "../pdf-table.ts";
import { legendKey } from "../glyph-variants.ts";

/**
 * 秋田県議会「各議員の表決状況」PDF の表復元（Issue #759）。1 本会議日に 1 本。
 *
 * レイアウト（A3 横。`/Rotate 90` の本がある）: 上に見出し・凡例・会派帯・氏名帯、その下に議案の行。
 * 行の左は 議案等番号｜件名｜議決月日｜表決方法｜議決結果｜表決者数｜賛成者数｜反対者数、右は議員 1 人 1 列。
 *
 * #753 が 154 本で測った罠を、そのまま設計にしている:
 * - 列は罫線でも氏名でもなく、票の行の記号の x から作る（罫線は間引かれ、氏名は本ごとに形が違う）。
 *   列は等間隔ではない（右端の小会派で広がる）ので、境界は隣り合う中心の中点にする。
 * - 議員の帯の外（左の列見出し・議案名）に `議` が立つ。数は合うので素朴な検算では見えない。
 *   票の行の「等間隔に連なるいちばん長い部分」だけを票にする（`voteRowCore`）。
 * - 結合アイテム（`"○ ○ … 議 ○"`）と 1 文字アイテムが同じ行に混ざり、y が 0〜7.68pt ずれる。
 *   アイテムを 1 文字ずつに割ってから x で置く（`splitRowItem`）。
 * - 見出しは同じ文字列が断片に割れて 4 回描かれる本がある。繋がず、完結した形のアイテムを探す。
 *
 * 推定しない（#569）: 数が合わない行は丸ごと `不明`、凡例に無い記号は例外にせず `抽出不能`。
 */
export const UNKNOWN_CELL = "不明";
export const UNKNOWN_LEGEND = "抽出不能";

/**
 * 表決の記号。#753 が 154 本の本文セルで数えた 7 種そのもの。
 *
 * `ー`(U+30FC) は入れない。凡例 B は「議場に不在」を `ー` と書くが、本文セルに票として 1 個も出ず、
 * 入れると議案名の長音（`エネルギー` など 268 個 / 73 本）が票に化ける。将来 `ー` が票として出たら
 * その行は記号の個数が合わずに `不明` に落ちる（別人の票にはならない）。
 * `退` `副` `白` も凡例にも本文セルにも無いので入れない。
 */
const VOTE_SYMBOLS = new Set([..."○×議欠棄除－"]);
export const isVoteSymbol = (c: string): boolean => VOTE_SYMBOLS.has(c);

/**
 * 本文セルの `-`(U+002D)。凡例 A の `－`(U+FF0D)＝「議場に不在」を半角で打った本がある
 * （`081218.pdf` の議案第180号・第181号。表決者数 39 ＝ 41 − 議長 − この 1 人）。
 * `VOTE_SYMBOLS` には入れない: 議案名や数の欄の `-` まで票の候補になる。両隣が票のときだけ `voteRows` が拾う。
 */
const HALF_DASH = "-";

/** 異体字セレクタ（SVS U+FE00–FE0F / IVS U+E0100–E01EF）。`name-match.ts` の `localNameKey` と同じ範囲 */
const VARIATION_SELECTORS = /[︀-️\u{E0100}-\u{E01EF}]/gu;

/** 異体字セレクタを除いて 1 文字か（`櫛`+U+E0101 を 2 文字と数えない。青森 #749） */
export const isSingleGlyph = (str: string): boolean => [...str.replace(VARIATION_SELECTORS, "")].length === 1;

export interface VotePdfLegend {
  /** セルの記号 → 凡例の意味（「○」→「賛成」）。凡例の無い PDF では空 */
  votes: Record<string, string>;
  /** 表決方法の凡例（「簡易」→「簡易表決（異議の有無を諮る）」）。原文のまま */
  methods: Record<string, string>;
  /** 会派の略称 → 正式名（「自民」→「自由民主党」）。会派帯は略称しか出ない */
  groups: Record<string, string>;
  /** 凡例にあるが表決の記号として扱わない項目（`ー`＝「議場に不在」）。捨てずに `meta.json` から見えるようにする */
  ignoredMarks: Record<string, string>;
  /** 凡例の原文（全項目） */
  notes: string[];
}

export interface VotePdfMember {
  /** 縦書きの氏名を上から並べたもの（「加 賀 屋 千 鶴 子」。空きは半角空白 1 つ） */
  nameText: string;
  /** 会派帯の原文（略称「自民」。読めなければ空。空は「無所属」ではない） */
  group: string;
}

export interface VotePdfRow {
  page: number;
  /** 議案等番号の欄の原文（「議案第184号」「認定第１号」。空の行もある） */
  number: string;
  /** 件名の欄の原文（折り返しを繋いだもの） */
  title: string;
  /** 議決月日の欄の原文（「12月22日」）。ISO には直さない（年は見出しから補う） */
  dateText: string;
  /** 表決方法の欄の原文（「起立」「簡易」「投票」） */
  method: string;
  /** 議決結果の欄の原文（「原案可決」「同意」「認定」） */
  result: string;
  /** 表決者数・賛成者数・反対者数（数が 3 つ読めたときだけ） */
  counts?: { yes: number; no: number; voting: number };
  /** members と同じ順。置けなかったセルは UNKNOWN_CELL */
  cells: string[];
}

export interface VotePdf {
  /** 見出しの原文（「平成２９年第２回定例会（１２月２２日）」） */
  headingText: string;
  /** 見出しから読めた年・回次・会期の種別（無い本がある） */
  year?: number;
  round?: number;
  kind?: string;
  legend: VotePdfLegend;
  members: VotePdfMember[];
  rows: VotePdfRow[];
  unknownCells: number;
  pages: number;
  /** `/Rotate 90` を打ち消したページ数 */
  rotatedPages: number;
}

/**
 * 凡例の記号の項目。`「○」：賛成`（古い形）と `○ ： 賛成`（新しい形、38 本）の両方がある。
 * 鍵は 1 文字なので、会派（`自民：…`）や表決方法（`簡易：…`）の凡例はここに当たらない。
 */
const LEGEND_VOTE = /^(?:「(.)」|(.))\s*[：:]\s*(.+)$/;
/** 凡例の項目「簡易：簡易表決（異議の有無を諮る）」「自民：自由民主党」 */
const LEGEND_PLAIN = /^([^：:「」]{1,10})\s*[：:]\s*(.+)$/;
/** 表決方法の凡例の略称（これだけを `methods` に入れ、会派と混ぜない） */
const METHOD_KEYS = new Set(["簡易", "起立", "投票"]);
/** 見出し。回次も `（M月D日）` も無い形がある（`平成２３年６月定例会`）。議決日は本文の議決月日の列から取る */
const HEADING = /^(令和|平成|昭和)\s*([０-９0-9]+|元)年\s*(?:第\s*([０-９0-9]+)\s*回\s*)?(定例会|臨時会|[０-９0-9]+月定例会|[０-９0-9]+月臨時会)/;
/** 議決月日。隣の欄と 1 アイテムに同居する本がある（`12月22日 簡易`）ので「含む」で探す。行に 1 つだけ */
const DATE_IN = /([０-９0-9]{1,2})月([０-９0-9]{1,2})日/;
/**
 * 議案等番号。種別の語は本ごとに揺れるので `第N号` の形を見る。前に付く漢字は 8 文字まで拾う
 * （`知事提出認定第２号`。最短一致ではないので 6 では足りない）。当たらなければ番号は空。
 */
const NUMBER_CELL = /(?:議案|認定|承認|報告|請願|陳情|発議|意見書案|決議案|同意|諮問|人事案件|[一-鿿]{0,8})第[０-９0-9]{1,4}号/;

/** `/Rotate 90` のページを表示どおりの向きに直す。青森と同じ 1 つの実装を使う（180 / 270 は例外） */
export { unrotate } from "../aomori/votes-pdf.ts";
import { unrotate } from "../aomori/votes-pdf.ts";

export async function parseVotePdf(bytes: Buffer): Promise<VotePdf> {
  const raw = await readPages(bytes);
  if (raw.length === 0) throw new Error("PDF has no pages");
  if (raw.every((p) => p.items.length === 0)) throw new Error("PDF has no text layer (image PDF)");
  const pages = raw.map(unrotate);
  const head = parseHeading(pages);
  const legend = parseLegend(pages);
  let members: VotePdfMember[] | undefined;
  const rows: VotePdfRow[] = [];
  for (let p = 0; p < pages.length; p++) {
    const mc = findMemberColumns(pages[p]);
    // 票の行が無いページ（本文がページ番号だけ）は飛ばす
    if (!mc) continue;
    const pageMembers = readMembers(pages[p], mc);
    // 議員の並びは最初のページから取る。列の数が食い違えば別の並びで読まない
    if (!members) members = pageMembers;
    else if (members.length !== pageMembers.length) throw new Error(`page ${p + 1}: member columns ${pageMembers.length} !== ${members.length}`);
    rows.push(...readRows(pages[p], mc, p + 1));
  }
  if (!members || members.length === 0) throw new Error("no member columns found");
  if (rows.length === 0) throw new Error("no rows found");
  const unknownCells = rows.reduce((sum, row) => sum + row.cells.filter((c) => c === UNKNOWN_CELL).length, 0);
  return { ...head, legend, members, rows, unknownCells, pages: pages.length, rotatedPages: raw.filter((p) => p.rotate !== 0).length };
}

/**
 * ページ上端の見出し。断片に割れて重なる本があるので繋がず、完結した形に当たるアイテムを 1 つ探す。
 * 上端の帯だけを見るので、議案名の和暦（`平成２９年度…`）は拾わない。当たらなければ帯の原文だけを返す。
 */
export function parseHeading(pages: readonly PageGeometry[]): { headingText: string; year?: number; round?: number; kind?: string } {
  const page = pages[0];
  if (page.items.length === 0) throw new Error("page 1 has no items");
  const top = Math.max(...page.items.map((i) => i.cy));
  const band = page.items.filter((i) => i.cy >= top - Math.max(i.h, 1) * 3).sort((a, b) => b.cy - a.cy || a.cx - b.cx);
  for (const it of band) {
    const m = it.str.trim().replace(/[\s　]+/g, "").match(HEADING);
    if (!m) continue;
    const n = m[2] === "元" ? 1 : Number(m[2].normalize("NFKC"));
    const year = m[1] === "令和" ? 2018 + n : m[1] === "平成" ? 1988 + n : 1925 + n;
    return {
      headingText: it.str.trim(),
      year,
      ...(m[3] !== undefined ? { round: Number(m[3].normalize("NFKC")) } : {}),
      kind: m[4],
    };
  }
  return { headingText: band.map((i) => i.str.trim()).join(" ").trim() };
}

/**
 * 凡例。4 通りあるので PDF ごとに読む。凡例 D の `「－」：棄権又は議場に不在` も原文のまま入れ、
 * どちらかに決めない（#569）。凡例はページごとに繰り返すので、同じ意味の再登場は通し、違う意味なら例外。
 */
export function parseLegend(pages: readonly PageGeometry[]): VotePdfLegend {
  const votes: Record<string, string> = {};
  const methods: Record<string, string> = {};
  const groups: Record<string, string> = {};
  const ignoredMarks: Record<string, string> = {};
  const notes: string[] = [];
  const note = (text: string): void => {
    if (!notes.includes(text)) notes.push(text);
  };
  for (const page of pages) {
    for (const it of page.items) {
      const text = it.str.trim().replace(/[\s　]+/g, "");
      const v = text.match(LEGEND_VOTE);
      if (v) {
        const key = v[1] ?? v[2];
        const meaning = v[3].trim();
        if (meaning === "") continue;
        if (isVoteSymbol(key)) {
          if (key in votes && votes[key] !== meaning) throw new Error(`legend key ${key} appears twice with different meanings (${votes[key]} / ${meaning})`);
          votes[key] = meaning;
          note(text);
          continue;
        }
        // 表決の記号でない 1 文字の鍵は、`ー：議場に不在`（ignoredMarks）か `鳳：鳳` のような
        // 1 文字の会派名。会派は略称と正式名が同じことがあり、記号の凡例にはそれが無い
        if (v[1] !== undefined || key !== meaning) {
          if (key in ignoredMarks && ignoredMarks[key] !== meaning) throw new Error(`ignored mark ${key} appears twice with different meanings (${ignoredMarks[key]} / ${meaning})`);
          ignoredMarks[key] = meaning;
          note(text);
          continue;
        }
      }
      const p = text.match(LEGEND_PLAIN);
      if (!p) continue;
      const key = p[1].trim();
      const meaning = p[2].trim();
      if (key === "" || meaning === "") continue;
      const into = METHOD_KEYS.has(key) ? methods : groups;
      // 2 会派が 1 アイテムに同居する本がある（`つなぐ会：次の世代につなぐ会 ／ 共産：日本共産党`）
      if (!METHOD_KEYS.has(key) && /[／/]/.test(meaning)) {
        for (const part of text.split(/[／/]/)) {
          const q = part.trim().match(LEGEND_PLAIN);
          if (!q) continue;
          const k = q[1].trim();
          const m2 = q[2].trim();
          if (k === "" || m2 === "") continue;
          if (k in groups && groups[k] !== m2) throw new Error(`group legend ${k} appears twice (${groups[k]} / ${m2})`);
          groups[k] = m2;
        }
        note(text);
        continue;
      }
      if (key in into && into[key] !== meaning) throw new Error(`legend ${key} appears twice with different meanings (${into[key]} / ${meaning})`);
      into[key] = meaning;
      note(text);
    }
  }
  return { votes, methods, groups, ignoredMarks, notes };
}

/** 票の行 1 本。記号の中心の並び（結合アイテムは割ってある）。左端の stray な `議` も入っている */
export interface VoteRow {
  cy: number;
  h: number;
  /** cx の昇順。記号の中心の x と原文 */
  marks: { cx: number; ch: string }[];
}

/**
 * ページの票の行（記号の帯）。上から順に返す。
 *
 * y の許容は 1.0×h。結合アイテムは同じ行の単独アイテムと最大 7.68pt ずれる一方、行の間隔は最小 4.92pt で
 * 重なりうる。重なったときは記号が 2 行ぶん集まって個数が合わず、その行は `不明` に落ちる（混ぜて出すより落とす）。
 * 記号が 20 個未満の帯は行にしない（列見出しや議案名の中の `議`）。
 */
export function voteRows(page: PageGeometry): VoteRow[] {
  const sym = page.items.filter((i) => countVoteSymbols(i.str) > 0);
  const bands: { cy: number; h: number; items: Item[] }[] = [];
  for (const it of [...sym].sort((a, b) => b.cy - a.cy)) {
    const last = bands[bands.length - 1];
    if (last && Math.abs(last.cy - it.cy) <= Math.max(it.h, last.h, 1) * 1.0) { last.items.push(it); continue; }
    bands.push({ cy: it.cy, h: it.h, items: [it] });
  }
  const out: VoteRow[] = [];
  for (const b of bands) {
    const marks: { cx: number; ch: string }[] = [];
    for (const it of b.items) {
      if (countVoteSymbols(it.str) === 1 && isSingleGlyph(it.str.trim())) marks.push({ cx: it.cx, ch: it.str.trim() });
      else marks.push(...splitRowItem(it));
    }
    if (marks.length < 20) continue;
    const dashes = page.items.filter((i) => i.str.trim() === HALF_DASH && Math.abs(i.cy - b.cy) <= Math.max(b.h, 1) * 0.5);
    out.push({ cy: b.cy, h: b.h, marks: withInnerDashes(marks.sort((a, c) => a.cx - c.cx), dashes) });
  }
  return out;
}

/** 隣り合う記号の間隔の中央値（＝列の幅）。`marks` は cx の昇順で 2 個以上 */
const columnStep = (marks: readonly { cx: number }[]): number => {
  const gaps = marks.slice(1).map((m, k) => m.cx - marks[k].cx).sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)];
};
/** この間隔までは隣の列（`voteRowCore` の docblock） */
const NEIGHBOR = 1.9;

/**
 * 票の並びの内側にある `-` を記号に足す。左右どちらに辿っても隣の列づたいに票へ着くものだけを採る。
 * 端の `-` は議員の列か左の数の欄か見分けられないので採らない（その行は `不明` に落ちる）。
 */
function withInnerDashes(marks: { cx: number; ch: string }[], dashes: readonly Item[]): { cx: number; ch: string }[] {
  if (dashes.length === 0) return marks;
  const reach = columnStep(marks) * NEIGHBOR;
  const all = [...marks, ...dashes.map((d) => ({ cx: d.cx, ch: HALF_DASH }))].sort((a, b) => a.cx - b.cx);
  const reachesVote = (from: number, dir: 1 | -1): boolean => {
    for (let k = from; ; k += dir) {
      const next = all[k + dir];
      if (!next || Math.abs(next.cx - all[k].cx) > reach) return false;
      if (next.ch !== HALF_DASH) return true;
    }
  };
  return all.filter((m, k) => m.ch !== HALF_DASH || (reachesVote(k, -1) && reachesVote(k, 1)));
}

/**
 * 行の「芯」＝ 等間隔に連なっているいちばん長い部分。議員の帯の外に立つ stray な `議` をここで落とす
 * （#753: 除かないと 3,930 行中 3,863 行が落ち、しかも数は合うので見えない）。
 *
 * 単位は間隔の中央値。許容 1.9 倍は、右端の小会派で列が 1.33 倍に広がるのを含み、7 倍以上離れた帯の外は
 * 含まない幅として選んだ（1.5 だと 38 行落ちる。2.5 / 3.5 は等価）。
 *
 * 前提: `marks` は cx の昇順（隣り合う差を列の間隔として読む）。破れた入力を止めているのは
 * `readVoteCells` の `columnOf` の検算である（#1002）。
 */
export function voteRowCore(marks: readonly { cx: number; ch: string }[]): { cx: number; ch: string }[] {
  if (marks.length < 3) return [...marks];
  const xs = marks.map((m) => m.cx);
  const gaps = xs.slice(1).map((v, k) => v - xs[k]);
  const step = columnStep(marks);
  if (!(step > 0)) return [...marks];
  let bestStart = 0, bestLen = 1, start = 0, len = 1;
  for (let k = 0; k < gaps.length; k++) {
    if (gaps[k] <= step * NEIGHBOR) len++;
    else { if (len > bestLen) { bestLen = len; bestStart = start; } start = k + 1; len = 1; }
  }
  if (len > bestLen) { bestLen = len; bestStart = start; }
  return marks.slice(bestStart, bestStart + bestLen);
}

/**
 * 議員の列。氏名からではなく票の行から作る（氏名から作ると 154 本中 43 本しか記号の個数と合わなかった）。
 *
 * 確かめているのは「記号の個数が行どうしで揃う」ことだけで、k 番目の記号が k 番目の議員のものかは見ていない。
 * 列が丸ごと欠けると氏名がずれ、それは名簿との突き合わせ（`unmatched.json` が膨れる）で見える。
 */
export interface MemberColumns {
  /** 議員の列の境界（議員数 + 1 本）。等間隔を仮定しない */
  cols: number[];
  /** 議員の数（＝ `cols.length - 1`） */
  n: number;
  /** 票の行が張る x の範囲 */
  left: number;
  right: number;
  /** 芯の個数が `n` の票の行 */
  rows: VoteRow[];
  /** 芯の個数が `n` にならなかった票の行（丸ごと `不明` にする） */
  oddRows: VoteRow[];
}

/**
 * ページの議員の列。芯の個数の最頻値（同数なら大きいほう）を議員の数とし、その個数の行の記号の x の平均を
 * 列の中心にする（割った結合アイテムの x は推定を含むので、全行で平均して薄める）。
 */
export function findMemberColumns(page: PageGeometry): MemberColumns | undefined {
  const all = voteRows(page);
  if (all.length === 0) return undefined;
  const cores = all.map((r) => ({ ...r, marks: voteRowCore(r.marks) }));
  const hist = new Map<number, number>();
  for (const r of cores) hist.set(r.marks.length, (hist.get(r.marks.length) ?? 0) + 1);
  const n = [...hist.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  if (n < 20) return undefined; // 議員の列は 40〜46。20 未満は表ではない
  const rows = cores.filter((r) => r.marks.length === n);
  const oddRows = cores.filter((r) => r.marks.length !== n);
  const centers: number[] = [];
  for (let c = 0; c < n; c++) centers.push(rows.reduce((sum, r) => sum + r.marks[c].cx, 0) / rows.length);
  const cols: number[] = [centers[0] - (centers[1] - centers[0]) / 2];
  for (let i = 1; i < centers.length; i++) cols.push((centers[i - 1] + centers[i]) / 2);
  cols.push(centers[n - 1] + (centers[n - 1] - centers[n - 2]) / 2);
  return { cols, n, left: cols[0], right: cols[n], rows, oddRows };
}

/**
 * 議員の列のアイテムか（氏名・会派の略称の候補）。氏名は 2 通りで入る:
 * A. 縦書き 1 文字 1 アイテム（134 本）、B. 縦に積んだ文字が 1 アイテム（20 本。`w` は 1 文字ぶんで `h` が伸びる）。
 * B を `[...str].length === 1` で弾くと議員が見つからない。横書き（`w > h`）と凡例の項目（`／` を含む）は弾く。
 */
export function isNameItem(it: Item): boolean {
  const s = it.str.replace(VARIATION_SELECTORS, "").replace(/[\s　]/g, "");
  if (s === "") return false;
  if (isLegendItem(it.str)) return false;
  if ([...s].some((c) => isVoteSymbol(c) || /[0-9０-９]/.test(c))) return false;
  if (isSingleGlyph(it.str)) return true;
  if (it.w <= 0 || it.h <= it.w * 1.2) return false;
  const n = [...s].length;
  if (n < 2) return false;
  const per = it.h / n;
  return per > it.w * 0.6 && per < it.w * 1.8;
}

/**
 * 議員（氏名と会派の略称）を `findMemberColumns` の列に落とす。氏名が落ちた列は空のまま（埋めない。#569）。
 *
 * 氏名と会派の境: 姓は下揃えなので、アイテムの下端でまとめた帯のうちいちばん多くの列が埋まる帯を姓の帯とする
 * （上端や y の境界 1 本で切ると、B の形で長い姓が会派に落ちる）。姓の帯に属するものとそれより下が氏名。
 * 会派は姓の帯の上端から 3 文字ぶんまで（それより上の列見出し `賛否欄` や作成日を混ぜない）。
 * 会派は覆う列の幅を持たないので、その 1 列にだけ付けて隣に広げない。略称のまま残す（`legend.groups` で引ける）。
 */
export function readMembers(page: PageGeometry, mc: MemberColumns): VotePdfMember[] {
  // 候補 = いちばん上の票の行より上、かつ議員の列の x の中
  const topRowY = Math.max(...mc.rows.map((r) => r.cy), ...mc.oddRows.map((r) => r.cy), -Infinity);
  const cands = page.items.filter((i) => isNameItem(i) && i.cx >= mc.left && i.cx < mc.right && i.cy > topRowY);
  const empty = (): VotePdfMember[] => new Array(mc.n).fill(0).map(() => ({ nameText: "", group: "" }));
  if (cands.length === 0) return empty();

  const bands: { bottom: number; cols: Set<number> }[] = [];
  for (const it of [...cands].sort((a, b) => b.y - a.y)) {
    const c = columnOf(mc.cols, it.cx);
    if (c === undefined) continue;
    const last = bands[bands.length - 1];
    if (last && Math.abs(last.bottom - it.y) <= Math.max(it.w, 1) * 0.6) { last.cols.add(c); continue; }
    bands.push({ bottom: it.y, cols: new Set([c]) });
  }
  if (bands.length === 0) return empty();
  let nameBottom = bands[0].bottom;
  let bestN = 0;
  for (const b of bands) if (b.cols.size > bestN) { bestN = b.cols.size; nameBottom = b.bottom; }
  const glyph0 = Math.max(...cands.map((i) => i.w), 1);
  const inNameBand = (it: Item): boolean => Math.abs(it.y - nameBottom) <= glyph0 * 0.6;
  const nameCeiling = Math.max(...cands.filter(inNameBand).map((i) => i.y + i.h));
  const names = cands.filter((i) => inNameBand(i) || i.y + i.h <= nameBottom + glyph0 * 0.6);
  const labels = page.items.filter((i) => i.cx >= mc.left && i.cx < mc.right && !inNameBand(i) && i.y >= nameBottom && i.y + i.h > nameBottom + glyph0 * 0.6 && i.y <= nameCeiling + glyph0 * 3 && !isLegendItem(i.str));
  const out: VotePdfMember[] = [];
  for (let c = 0; c < mc.n; c++) {
    const x0 = mc.cols[c];
    const x1 = mc.cols[c + 1];
    const nameText = joinVertical(names.filter((i) => i.cx >= x0 && i.cx < x1)).replace(/[\s　]+/g, " ").trim();
    const group = labels.filter((i) => i.cx >= x0 && i.cx < x1).sort((a, b) => b.y - a.y).map((i) => i.str).join("").replace(/[\s　]+/g, "");
    out.push({ nameText, group });
  }
  return out;
}

/** 文字を上の行から順に、行の中は左から結合（空白は除く）。 */
const joinText = (chars: readonly Item[]): string =>
  [...chars].sort((a, b) => b.y - a.y || a.x - b.x).map((c) => c.str).join("").replace(/[\s　]+/g, "");

/**
 * 左の欄のアイテムを錨に配るときの距離の上限（行の高さの倍数。#829）。
 * 上限が無いとページ下端のページ番号が行に入り、`counts` が捏造されるか落ちる。実測で本物の最大は 1.884
 * （縦書きの `知事提出`）、ページ番号の最小は 3.000。その間に実測のアイテムが無いので真ん中の 2.5 を採る。
 * 錨の選び方の上限（3 倍）とは別の値で、同じ 3 にするとちょうど 3.000 のページ番号が通る。
 */
const ROW_ITEM_MAX_ROWS = 2.5;

/**
 * 議案の行。票の行 1 本 ＝ 議案 1 件。左の欄は議決月日の欄の y を錨にして配る
 * （議決月日は 1 議案に 1 アイテムで、件名が何行に折り返しても増えない。番号は件名と繋がる本があり錨にならない）。
 */
function readRows(page: PageGeometry, mc: MemberColumns, pageNo: number): VotePdfRow[] {
  const rows = [...mc.rows, ...mc.oddRows].sort((a, b) => b.cy - a.cy);
  if (rows.length === 0) return [];
  // 氏名帯の下端（これより上は氏名・会派・凡例・見出し）
  const bandBottom = rows[0].cy + Math.max(rows[0].h, 1);
  const anchors = [...new Set(
    page.items
      .filter((i) => i.x + i.w <= mc.left + 1 && i.cy < bandBottom && DATE_IN.test(i.str))
      .map((i) => i.cy),
  )].sort((a, b) => b - a);
  // 1 つの錨を 2 つの票の行に付けない（付けると隣の行が 2 議案ぶんを持つ）
  const used = new Set<number>();
  const rowAnchor = rows.map((b) => {
    let best: number | undefined;
    for (const y of anchors) {
      if (used.has(y)) continue;
      if (best === undefined || Math.abs(y - b.cy) < Math.abs(best - b.cy)) best = y;
    }
    if (best === undefined || Math.abs(best - b.cy) > Math.max(b.h, 1) * 3) return b.cy;
    used.add(best);
    return best;
  });
  const allAnchors = [...new Set([...rowAnchor, ...anchors])];
  const rowItems: Item[][] = rows.map(() => []);
  for (const it of page.items) {
    if (it.x + it.w > mc.left + 1) continue; // 議員の帯の中は票
    if (it.cy >= bandBottom) continue; // 氏名帯より上（見出し・凡例・列見出し）
    const nearest = allAnchors.reduce((bestY, y) => (Math.abs(y - it.cy) < Math.abs(bestY - it.cy) ? y : bestY), allAnchors[0] ?? Infinity);
    const r = rowAnchor.indexOf(nearest);
    if (r < 0) continue;
    if (Math.abs(it.cy - nearest) > Math.max(rows[r].h, 1) * ROW_ITEM_MAX_ROWS) continue;
    rowItems[r].push(it);
  }
  return rows.map((row, r) => ({ page: pageNo, ...readLeftCells(rowItems[r]), cells: readVoteCells(row, mc) }));
}

/**
 * 左の欄を読む。欄の境で切らず、議決月日のアイテムを錨にして左右に分ける（番号と件名の境がアイテムの途中に
 * ある本がある: `議案第` `1` `号 令和５年度…`）。左が番号＋件名、右が 表決方法 → 議決結果 → 数。
 *
 * 数は右側の数字がちょうど 3 つのときだけ `counts` にする。古い本は反対者数の欄を空にすることがあり、
 * 「空欄 = 0」と読むと 154 本で 180 行が嘘になる（反対 32 人を 0 人にする行がある。#901）。
 * 原文に無い数は作らない。議決月日が無い行は全欄を空にする（`rollcalls.ts` が採決にしない）。
 */
function readLeftCells(items: readonly Item[]): { number: string; title: string; dateText: string; method: string; result: string; counts?: { yes: number; no: number; voting: number } } {
  const empty = { number: "", title: "", dateText: "", method: "", result: "" };
  const sorted = [...items].sort((a, b) => a.x - b.x);
  const dateIdx = sorted.findIndex((i) => DATE_IN.test(i.str));
  if (dateIdx < 0) return empty;
  const dateItem = sorted[dateIdx].str;
  const dm = dateItem.match(DATE_IN)!;
  const dateText = dm[0];
  // 番号と件名は x で分ける。件名が 2 行に折り返すと番号の行がその間に来るので、y で繋いではいけない
  const leftItems = sorted.slice(0, dateIdx);
  // 日付と同じアイテムの中で日付より前の部分（`議案第 1 号 … 12月22日` が 1 アイテムの本）
  const inDateBefore = dateItem.slice(0, dm.index!).replace(/[\s　]+/g, "");
  // 左から繋いでいき、`第N号` の形になった所で切る（`議案第` `78` `号` に割れる本、通し番号が先に来る本がある）
  let numberEnd = -1;
  let acc = "";
  for (let k = 0; k < leftItems.length; k++) {
    acc += leftItems[k].str.replace(/[\s　]+/g, "");
    if (NUMBER_CELL.test(acc)) { numberEnd = k; break; }
  }
  const numMatch = numberEnd >= 0 ? acc.match(NUMBER_CELL) : null;
  // 通し番号（`34議案第78号` の `34`）は番号ではない。`第N号` の部分だけを採る。
  // 縦書きの `知事提出` は行の境をまたぎ、`事提出認定第２号` になる行がある（`知` が落ちる。直していない）
  const number = numMatch ? numMatch[0] : "";
  // 番号と件名が 1 アイテムに同居する本では、番号の後ろを件名に回す
  const afterNumberInItem = numMatch ? acc.slice(numMatch.index! + numMatch[0].length) : "";
  const titleItems = numberEnd >= 0 ? leftItems.slice(numberEnd + 1) : leftItems;
  const fallbackTitle = (numberEnd >= 0 ? afterNumberInItem : "") + joinText(titleItems) + inDateBefore;
  // 日付と同じアイテムの中で日付より後ろの部分も右に足す（`12月22日 簡易`）
  const afterDate = dateItem.slice(dm.index! + dm[0].length).trim();
  const rightTexts = [...(afterDate !== "" ? [afterDate] : []), ...sorted.slice(dateIdx + 1).map((i) => i.str.trim())];
  const method = rightTexts.length > 0 ? rightTexts[0].replace(/[\s　]+/g, "") : "";
  const restText = rightTexts.slice(1).join(" ");
  // 議決結果は数字より前（`原案可決 40 40` が 1 アイテムの本がある）
  const result = restText.replace(/[\s　]*[0-9０-９]+.*$/, "").replace(/[\s　]+/g, "");
  const nums = restText.normalize("NFKC").match(/\d+/g) ?? [];
  const counts = nums.length === 3 ? { voting: Number(nums[0]), yes: Number(nums[1]), no: Number(nums[2]) } : undefined;
  return { number, title: fallbackTitle, dateText, method, result, ...(counts ? { counts } : {}) };
}

/**
 * この行の記号 → 議員ごとのセル。芯の記号の個数が議員の数と一致しなければ全セル `不明`
 * （押し込むと、ずれた 1 列ぶん全員が別人の票になる。#689）。一致した行は k 番目の記号を k 番目の列に入れる。
 *
 * `columnOf` の検算は正しい入力では 1 度も効かないが、`marks` の並びの前提が破れた入力を止める唯一の守りである
 * （#1002: 外すと 44,600 試行中 1,181 行 / 6,742 セルが別人の票になる。`vote-order-independence.test.ts` の M10）。
 */
export function readVoteCells(row: VoteRow, mc: MemberColumns): string[] {
  const cells: string[] = new Array(mc.n).fill(UNKNOWN_CELL);
  const core = voteRowCore(row.marks);
  if (core.length !== mc.n) return cells; // 数が合わない＝置かない（推定しない）
  for (let k = 0; k < mc.n; k++) {
    if (columnOf(mc.cols, core[k].cx) !== k) return new Array(mc.n).fill(UNKNOWN_CELL);
    cells[k] = core[k].ch;
  }
  return cells;
}

/** 値が区間 [lo, hi) のどこに入るか（`bandIndex` と違い境界を落とさない）。外なら undefined。 */
export function columnOf(cols: readonly number[], v: number): number | undefined {
  if (v < cols[0] || v >= cols[cols.length - 1]) return undefined;
  for (let i = 0; i + 1 < cols.length; i++) if (v >= cols[i] && v < cols[i + 1]) return i;
  return undefined;
}

/** アイテムに入っている表決記号の個数。凡例のアイテムは 0 個。 */
export const countVoteSymbols = (str: string): number => (isLegendItem(str) ? 0 : [...str].filter(isVoteSymbol).length);

/**
 * 凡例の項目のアイテムか。凡例は議員の帯と同じ x に入るので、除かないと票の行や氏名として数えられる。
 * 本文の票のセルには `：` も `「」` も `／` も入らない。
 */
export const isLegendItem = (str: string): boolean => /[：:「」／]/.test(str);

/**
 * 結合アイテム（`"○ ○ … ○ 議 ○ … ○"`）を記号ごとの x に割る。アイテム自身の文字列と `w` だけから決まる
 * （氏名の x を使わないので循環しない）。半角（ASCII）は全角の半分の送り幅として `w` を割る。
 * 実測のずれは最大 0.153 セル（等分だと 0.245）。どちらも半セルに届かず現フィクスチャでは等価だが、
 * 列が狭くなったとき先に破綻するのは等分のほうなので半角モデルを残す。
 */
export function splitRowItem(it: Item): { cx: number; ch: string }[] {
  const cs = [...it.str];
  const isHalf = (c: string): boolean => c.codePointAt(0)! < 0x80;
  let units = 0;
  for (const c of cs) units += isHalf(c) ? 0.5 : 1;
  if (units === 0) return [];
  const u = it.w / units;
  const out: { cx: number; ch: string }[] = [];
  let pos = 0;
  for (const c of cs) {
    const adv = isHalf(c) ? 0.5 : 1;
    if (isVoteSymbol(c)) out.push({ cx: it.x + (pos + adv / 2) * u, ch: c });
    pos += adv;
  }
  return out;
}

/**
 * セルの原文 → 凡例の意味。凡例に無ければ `抽出不能`（例外にしない＝読めた票は残す。#569）。
 * `-` → `－` は秋田の中だけで寄せる（共有の表に足せない理由は `glyph-variants.ts`。宮城と同じ形）。
 */
export function legendOf(raw: string, votes: Record<string, string>): string {
  if (raw === UNKNOWN_CELL) return UNKNOWN_LEGEND;
  return votes[raw === HALF_DASH ? "－" : legendKey(raw)] ?? UNKNOWN_LEGEND;
}
