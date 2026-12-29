import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toLocalRollCalls } from "../src/sources/local/tokushima/rollcalls.ts";
import { parseSessionIndex } from "../src/sources/local/tokushima/sessions.ts";
import { checkCellsAgainstLegend, mergeLegends, parseVotePdf, type VotePdf, type VotePdfRow } from "../src/sources/local/tokushima/votes-pdf.ts";

/**
 * 徳島の、いまの任期のうち令和5年5月〜令和7年6月（#1273）。
 * 読めなかった理由は 4 つ: 大きい字の凡例、1 行ぶんが 1 つの文字列になった賛否、凡例の書き落とし、「議案等審査結果」という表題。
 */
const read = (dir: string, f: string) => readFileSync(new URL(`./fixtures/${dir}/${f}`, import.meta.url));

const BOOKS = [
  { file: "843415.pdf", date: "2023-05-18", rows: 2 },
  { file: "849477.pdf", date: "2023-07-06", rows: 24 },
  { file: "858318.pdf", date: "2023-09-14", rows: 1 },
  { file: "861330.pdf", date: "2023-10-10", rows: 27 },
  { file: "895783.pdf", date: "2023-11-30", rows: 10 },
  { file: "899862.pdf", date: "2023-12-22", rows: 34 },
  { file: "907644.pdf", date: "2024-02-15", rows: 2 },
  { file: "912345.pdf", date: "2024-03-11", rows: 100 },
  { file: "931952.pdf", date: "2024-07-03", rows: 32 },
  { file: "945640.pdf", date: "2024-10-08", rows: 26 },
  { file: "951735.pdf", date: "2024-11-29", rows: 7 },
  { file: "955494.pdf", date: "2024-12-20", rows: 29 },
  { file: "975943.pdf", date: "2025-02-12", rows: 1, dir: "tokushima" },
  { file: "981169.pdf", date: "2025-03-10", rows: 98 },
  { file: "1012533.pdf", date: "2025-07-01", rows: 22, dir: "tokushima" },
];
const books: { file: string; pdf: VotePdf }[] = [];
for (const b of BOOKS) books.push({ file: b.file, pdf: await parseVotePdf(read(b.dir ?? "tokushima-term", b.file)) });

const book = (file: string): VotePdf => books.find((b) => b.file === file)!.pdf;
const rowsOf = (pdf: VotePdf): VotePdfRow[] => pdf.sections.flatMap((s) => s.rows);
const flat = (s: string): string => s.replace(/\s/g, "");
const holders = (r: VotePdfRow, glyph: string): string[] => r.cells.flatMap((c, i) => (c === glyph ? [flat(r.members[i].nameText)] : []));

test("#1273 15 本すべてが 1 セルも不明なく読める（415 採決・15,770 票）", () => {
  assert.deepEqual(
    books.map(({ file, pdf }) => ({ file, date: pdf.date, rows: rowsOf(pdf).length, members: pdf.members.length, unknown: pdf.unknownCells })),
    BOOKS.map(({ file, date, rows }) => ({ file, date, rows, members: 38, unknown: 0 })),
  );
  assert.equal(books.reduce((n, b) => n + rowsOf(b.pdf).length, 0), 415);
  assert.equal(books.reduce((n, b) => n + rowsOf(b.pdf).reduce((m, r) => m + r.cells.length, 0), 0), 15_770);
});

/** 議長の名は、同じ日の請願審査報告書の宛先（849494・899853・931963・955353・1001755.pdf）と、提出議案の宛先（912290・945645・980806.pdf）。 */
const SPEAKERS = [["2023-05-18", "岡田理絵"], ["2024-07-03", "元木章生"], ["2025-07-01", "須見一仁"]] as const;

test("#1273 「議」の列は、県のほかの文書が書く議長と一致する（415 / 415 件）", () => {
  for (const { file, pdf } of books) {
    const speaker = SPEAKERS.filter(([from]) => from <= pdf.date).at(-1)![1];
    for (const r of rowsOf(pdf)) assert.deepEqual(holders(r, "議"), [speaker], `${file} ${r.number} ${r.title}`);
  }
});

test("#1273 「除」は、件名に名前のある本人の列にある（監査委員の選任 6 件）", () => {
  const rows = books.flatMap(({ pdf }) => rowsOf(pdf)).filter((r) => r.cells.includes("除"));
  assert.equal(rows.length, 6);
  for (const r of rows) assert.deepEqual(holders(r, "除"), [flat(r.title).match(/（(.+)氏）$/)?.[1]], r.title);
});

test("#1273 起立の多数は、委員会審査結果と議決結果に矛盾しない（415 / 415 件）", () => {
  for (const { file, pdf } of books) {
    for (const r of rowsOf(pdf)) {
      const stood = r.cells.filter((c) => c === "○").length > r.cells.filter((c) => c === "●").length;
      const followed = /^[-－―]$/.test(r.committeeResult) ? r.result !== "否決" : r.result === r.committeeResult;
      assert.equal(stood, followed, `${file} ${r.number} ${r.title} ${r.committeeResult}→${r.result}`);
    }
  }
});

const convert = (file: string, year: number, month: number) =>
  toLocalRollCalls(book(file), [], { sessionId: "s", sessionLabel: "x", year, month, pdfUrl: "https://www.pref.tokushima.lg.jp/x.pdf" }).rollCalls;

test("#1273 その節の凡例に無い「退」「欠」「除」は、原文を残して意味を付けない", () => {
  const unexplained = (file: string, year: number, month: number) => {
    const count: Record<string, number> = {};
    for (const { value } of convert(file, year, month).flatMap((r) => r.votes)) {
      if (value.legend !== "抽出不能") continue;
      assert.equal(value.mapped, undefined);
      count[value.raw] = (count[value.raw] ?? 0) + 1;
    }
    return count;
  };
  assert.deepEqual(unexplained("1012533.pdf", 2025, 6), { "退": 5 });
  assert.deepEqual(unexplained("981169.pdf", 2025, 2), { "退": 7, "除": 2 });
  assert.deepEqual(unexplained("945640.pdf", 2024, 9), { "退": 6, "欠": 26 });
  // 凡例に書いてある本では、同じ記号に意味が付く
  assert.deepEqual(unexplained("955494.pdf", 2024, 11), {});
  // ほかの記号の書き落としは見たことが無いので、いまも例外
  assert.throws(() => checkCellsAgainstLegend(["×"], { "○": "a" }, "t"), /not in the legend/);
});

test("#1273 凡例の無い節（記名投票の動議など）は、同じ PDF のほかの節の凡例で読む", () => {
  const { sections } = book("899862.pdf");
  assert.deepEqual(sections.map((s) => [s.kind, s.rows.length]), [["知事提出議案", 27], ["議員提出議案", 5], ["動議（記名投票）", 1], ["請願", 1]]);
  const legend = { "○": "委員会審査結果又は議長宣告に起立（賛成）した者", "議": "議長", "欠": "欠席", "●": "委員会審査結果又は議長宣告に起立しなかった者" };
  for (const s of sections) assert.deepEqual(s.legend, legend, s.kind);
});

test("#1273 同じ PDF の凡例が食い違うか、1 つも無ければ、どちらかに決めず例外", () => {
  assert.deepEqual(mergeLegends([{ "○": "a" }, { "○": "a", "退": "b" }]), { "○": "a", "退": "b" });
  assert.throws(() => mergeLegends([{ "○": "a" }, { "○": "b" }]), /two meanings/);
  assert.throws(() => mergeLegends([]), /not found below any table/);
});

test("#1273 任期の最初は令和5年5月臨時会。その前の令和5年2月とは 11 人が去り 13 人が入る（一般選挙）", async () => {
  const index = parseSessionIndex(read("tokushima-term", "year-r05.html").toString("utf-8"), "https://www.pref.tokushima.lg.jp/gikai/honkaigi/gaiyou/r05/");
  assert.deepEqual(index.sessions.map((s) => s.sessionId), ["2023-11", "2023-09", "2023-06", "2023-05", "2023-02"]);
  const names = (pdf: VotePdf) => pdf.members.map((m) => flat(m.nameText)).sort();
  const before = names(await parseVotePdf(read("tokushima-term", "830146.pdf")));
  const after = names(book("843415.pdf"));
  assert.deepEqual([before.filter((n) => !after.includes(n)).length, after.filter((n) => !before.includes(n)).length], [11, 13]);
  // 令和7年6月まで顔ぶれは 1 人も動かない
  for (const { file, pdf } of books) assert.deepEqual(names(pdf), after, file);
});
