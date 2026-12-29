import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readGlyphPages } from "../src/sources/local/kochi/glyphs.ts";
import { parseVotePdf, readRows, readTable, type VotePdf } from "../src/sources/local/gunma/votes-pdf.ts";

/** 期待値は、PDF を画像にして議員名の列と記号の列を目で見て書いた（2026-12-29） */
const FILES = ["600751", "621385", "631299", "657012", "680222", "684501", "718706", "722330"] as const;
type File = (typeof FILES)[number];
const parsed = new Map<File, VotePdf>();
for (const f of FILES) parsed.set(f, await parseVotePdf(readFileSync(new URL(`./fixtures/gunma/${f}.pdf`, import.meta.url))));
const read = (f: File): VotePdf => parsed.get(f)!;
/** `○` 以外の議員を「氏名=記号」で並べる */
const notYes = (pdf: VotePdf, title: string): string => {
  const row = pdf.rows.find((r) => r.number === title || r.title === title)!;
  return row.cells.flatMap((c, i) => (c === "○" ? [] : [`${pdf.members[i].nameText}=${c}`])).join(" ");
};

test("群馬: 表題から会期・種別・議決日、表から議員と採決の数を読む", () => {
  assert.deepEqual(FILES.map(read).map((p) => [p.year, p.round, p.sessionKind, p.kind, p.voted, p.chairNote, p.members.length, p.rows.length]), [
    [2023, 1, "臨時会", "知事提出議案", undefined, "安孫子哲", 50, 2],
    [2024, 1, "定例会", "委員会提出議案", { month: 3, day: 18 }, "安孫子哲", 49, 6],
    [2024, 2, "定例会", "知事提出議案", { month: 5, day: 24 }, "須藤和臣", 48, 2],
    [2025, 1, "定例会", "委員会提出議案", { month: 3, day: 19 }, "須藤和臣", 47, 2],
    [2025, 3, "定例会", "議員・委員会提出議案", { month: 10, day: 9 }, "井下泰伸", 46, 3],
    [2025, 3, "定例会", "知事提出議案", { month: 12, day: 12 }, "井下泰伸", 46, 30],
    [2026, 3, "定例会", "知事提出議案", { month: 10, day: 27 }, "金井康夫", 46, 22],
    [2026, 3, "定例会", "議員・委員会提出議案", { month: 12, day: 11 }, "金井康夫", 46, 5],
  ]);
});

test("群馬: 賛成以外の記号が、画像で見た議員に付く", () => {
  const cases: [File, string, string][] = [
    ["600751", "96", "安孫子哲=議 酒井宏明=× 大沢綾子=× 宮崎岳志=－"],
    ["621385", "議３", "安孫子哲=議"],
    ["631299", "123", "須藤和臣=議 大和勲=- 酒井宏明=× 大沢綾子=×"],
    ["631299", "124", "須藤和臣=議 川野辺達也=- 酒井宏明=× 大沢綾子=×"],
    ["657012", "議1", "金井康夫=- 須藤和臣=議"],
    ["684501", "160", "井下泰伸=議 酒井宏明=× 大沢綾子=× 相沢崇文=－"],
    ["718706", "令和7年度群馬県一般会計歳入歳出決算の認定について", "金井康夫=議 酒井宏明=× 大沢綾子=×"],
    ["722330", "議11", "金井康夫=議 相沢崇文=-"],
    ["722330", "議14", "金井康夫=議 酒井宏明=× 大沢綾子=× 相沢崇文=-"],
    ["722330", "議15", "金井康夫=議 酒井宏明=× 大沢綾子=× 宮崎岳志=× 相沢崇文=-"],
  ];
  for (const [file, number, want] of cases) assert.equal(notYes(read(file), number), want, `${file} ${number}`);
});

test("群馬: 見出しの無い続きのページは、前のページの議員に付く", () => {
  const pdf = read("684501");
  const second = pdf.rows.filter((r) => r.page === 2);
  assert.equal(second.length, 12);
  assert.deepEqual([second[0].number, second[0].title, second[0].result, second[0].counts], ["178", "群馬県公立学校職員の給与に関する条例等の一部を改正する条例", "可決", { voting: "44", yes: "42", no: "2" }]);
  assert.equal(notYes(pdf, "178"), "井下泰伸=議 酒井宏明=× 大沢綾子=× 相沢崇文=－");
});

test("群馬: ページの下端で終わり、下の横線が無い行も落とさない", async () => {
  const bytes = readFileSync(new URL("./fixtures/gunma/657002.pdf", import.meta.url));
  const { rows } = await parseVotePdf(bytes);
  assert.deepEqual(rows.map((r) => r.number), [...Array.from({ length: 64 }, (_, i) => String(i + 1)), "103"]);
  const last = rows.filter((r) => r.page === 2).at(-1)!;
  assert.deepEqual([last.number, last.title, last.result, last.counts], ["44", "ぐんまこどもビジョン2025の策定について", "可決", { voting: "45", yes: "45", no: "0" }]);
});

test("群馬: 表の行に入らない ○ × が残るなら止める", async () => {
  const [page] = await readGlyphPages(readFileSync(new URL("./fixtures/gunma/684501.pdf", import.meta.url)));
  const table = readTable(page, undefined, "page 1");
  assert.ok(readRows(page, table, 1).length > 0);
  assert.throws(() => readRows(page, { ...table, rowYs: table.rowYs.slice(0, -1) }, 1), /表の行に入らない記号/);
});

test("群馬: 続きのページの列か議員が前のページと違えば、氏名を当てずに止める", async () => {
  const [first, second] = await readGlyphPages(readFileSync(new URL("./fixtures/gunma/684501.pdf", import.meta.url)));
  const table = readTable(first, undefined, "page 1");
  assert.equal(readTable(second, table, "page 2").members, table.members);
  assert.throws(() => readTable(second, undefined, "page 2"), /page 2: 列の見出しが違う/);
  const moved = { ...table, xs: table.xs.map((x, i) => (i === 10 ? x + 5 : x)) };
  assert.throws(() => readTable(second, moved, "page 2"), /page 2: 列の見出しが違う/);
  assert.throws(() => readTable(second, { ...table, xs: table.xs.slice(1) }, "page 2"), /page 2: 列の見出しが違う/);
  assert.throws(() => readTable(first, { ...table, members: [...table.members].reverse() }, "page 2"), /議員の並びが前のページと違う/);
});

test("群馬: 番号の欄が無い決算は採決、記号の無いまとめの見出しは採決にしない", () => {
  const settlements = read("718706").rows.filter((r) => r.number === "");
  assert.equal(settlements.length, 19);
  assert.equal(settlements[1].title, "令和7年度群馬県母子父子寡婦福祉資金貸付金特別会計決算");
  assert.ok(!settlements.some((r) => /特別会計歳入歳出決算の認定について|公営企業会計決算の認定について/.test(r.title)));
});

test("群馬: 会派名。縦書きの括弧と、2 行に折り返した名前", () => {
  const groups = (f: File) => [...new Set(read(f).members.map((m) => m.group))];
  assert.deepEqual(groups("684501"), ["自由民主党", "つる舞う", "リベラル群馬", "公明党", "日本共産党", "群馬維新の会", "（無所属）"]);
  assert.deepEqual(groups("722330"), ["自由民主党", "つる舞う", "リベラル群馬", "公明党", "日本共産党", "無所属の会", "赤榛会", "真心"]);
});

test("群馬: 幅 0 の空白を件名に残さない", () => {
  assert.deepEqual(FILES.flatMap((f) => read(f).rows).filter((r) => /\u200b/.test(JSON.stringify(r))), []);
  assert.equal(read("680222").rows[0].title, "医療機関の経営改善及び医療・介護人材確保のための診療報酬・介護報酬等の再改定、財政支援の充実を求める意見書");
});
