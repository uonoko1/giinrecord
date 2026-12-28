import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRoster } from "../src/sources/local/nara/roster.ts";
import { soleDecisionDate } from "../src/sources/local/nara/results-pdf.ts";
import { toLocalRollCalls } from "../src/sources/local/nara/rollcalls.ts";
import { parseVotePdf, type MonthDay, type VotePdf, type VotePdfRow } from "../src/sources/local/nara/votes-pdf.ts";

/**
 * 奈良の、いまの任期のうち令和5年6月〜令和7年6月（#1273）。
 * 読めなかった理由は PDF ごとに違う: 太い罫線、凡例と違う横線、番号の無い議案、続きのページの空の種別、見出しに無い議決日。
 */
const read = (f: string) => readFileSync(new URL(`./fixtures/nara-term/${f}`, import.meta.url));

const BOOKS: { file: string; date: string; rows: number; members: number; decided?: MonthDay }[] = [
  { file: "13377_20250702_giinbetsu_hyoketsu.pdf", date: "2025-07-02", rows: 37, members: 40 },
  { file: "13378_20250325_giinbetsu_hyoketsu.pdf", date: "2025-03-25", rows: 93, members: 40 },
  { file: "13379_20241216_giinbetsu_hyoketsu.pdf", date: "2024-12-16", rows: 36, members: 41 },
  { file: "13380_20241023_giinbetsu_hyoketsu.pdf", date: "2024-10-23", rows: 5, members: 41 },
  { file: "13380_20241008_giinbetsu_hyoketsu.pdf", date: "2024-10-08", rows: 28, members: 42 },
  { file: "13381_20240703_giinbetsu_hyoketsu.pdf", date: "2024-07-03", rows: 43, members: 42 },
  { file: "13381_20240626_giinbetsu_hyoketsu.pdf", date: "2024-06-26", rows: 1, members: 42 },
  { file: "13382_r060325giinbetsuhyoketsu.pdf", date: "2024-03-25", rows: 92, members: 43, decided: { month: 3, day: 25 } },
  { file: "13383_r051215giinbetsuhyoketsu.pdf", date: "2023-12-15", rows: 24, members: 43, decided: { month: 12, day: 15 } },
  { file: "13384_r051020giinbetsuhyoketsu.pdf", date: "2023-10-20", rows: 9, members: 43 },
  { file: "13384_r051006giinbetsuhyoketsu.pdf", date: "2023-10-06", rows: 18, members: 43, decided: { month: 10, day: 6 } },
  { file: "13385_r050704giinbetsuhyoketsu.pdf", date: "2023-07-04", rows: 39, members: 43, decided: { month: 7, day: 4 } },
];

const books: { file: string; pdf: VotePdf }[] = [];
for (const b of BOOKS) books.push({ file: b.file, pdf: await parseVotePdf(read(b.file), b.decided && (async () => b.decided!)) });
const book = (date: string): VotePdf => books.find((b) => b.pdf.date === date)!.pdf;
const count = (r: VotePdfRow, glyph: string): number => r.cells.filter((c) => c === glyph).length;
const flat = (s: string): string => s.replace(/[\u{E0100}-\u{E01EF}]/gu, "");
const NUMBERLESS = /^－?$/;

test("#1273 12 本すべてが 1 セルも不明なく読める（425 採決）", () => {
  assert.deepEqual(books.map(({ file, pdf }) => ({ file, date: pdf.date, rows: pdf.rows.length, members: pdf.members.length })),
    BOOKS.map(({ decided: _, ...b }) => b));
  assert.equal(books.reduce((n, b) => n + b.pdf.rows.length, 0), 425);
  assert.equal(books.reduce((n, b) => n + b.pdf.unknownCells, 0), 0);
});

/** 県の「歴代正副議長一覧」（https://www.pref.nara.lg.jp/documents/13374/r080702ichiran.pdf ）の就任日。 */
const SPEAKERS = [["2023-05-24", "岩田国夫"], ["2024-07-03", "中野雅史"], ["2025-07-02", "田中惟允"]] as const;

test("#1273 「議」の列は、県が公表する歴代議長と一致する", () => {
  const exceptions: string[] = [];
  for (const { pdf } of books) {
    const terms = SPEAKERS.filter(([from]) => from <= pdf.date);
    const [from, current] = terms.at(-1)!;
    for (const r of pdf.rows) {
      const names = r.cells.flatMap((c, i) => (c === "議" ? [flat(pdf.members[i].nameText)] : []));
      // 交代の当日は、選出前の議案を前の議長が執る
      const usual = from === pdf.date ? terms.at(-2)![1] : current;
      if (names.length === 1 && names[0] === usual) continue;
      exceptions.push(`${pdf.date} ${r.number} ${names.join() || "議長も表決"}`);
      assert.ok(names.length === 0 || names[0] === current, exceptions.at(-1));
    }
  }
  assert.deepEqual(exceptions, [
    "2025-07-02 議第71号 田中惟允", "2024-07-03 議第78号 中野雅史", "2024-07-03 議第79号 中野雅史",
    // 再議は出席議員の 3 分の 2 以上が要る特別多数議決で、議長も表決に加わる
    "2024-03-25 議第120号 議長も表決", "2024-03-25 議第121号 議長も表決",
  ]);
});

test("#1273 賛成と反対の数は、PDF の議決結果と矛盾しない（425 / 425 件）", () => {
  for (const { pdf } of books) {
    for (const r of pdf.rows) {
      const yes = count(r, "○");
      const no = count(r, "×");
      const label = `${pdf.date} ${r.number} ${r.result} ${yes}-${no}`;
      if (r.result.includes("廃案")) assert.ok(yes < ((yes + no) * 2) / 3, label);
      else if (/否決|不認定/.test(r.result)) assert.ok(yes < no, label);
      else assert.ok(yes > no, label);
    }
  }
});

test("#1273 セルの「－」「-」は凡例の「―」（不在）として引き、原文は残す", () => {
  const roster = parseRoster(readFileSync(new URL("./fixtures/nara/52534.html", import.meta.url), "utf-8")).members;
  const convert = (date: string, sessionLabel: string) =>
    toLocalRollCalls([{ pdf: book(date), pdfUrl: "https://www.pref.nara.lg.jp/x.pdf" }], roster, { sessionId: "s", sessionLabel }).rollCalls;
  const dashes = [...convert("2025-07-02", "令和7年6月定例会"), ...convert("2024-10-08", "令和6年9月定例会")]
    .flatMap((r) => r.votes).filter((v) => /[-－]/.test(v.value.raw)).map((v) => v.value);
  assert.deepEqual([...new Set(dashes.map((v) => v.raw))].sort(), ["-", "－"]);
  assert.deepEqual([...new Set(dashes.map((v) => `${v.legend}/${v.mapped}`))], ["不在（除斥、欠席及び表決を棄権した場合を除く）/投票なし"]);
});

test("#1273 番号の無い議案は、種別ごとの通し番号で id を作る", () => {
  const numberless = books.flatMap(({ pdf }) => pdf.rows.filter((r) => NUMBERLESS.test(r.number)).map((r) => [pdf.date, r.number, r.title]));
  assert.deepEqual(numberless, [
    ["2025-03-25", "", "令和７年度奈良県一般会計予算に対する修正案"],
    ["2024-12-16", "", "令和６年度奈良県一般会計補正予算（第４号）に対する修正案"],
    ["2024-10-08", "－", "議第80号令和６年度奈良県一般会計補正予算（第２号）に対する附帯決議（案）"],
    ["2024-03-25", "", "令和６年度奈良県一般会計予算に対する修正案"],
  ]);
  const { rollCalls } = toLocalRollCalls([{ pdf: book("2024-12-16"), pdfUrl: "https://www.pref.nara.lg.jp/x.pdf" }], [], { sessionId: "2024-12", sessionLabel: "令和6年12月定例会" });
  assert.ok(rollCalls.some((r) => r.id === "pref-29-2024-12-20241216-議員提出議案-無番号1"));
});

test("#1273 種別は、続きのページで空でも前のページを引き継ぎ、2 列の縦書きは右の列から読む", () => {
  const second = book("2024-12-16").rows.filter((r) => r.page === 2);
  assert.deepEqual(second.map((r) => [r.number, r.kind]), [["報第32号", "知事提出議案"], ["", "議員提出議案"], ["第3号", "請願"], ["第4号", "請願"]]);
  assert.deepEqual([...new Set(books.flatMap((b) => b.pdf.rows.map((r) => r.kind)))].sort(), ["意見書", "知事提出議案", "議員提出議案", "請願"].sort());
});

test("#1273 種別を読み違えたまま公開した 1 件は、種別を正しても id（URL）を変えない", async () => {
  const pdf = await parseVotePdf(read("26052_20261023_giinbetsu_hyoketsu.pdf"));
  const { rollCalls } = toLocalRollCalls([{ pdf, pdfUrl: "https://www.pref.nara.lg.jp/x.pdf" }], [], { sessionId: "2026-09", sessionLabel: "令和8年9月定例会" });
  const r = rollCalls.find((x) => x.number === "議第87号")!;
  assert.deepEqual([r.id, r.kind], ["pref-29-2026-09-20261023-議議案員提出-議第87号", "議員提出議案"]);
});

test("#1273 議決日は、見出しに無く、ほかからも取れなければ例外。議決結果の一覧が 1 日だけのときに限り使う", async () => {
  await assert.rejects(() => parseVotePdf(read("13385_r050704giinbetsuhyoketsu.pdf")), /議決日 is neither in the heading nor given/);
  assert.deepEqual(await soleDecisionDate(read("13385_20230704giketsukekka.pdf")), { month: 7, day: 4 });
  assert.deepEqual(await soleDecisionDate(read("13383_20231215giketsukekka.pdf")), { month: 12, day: 15 });
  await assert.rejects(() => soleDecisionDate(read("13384_20231020giketsukekka.pdf")), /expected one 議決月日, got 2/);
});

test("#1273 任期の最初は令和5年6月。その前の令和5年2月とは 17 人が去り 19 人が入れ替わる（一般選挙）", async () => {
  const names = (pdf: VotePdf) => new Set(pdf.members.map((m) => flat(m.nameText)));
  const before = names(await parseVotePdf(read("13387_r050316giinbetsuhyoketsu.pdf"), async () => ({ month: 3, day: 16 })));
  const after = names(book("2023-07-04"));
  assert.deepEqual([[...before].filter((n) => !after.has(n)).length, [...after].filter((n) => !before.has(n)).length], [17, 19]);
  // 任期の中では、去った 3 人のほかに顔ぶれは動かない
  const latest = names(book("2025-07-02"));
  assert.deepEqual([...after].filter((n) => !latest.has(n)).sort(), ["原山大亮", "清水勉", "福田倫也"].sort());
  assert.deepEqual([...latest].filter((n) => !after.has(n)), []);
});
