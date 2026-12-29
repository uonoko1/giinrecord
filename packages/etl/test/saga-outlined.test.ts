import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readPages } from "../src/sources/local/pdf-table.ts";
import { parseVotePdf, type VotePdf } from "../src/sources/local/saga/votes-pdf.ts";
import { publishedMeta, publishedRollCalls } from "./published-data.ts";

/** 字が輪郭だけで描かれた本。期待値は PDF を画像にして読んだもの。 */
const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/saga/${name}`, import.meta.url));
const R6_11 = "3_110680_339492_up_4hrpc4lp.pdf";
const R7_06 = "3_114143_360206_up_8onm36yv.pdf";
const R7_11 = "3_116193_376118_up_7bc8glqj.pdf";
const [r6_11, r7_06, r7_11] = await Promise.all([R6_11, R7_06, R7_11].map((f) => parseVotePdf(fixture(f))));

const names = (pdf: VotePdf, i: number, symbol: string): string =>
  pdf.rowMembers[i].flatMap((m, k) => (pdf.rows[i].cells[k] === symbol ? [m.nameText] : [])).join(" ");
/** 賛成でない票のある行: 番号・結果・公表の賛成／反対／退席・多数でない側の議員 */
const contested = (pdf: VotePdf): string[][] => pdf.rows.flatMap((r, i) => {
  const [yes, no, left] = ["○", "×", "△"].map((s) => names(pdf, i, s));
  if (!no && !left) return [];
  const minority = no.length > yes.length ? `○ ${yes}` : no ? `× ${no}` : `△ ${left}`;
  return [[r.number, r.result, `${r.counts.yes}/${r.counts.no}/${r.counts.withdrew}`, minority]];
});
const SIX = "酒井幸盛 野田勝人 徳光清孝 江口善紀 藤崎輝樹 下田寛";

test("3 本とも、文字は 1 つも入っていない", async () => {
  for (const f of [R6_11, R7_06, R7_11]) assert.equal((await readPages(fixture(f))).flatMap((p) => p.items).length, 0, f);
});

test("行数・議員数・議決日・議長と、賛成でない票のある行", () => {
  const shape = (pdf: VotePdf) => [pdf.headingText, pdf.rows.length, pdf.members.length, pdf.unknownCells,
    [...new Set(pdf.rows.map((r) => `${r.month}/${r.day}`))].join(), [...new Set(pdf.rows.map((_, i) => names(pdf, i, "議")))].join()];
  assert.deepEqual(shape(r6_11), ["令和６年１１月定例会 議案採決結果一覧表", 36, 37, 0, "12/17", "大場芳博"]);
  assert.deepEqual(shape(r7_06), ["令和７年６月定例会 議案採決結果一覧表", 21, 37, 0, "7/2", "宮原真一"]);
  assert.deepEqual(shape(r7_11), ["令和７年１１月定例会 議案採決結果一覧表", 42, 37, 0, "12/16", "宮原真一"]);
  assert.deepEqual(contested(r7_06), [
    ["甲第35号議案", "可決", "35/1/0", "× 武藤明美"],
    ["乙第40号議案", "可決", "35/1/0", "× 武藤明美"],
    ["意第７号意見書案", "否決", "7/29/0", `○ ${SIX} 武藤明美`],
  ]);
  assert.deepEqual(contested(r6_11), [
    ["甲第43号議案", "可決", "35/1/0", "× 武藤明美"],
    ["甲第47号議案", "可決", "35/0/1", "△ 武藤明美"],
    ["乙第56号議案", "認定", "35/1/0", "× 武藤明美"],
    ["乙第61号議案", "可決", "35/1/0", "× 武藤明美"],
    ["乙第65号議案", "可決", "35/1/0", "× 武藤明美"],
    ["議第１号議案", "可決", "35/1/0", "× 武藤明美"],
    ["請第７号請願", "不採択", "7/29/0", `○ ${SIX} 武藤明美`],
    ["意第13号意見書案", "否決", "9/27/0", `○ ${SIX} 中本正一 木村雄一 武藤明美`],
    ["意第14号意見書案", "否決", "7/29/0", `○ ${SIX} 武藤明美`],
  ]);
  assert.deepEqual(contested(r7_11), [
    ["甲第46号議案", "可決", "35/1/0", "× 武藤明美"],
    ["乙第61号議案", "認定", "35/1/0", "× 武藤明美"],
    ["議第１号議案", "可決", "35/1/0", "× 武藤明美"],
    ["請第３号請願", "不採択", "7/29/0", `○ ${SIX} 武藤明美`],
  ]);
});

test("令和6年11月の意見書の表だけ、猪村利恵子と古賀和浩の並びが入れ替わる", () => {
  const orderAt = (number: string) => {
    const i = r6_11.rows.findIndex((r) => r.number === number);
    return r6_11.rowMembers[i].slice(13, 15).map((m) => m.nameText);
  };
  assert.deepEqual(orderAt("請第７号請願"), ["猪村利恵子", "古賀和浩"]);
  assert.deepEqual(orderAt("意第11号意見書案"), ["古賀和浩", "猪村利恵子"]);
});

test("四角形で描かれた字（一・ー・・）も、もとの場所に入る", () => {
  const titleOf = (pdf: VotePdf, number: string) => pdf.rows.find((r) => r.number === number)?.title;
  assert.equal(titleOf(r6_11, "乙第73号議案"), "佐賀県立視覚障害者情報・交流センターの管理について");
  assert.equal(titleOf(r7_06, "乙第39号議案"), "世界海洋プラスチックプランニングセンター条例（案）");
  assert.equal(titleOf(r7_11, "乙第82号議案"), "佐賀県産業イノベーションセンターの管理について");
});

/* ---------- 公表したデータ ---------- */

test("本番 pref-41: 足した 5 会期の採決数と、記号ごとの票の数。読めない PDF は残っていない", () => {
  const added = ["2024-06-teirei-list06322", "2024-09-teirei-list06357", "2024-11-teirei-list06376", "2025-06-teirei-list06485", "2025-11-teirei-list06546"];
  assert.deepEqual(added.map((id) => {
    const rcs = publishedRollCalls("pref-41").filter((r) => r.sessionId === id);
    const votes = rcs.flatMap((r) => r.votes.map((v) => v.value.raw));
    return [[...new Set(rcs.map((r) => r.date))].join(), rcs.length, ...["○", "×", "△", "議"].map((s) => votes.filter((v) => v === s).length), votes.length];
  }), [
    ["2024-07-03", 16, 574, 2, 0, 16, 592],
    ["2024-10-03", 20, 717, 3, 0, 20, 740],
    ["2024-12-17", 36, 1205, 90, 1, 36, 1332],
    ["2025-07-02", 21, 725, 31, 0, 21, 777],
    ["2025-12-16", 42, 1480, 32, 0, 42, 1554],
  ]);
  assert.equal(publishedMeta("pref-41").unreadableSources, undefined);
});
