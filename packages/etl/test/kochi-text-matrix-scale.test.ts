import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { readGlyphPageOps } from "../src/sources/local/kochi/glyphs.ts";
import { parseDateText } from "../src/sources/local/kochi/rollcalls.ts";
import { parseVotePdf } from "../src/sources/local/kochi/votes-pdf.ts";
import { chairOn, parseChairs } from "./kochi-chairman.ts";

/**
 * 令和7年2月定例会の PDF（0702.pdf）だけ、text matrix の拡大率が 1 でなく 1.0000200271606445（#1273）。
 * この 1 本が読めないと、`--sessions` は「新しいほうから N」なので、それより古い任期内の 8 会期まで届かない。
 */
const fx = (n: string): Buffer => readFileSync(new URL(`./fixtures/kochi/${n}`, import.meta.url));
const S = 1.0000200271606445;

const itemsUnder = (matrix: number[]) => {
  const glyph = [[{ unicode: "あ", width: 1000 }]];
  const pairs: [number, unknown][] = [
    [OPS.beginText, null], [OPS.setFont, ["F1", 10]], [OPS.setCharSpacing, [2]], [OPS.setTextMatrix, matrix],
    [OPS.showText, glyph], [OPS.showText, glyph], [OPS.moveText, [100, -50]], [OPS.showText, glyph],
  ];
  return readGlyphPageOps(pairs.map((p) => p[0]), pairs.map((p) => p[1]), 1).items;
};

test("#1273 拡大率は字送り・行の移動・字の大きさに掛かる（PDF 32000-1 9.4.4）", () => {
  const [first, second, moved] = itemsUnder([S, 0, 0, S, 50, 700]);
  const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < 1e-9, `${what}: ${got} !== ${want}`);
  near(first.x, 50, "1 字目の x");
  near(first.h, 10 * S, "字の高さ");
  near(second.x, 50 + 12 * S, "2 字目の x（幅 10 ＋ 字間 2）");
  near(moved.x, 50 + 100 * S, "Td の後の x");
  near(moved.y, 700 - 50 * S, "Td の後の y");
});

test("#1273 実データで確かめた幅を超える拡大・回転・反転は、今までどおり読まずに止める", () => {
  for (const [a, b, c, d] of [[1, 0, 0, 0.875], [1.001, 0, 0, 1], [1, 0, 0, 0.999], [0, 1, -1, 0], [-1, 0, 0, 1], [1, 0.00002, 0, 1]]) {
    assert.throws(() => itemsUnder([a, b, c, d, 50, 700]), /rotated\/scaled text matrix/, `[${a},${b},${c},${d}]`);
  }
});

test("#1273 0702.pdf: 全行で議長の列が県公表の議長（採決の当日に交代する前の人）と一致し、記号の数が公表の賛成者数・反対者数と一致する", async () => {
  const pdf = await parseVotePdf(fx("0702.pdf"));
  assert.equal(pdf.sessionLabel.normalize("NFKC"), "令和7年2月定例会");
  assert.deepEqual([pdf.rows.length, pdf.members.length, pdf.unknownCells], [83, 36, 0]);
  const chairs = parseChairs(fx("chairman.html").toString("utf-8"), "歴代議長");
  const strip = (s: string): string => s.replace(/[\s　]/g, "").normalize("NFKC");
  const chair = strip(chairOn(chairs, "2025-03-23")!.name);
  assert.equal(chair, "加藤漠");
  assert.deepEqual([...new Set(pdf.rows.flatMap((r) => parseDateText(r.dateText) ?? []))], ["2025-03-24"]);
  for (const r of pdf.rows) {
    const seated = r.cells.flatMap((c, i) => (c === "議" ? [strip(pdf.members[i].nameText)] : []));
    assert.deepEqual(seated, [chair], r.number);
    assert.deepEqual({ yes: r.cells.filter((c) => c === "○").length, no: r.cells.filter((c) => c === "×").length }, r.counts, r.number);
  }
});
