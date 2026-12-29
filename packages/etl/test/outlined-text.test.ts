import { test } from "node:test";
import assert from "node:assert/strict";
import { outlineHash, readOutlinedPages, type GlyphTable } from "../src/sources/local/outlined-text.ts";

/** 100 × 200 の用紙 1 枚に `content` だけを描いた PDF */
const pdf = (content: string): Buffer => Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 200]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>>>>>endobj\n" +
  `4 0 obj<</Length ${content.length}>>stream\n${content}\nendstream endobj\n` +
  "5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF", "latin1");

const TRIANGLE = "0 0 m 6 0 l 3 6 l h";
const at = (x: number, y: number, paint = "f"): string => `q 1 0 0 1 ${x} ${y} cm ${TRIANGLE} ${paint} Q`;
/** 三角形は「三」。字の原点は始点より 1pt 左、大きさは 8pt */
const TABLE: GlyphTable = new Map([[outlineHash([0, 0, 0, 1, 6, 0, 1, 3, 6, 4]), { char: "三", dx: -1, dy: 0, em: 8 }]]);
const read = async (...content: string[]) => (await readOutlinedPages(pdf(content.join("\n")), TABLE, "upright"))[0];

test("輪郭のハッシュは、置いた場所では変わらず、形が 0.12pt 違えば変わる", () => {
  const base = outlineHash([0, 0, 0, 1, 6, 0, 1, 3, 6, 4]);
  assert.equal(outlineHash([0, 50, 70, 1, 56, 70, 1, 53, 76, 4]), base);
  assert.notEqual(outlineHash([0, 0, 0, 1, 6.12, 0, 1, 3, 6, 4]), base);
});

test("続いた字は 1 つの文字列になり、縦の罫線があれば切れる", async () => {
  assert.deepEqual((await read(at(20, 50), at(28, 50))).items.map((i) => [i.str, i.x]), [["三三", 19]]);
  const ruled = await read(at(20, 50), at(28, 50), "27 40 0.5 40 re f", "10 40 60 0.5 re f");
  assert.deepEqual(ruled.items.map((i) => i.str), ["三", "三"]);
  assert.deepEqual([ruled.vlines, ruled.hlines], [[{ x: 27.25, y0: 40, y1: 80 }], [{ y: 40.25, x0: 10, x1: 70 }]]);
});

test("太字（なぞった線、同じ所にもう一度塗った輪郭）は 1 字のまま", async () => {
  assert.deepEqual((await read(at(20, 50), at(20, 50, "S"))).items.map((i) => i.str), ["三"]);
  assert.deepEqual((await read(at(20, 50), at(20, 50))).items.map((i) => i.str), ["三"]);
});

test("白い箱は、先に描いた字だけを隠す", async () => {
  const box = "1 1 1 rg 15 45 20 20 re f 0 0 0 rg";
  assert.deepEqual((await read(at(20, 50), at(60, 50), box)).items.map((i) => i.x), [59]);
  assert.deepEqual((await read(box, at(20, 50))).items.map((i) => i.x), [19]);
});

test("読み方の分からない図形と文字は、飛ばさずに落とす", async () => {
  await assert.rejects(read("20 50 m 24 50 l 22 57 l h f"), /page 1: 字の輪郭 [0-9a-f]{12}（x=20\.0 y=50\.0）が outlined-glyphs\.json に無い/);
  await assert.rejects(read(at(20, 50), at(40, 50, "S")), /page 1: 字に重ならない線がある/);
  await assert.rejects(read("10 10 40 40 re f"), /page 1: 字でも罫線でもない図形がある/);
  await assert.rejects(read(at(20, 50), "BT /F 8 Tf 40 50 Td (A) Tj ET"), /文字コードから字に戻せない字がある（ToUnicode 無し/);
});
