import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { LocalRollCall } from "@seiji-kiroku/shared";
import type { HLine, Item } from "../src/sources/local/pdf-table.ts";
import { rowsInCell } from "../src/sources/local/shimane/ruled-rows.ts";
import { parseResultsPdf, parseVotePdf, type VotePdf } from "../src/sources/local/shimane/votes-pdf.ts";
import { parsePetitionResults } from "../src/sources/local/shimane/petitions.ts";
import { toLocalRollCalls } from "../src/sources/local/shimane/rollcalls.ts";
import { publishedMembers, publishedRollCalls } from "./published-data.ts";

/** 令和5年9月・11月、令和7年2月・5月の賛否 PDF。期待値は PDF を画像にして読んだもの。 */
const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/shimane/${name}`, import.meta.url));
const r0509 = await parseVotePdf(fixture("r0509_giketsu_kekka_giinnbetsu.pdf"));
const r0511 = await parseVotePdf(fixture("r0511_giinbetu_kekka.pdf"));
const r0702 = await parseVotePdf(fixture("r0702_giinbetu_kekka.pdf"));
const r0705 = await parseVotePdf(fixture("r0705rinji_giinbetu_kekka.pdf"));

/** ○ と議長を除いた、議員ごとの記号 */
const marked = (pdf: VotePdf, i: number): string[] =>
  pdf.rows[i].cells.flatMap((c, m) => (c === "○" || /^議[長⾧]$/.test(c) ? [] : [`${pdf.members[m]}${c}`]));
const rowOf = (pdf: VotePdf, number: string): number => {
  const i = pdf.rows.findIndex((r) => r.number.normalize("NFKC") === number);
  assert.ok(i >= 0, number);
  return i;
};

test("2025-05: 1 つのセルの 第80号 は 2 つの採決になり、番号の欄が空の 2 行も出る", () => {
  assert.deepEqual(
    r0705.rows.map((r, i) => [r.number, r.title, r.referredCommittees.join(), r.result, r.counts.yes, r.counts.no, marked(r0705, i).join()]),
    [
      ["", "常任委員の選任について", "ー", "決定", 34, 0, ""],
      ["", "議会運営委員の選任について", "ー", "決定", 34, 0, ""],
      ["第80号", "島根県監査委員選任の同意について", "ー", "同意", 33, 0, "吉野和彦除斥"],
      ["第80号", "島根県監査委員選任の同意について", "ー", "同意", 33, 0, "福井竜夫除斥"],
    ],
  );
  assert.deepEqual([r0705.members.length, r0705.unknownCells], [35, 0]);
});

test("2025-02: 件名がセルいっぱいの請願と、番号が 2 行書きの委員長報告を、隣の行と混ぜない", () => {
  assert.deepEqual([r0702.rows.length, r0702.members.length, r0702.unknownCells], [89, 36, 0]);
  const petition = r0702.rows[rowOf(r0702, "請願第21号")];
  assert.match(petition.title, /^昨年12月、前駐豪特命全権大使.+無効とされる決議を求めます。$/);
  assert.equal(petition.kind, "請願");
  assert.deepEqual(r0702.rows.filter((r) => r.kind === "委員長報告").map((r) => [r.number, r.title]), [
    ["所管事務の調査に関する常任委員長報告", "島根原子力発電所２号機の特定重大事故等対処施設等の設置に係る事前了解に関する調査結果報告（防災地域建設委員長）"],
    ["付託事件の調査に関する特別委員長報告", "地方創生、行財政改革の推進に関する調査（地方創生・行財政改革調査特別委員長）"],
    ["付託事件の調査に関する特別委員長報告", "中山間地域及び離島の振興に関する調査（中山間地域・離島振興特別委員長）"],
  ]);
  // 付託委員会の欄が空の行は、隣の行の委員会を引き継がない
  assert.deepEqual(r0702.rows.filter((r) => r.referredCommittees.length === 0).map((r) => r.number.normalize("NFKC")),
    [1, 2, 3, 4, 5, 6].map((n) => `議員提出第${n}号`));
});

test("2023-11: 番号が 3 行書きの委員長報告があっても、45 行の番号と欠席は 1 行ずつ決まる", () => {
  assert.deepEqual([r0511.rows.length, r0511.members.length, r0511.unknownCells], [45, 36, 0]);
  const report = r0511.rows.findIndex((r) => r.kind === "委員長報告");
  assert.equal(r0511.rows[report].number, "所管事務の調査に関する常任委員長報告");
  assert.ok(marked(r0511, report).includes("河内大輔－") || marked(r0511, report).includes("河内大輔−"), marked(r0511, report).join());
  assert.deepEqual(marked(r0511, rowOf(r0511, "議員提出第9号")).map((m) => m.slice(0, -1)), ["野津直嗣", "福田正明"]);
});

test("2023-09: 字が輪郭だけの本を読む。議員は 2023-11 と同じ 36 人、番号と結果は議決結果一覧と一致する", async () => {
  assert.deepEqual([r0509.rows.length, r0509.unknownCells], [30, 1]);
  assert.deepEqual(r0509.members, r0511.members);
  const results = await parseResultsPdf(fixture("r0509_giketsu_kekka.pdf"));
  const printed = new Map([...results].map(([n, r]) => [n.normalize("NFKC"), r.result]));
  const numbered = r0509.rows.filter((r) => r.kind !== "請願");
  assert.equal(numbered.length, 28);
  assert.deepEqual(numbered.filter((r) => printed.get(r.number.normalize("NFKC")) !== r.result).map((r) => r.number), []);
  assert.deepEqual(r0509.rows.flatMap((r, i) => (marked(r0509, i).length > 0 ? [[r.number.normalize("NFKC"), ...marked(r0509, i)]] : [])), [
    ["第90号", "生越俊一－"],
    ["第105号", "園山繁不明"], // 議長の結合セルが 1 行上で終わっていて、原本が空欄
    ["第112号", "大国陽介●", "尾村利成●"],
    ["議員提出第6号", "生越俊一－"],
    ["議員提出第7号", "成相安信●"],
    ["請願第4号", "岸道三●", "大国陽介●", "角智子●", "白石恵子●", "尾村利成●"],
    ["請願第5号", "成相安信●"],
  ]);
  assert.equal(r0509.rows[rowOf(r0509, "議員提出第6号")].title, "防災・減災、国土強靱化を含む地方の社会資本整備の推進を求める意見書");
  assert.match(r0509.rows[rowOf(r0509, "請願第5号")].title, /「当該意見書」.+言い募る論理性.+速やかな無効とする決議を求めます。$/);
});

/** 塗りつぶしの三角形 1 個だけのページ */
const TRIANGLE = "10 10 m 14 10 l 12 17 l h f";
const outlinedPdf = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R>>endobj\n" +
  `4 0 obj<</Length ${TRIANGLE.length}>>stream\n${TRIANGLE}\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF`, "latin1");

test("字の表に無い輪郭があれば、似た字を当てずに落とす", async () => {
  await assert.rejects(parseVotePdf(outlinedPdf), /字の輪郭 [0-9a-f]{12}.+outlined-glyphs\.json に無い/);
});

test("罫線に掛かった文字は、どちらの行にも入れずに落とす", () => {
  const hlines: HLine[] = [300, 200, 100].map((y) => ({ y, x0: 0, x1: 50 }));
  const at = (cy: number): Item => ({ str: "字", x: 10, y: cy, w: 10, h: 10, cx: 15, cy });
  assert.deepEqual(rowsInCell(hlines, at(210), [250, 150], 1), [250]);
  assert.throws(() => rowsInCell(hlines, at(200), [250, 150], 1), /is not inside a ruled row/);
  assert.throws(() => rowsInCell(hlines, at(200.5), [250, 150], 1), /is not inside a ruled row/);
});

/* ---------- 公表したデータ ---------- */

const published = publishedRollCalls("pref-32");
const inSession = (id: string) => published.filter((r) => r.sessionId === id);

test("本番 pref-32: 足した 4 会期は、同じ議決日なら欠席の議員も同じ（委員長報告の日付も合う）", () => {
  const absentByDate = (id: string): Record<string, string[]> => {
    const byDate: Record<string, string[]> = {};
    for (const r of inSession(id)) {
      const absent = r.votes.filter((v) => /^[－−ー]$/.test(v.value.raw)).map((v) => v.nameText).join();
      byDate[r.date] = [...new Set([...(byDate[r.date] ?? []), absent])];
    }
    return byDate;
  };
  assert.deepEqual(absentByDate("2023-09"), { "2023-09-26": ["生越俊一"], "2023-10-05": [""] });
  assert.deepEqual(absentByDate("2023-11"), { "2023-11-27": ["河内大輔"], "2023-12-12": ["野津直嗣,福田正明"], "2023-12-21": ["吉田雅紀"] });
  assert.deepEqual(absentByDate("2025-02"), { "2025-03-05": [""], "2025-03-13": ["五百川純寿"] });
  assert.deepEqual(absentByDate("2025-05-rinji"), { "2025-05-20": [""] });
});

const petitions = await parsePetitionResults(fixture("seigan_r5-r8.pdf"));

/** 公表した採決のうち、読み取りと変換が決める部分（会派と議員 id は、後の名簿の更新で変わりうる） */
const converted = (rcs: readonly LocalRollCall[]) =>
  Object.fromEntries(rcs.map(({ votes, ...rest }) => [rest.id, { ...rest, votes: votes.map((v) => [v.nameText, v.value]) }]));

test("本番 pref-32: 足した 4 会期 168 採決は、県の PDF を変換し直した結果と 1 件ずつ一致する", async () => {
  const books = [
    { id: "2023-09", pdf: r0509, results: "r0509_giketsu_kekka.pdf" },
    { id: "2023-11", pdf: r0511, results: "r0511_giketsukekka.pdf" },
    { id: "2025-02", pdf: r0702, results: "r0702_giketu_kekka.pdf" },
    { id: "2025-05-rinji", pdf: r0705, results: "r0705_giketu_kekka.pdf" },
  ];
  let checked = 0;
  for (const { id: sessionId, pdf, results } of books) {
    const rows = inSession(sessionId);
    const dates = { results: await parseResultsPdf(fixture(results)), petitions };
    const { rollCalls } = toLocalRollCalls([{ pdf, pdfUrl: rows[0].sourceUrl }], publishedMembers("pref-32"), { sessionId, sessionLabel: rows[0].sessionLabel }, dates);
    assert.deepEqual(converted(rollCalls), converted(rows));
    checked += rollCalls.length;
  }
  assert.equal(checked, 168);
  // 議案への賛否と読めないように書き分けてある
  assert.deepEqual(published.filter((r) => r.kind === "委員長報告").map((r) => `${r.date} ${r.voteSubject}`).sort(), [
    "2023-11-27 委員長報告に対する賛否",
    ...Array(3).fill("2025-03-13 委員長報告に対する賛否"),
  ]);
});
