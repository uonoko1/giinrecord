import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Item } from "../src/sources/local/pdf-table.ts";
import { missingGlyphs, parseLegend, parseVotePdf, readSeats, type Grid, type VotePdf } from "../src/sources/local/oita/votes-pdf.ts";

/** 期待値は、PDF を画像にして議員名の列と記号の列を目で見て書いた（2026-12-29）。 */
const FILES = ["2187591", "2192940", "2223458", "2237734", "2256895", "2271846", "2283350"] as const;
type File = (typeof FILES)[number];
const parsed = new Map<string, VotePdf>();
const read = async (name: File): Promise<VotePdf> => {
  const hit = parsed.get(name) ?? await parseVotePdf(readFileSync(new URL(`./fixtures/oita/${name}.pdf`, import.meta.url)));
  parsed.set(name, hit);
  return hit;
};
const item = (str: string, cx: number, cy: number): Item => ({ str, x: cx - 1, y: cy - 1, w: 2, h: 2, cx, cy });
const rowsOf = (pdf: VotePdf, number: string) => pdf.rows.filter((r) => r.number === number);
/** `○` 以外の議員を「氏名=記号」で並べる */
const notYes = (pdf: VotePdf, number: string, nth = 0): string =>
  rowsOf(pdf, number)[nth].cells.flatMap((c, i) => (c === "○" ? [] : [`${pdf.members[i].nameText.replaceAll(" ", "")}=${c}`])).join(" ");

test("大分: 会期・議員の数・採決の数", async () => {
  const seen = [];
  for (const f of FILES) {
    const p = await read(f);
    seen.push([p.year, p.round, p.kind, p.members.length, p.rows.length, p.unknownCells]);
  }
  assert.deepEqual(seen, [
    [2023, 1, "臨時会", 43, 3, 0],
    [2023, 2, "定例会", 43, 18, 0],
    [2024, 3, "定例会", 43, 22, 0],
    [2025, 1, "定例会", 43, 52, 0],
    [2025, 4, "定例会", 43, 25, 0],
    [2026, 2, "定例会", 42, 26, 0],
    [2026, 4, "定例会", 42, 20, 0],
  ]);
});

test("大分: 賛成以外の記号が、画像で見た議員に付く", async () => {
  const cases: [File, string, number, string][] = [
    ["2187591", "第５２号議案", 0, "古手川正治=除 元俊博=議"],
    ["2187591", "第５２号議案", 1, "元俊博=議 村哲彦=除"],
    ["2192940", "第６５号議案", 0, "元俊博=議 二ノ宮健治=欠 猿渡久子=× 堤栄三=欠"],
    ["2192940", "議員提出第９号議案", 0, "元俊博=議 二ノ宮健治=欠 堤栄三=欠 三浦由紀=×"],
    ["2223458", "第77号議案", 0, "嶋幸一=議 元俊博=欠 猿渡久子=× 堤栄三=×"],
    ["2237734", "第57号議案", 0, "太田正美=除 後藤慎太郎=欠 嶋幸一=議"],
    ["2237734", "第57号議案", 1, "後藤慎太郎=欠 嶋幸一=議 二ノ宮健治=除"],
    ["2256895", "第116号議案", 0, "井上明夫=除 嶋幸一=議"],
    ["2256895", "第125号議案", 0, "嶋幸一=議 猿渡久子=× 堤栄三=× 三浦由紀=×"],
    ["2271846", "議員提出第２号議案", 0, "木付親次=欠 嶋幸一=議 御手洗朋宏=× 福崎智幸=× 吉村尚久=× 若山雅敏=× 成迫健児=× 高橋肇=× 木田昇=× 二ノ宮健治=× 守永信幸=× 原田孝司=× 玉田輝義=× 猿渡久子=× 堤栄三=×"],
    ["2283350", "第109号議案", 0, "嶋幸一=議 猿渡久子=× 堤栄三=× 三浦由紀=×"],
  ];
  for (const [file, number, nth, want] of cases) assert.equal(notYes(await read(file), number, nth), want, `${file} ${number}`);
});

test("大分: 行の左側（番号・件名・議決月日・人数・結果）", async () => {
  const { cells: _, ...rest } = rowsOf(await read("2223458"), "議員提出第１５号議案")[0];
  assert.deepEqual(rest, {
    page: 2, number: "議員提出第１５号議案", title: "こどもたちに豊かな学びを保障するため教員の長時間労働是正を求める意見書", dateText: "9月24日", result: "否決",
    counts: { present: "42", voting: "41", yes: "19", no: "22" },
  });
  // 番号と件名が 1 つの文字列になっている行
  assert.equal(rowsOf(await read("2192940"), "第５５号議案")[0].title, "工事請負契約の締結について");
  // 縦に折り返した結果
  assert.equal(rowsOf(await read("2283350"), "請願18")[0].result, "不採択");
});

test("大分: 件名の中で字が落ちたところは 〓 にする。詰めると別の名前になる", async () => {
  assert.deepEqual(rowsOf(await read("2187591"), "第５２号議案").map((r) => r.title),
    ["監査委員の選任について（古手川正治氏）", "監査委員の選任について（〓村哲彦氏）"]);
  const marked = [];
  for (const f of FILES) marked.push(...(await read(f)).rows.filter((r) => r.title.includes("〓")));
  assert.equal(marked.length, 1, "ほかの 165 行には付かない");
  // 1 行が 2 つの文字列に分かれていても、隙間が無ければ字は落ちていない
  assert.deepEqual(missingGlyphs([item("条例の", 1, 5), item("一部改正", 3, 5)]), []);
});

test("大分: 会派名。令和5年第1回臨時会は 11 人の欄が空", async () => {
  const groups = async (f: File) => {
    const n: Record<string, number> = {};
    for (const m of (await read(f)).members) n[m.group] = (n[m.group] ?? 0) + 1;
    return n;
  };
  const small = { "公明党": 3, "日本共産党": 2, "志士の会": 1, "無所属の会": 1, "日本維新の会": 1 };
  assert.deepEqual(await groups("2187591"), { "自由民主党": 24, "": 11, ...small });
  assert.deepEqual(await groups("2192940"), { "自由民主党": 24, "県民クラブ": 11, ...small });
  assert.deepEqual(await groups("2283350"), { "自由民主党": 23, "県民クラブ": 11, ...small });
});

test("大分: 欠員の列（氏名も記号も無い）は飛ばし、記号だけの列は止める", () => {
  // 左の 9 列は幅 10、議員 3 列も幅 10。会派は 3 列で 1 つ
  const xs = Array.from({ length: 13 }, (_, i) => i * 10);
  const grid: Grid = { xs, groupXs: [90, 120], heads: [100, 80, 70, 40], rowYs: [40, 20] };
  const named = [item("会", 105, 90), item("甲", 95, 60), item("乙", 95, 50), item("丙", 115, 60), item("○", 95, 30), item("×", 115, 30)];
  assert.deepEqual(readSeats(named, grid, "page 1").map((s) => [s.nameText.replaceAll(" ", ""), s.group, s.column]), [["甲乙", "会", 9], ["丙", "会", 11]]);
  assert.throws(() => readSeats([...named, item("○", 105, 30)], grid, "page 1"), /記号があるのに氏名が無い/);
});

test("大分: 2 ページ目の議員の並びが 1 ページ目と違えば止める", async (t) => {
  const bytes = readFileSync(new URL("./fixtures/oita/2283350.pdf", import.meta.url));
  const task = getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  interface Page { pageNumber: number; getTextContent(...args: unknown[]): Promise<{ items: { transform: number[] }[] }> }
  const proto = Object.getPrototypeOf(await (await task.promise).getPage(1)) as Page;
  await task.destroy();
  const original = proto.getTextContent;
  // 2 ページ目だけ、議席 1（志村 学）と議席 2（御手洗 吉生）の氏名の列を入れ替える
  const [seat1X, seatWidth, namesBottom, namesTop] = [322.56, 11.76, 452, 501];
  let swapped = 0;
  t.mock.method(proto, "getTextContent", async function (this: Page, ...args: unknown[]) {
    const content = await original.apply(this, args);
    if (this.pageNumber !== 2) return content;
    const items = content.items.map((it) => {
      const [a, b, c, d, x, y] = it.transform;
      const seat = Math.floor((x - seat1X) / seatWidth);
      if (y < namesBottom || y > namesTop || (seat !== 0 && seat !== 1)) return it;
      swapped++;
      return { ...it, transform: [a, b, c, d, x + (seat === 0 ? seatWidth : -seatWidth), y] };
    });
    return { ...content, items };
  });
  await assert.rejects(parseVotePdf(bytes), /page 2: 議員の並びが 1 ページ目と違う/);
  assert.equal(swapped, 8, "入れ替えた文字（志村学 3 ＋ 御手洗吉生 5）");
});

test("大分: 凡例に書かれた意味だけを読む", async () => {
  assert.deepEqual((await read("2283350")).legend, { "○": "賛成", "×": "反対", "除": "除斥", "欠": "議場に不在", "議": "議長" });
  assert.throws(() => parseLegend([item("議案等賛否一覧表", 0, 0)]), /凡例/);
});
