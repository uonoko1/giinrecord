import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { readGlyphPageOps, type GlyphFont } from "../src/sources/local/mie/glyphs.ts";
import { parseVotePdf } from "../src/sources/local/mie/votes-pdf.ts";

// https://www.pref.mie.lg.jp/common/content/001277412.pdf
// 会派見出し 4 つが 1 つの showText に入り、「辻」のグリフだけ ToUnicode が無い
const pdf = await parseVotePdf(readFileSync(new URL("./fixtures/mie-horizontal-heading/001277412.pdf", import.meta.url)));

test("#1535 三重: 横書きの会派見出しを左から読む。縦書きの見出しは上から読む", () => {
  const seats = new Map<string, number>();
  for (const m of pdf.members) seats.set(m.group, (seats.get(m.group) ?? 0) + 1);
  assert.deepEqual([...seats], [["新政みえ", 19], ["自由民主党", 16], ["自民党県議団", 5], ["草莽", 3], ["公明党", 2], ["日本共産党", 1], ["参政党", 1]]);
});

test("#1535 三重: ToUnicode の無い「辻󠄀」を、文字コードと同じ番号の漢字「嚨」にしない", () => {
  assert.equal(pdf.members[35].nameText, "辻\u{E0100}内 裕也");
});

test("#1535 三重: ToUnicode に無いグリフは、ＭＳ ゴシックと確かめられなければ 〓 にする", () => {
  const read = (font: GlyphFont, glyph: object): string => readGlyphPageOps(
    [OPS.beginText, OPS.setFont, OPS.setTextMatrix, OPS.showText],
    [[], ["f", 10], [1, 0, 0, 1, 0, 0], [[glyph]]], 1, { fontOf: () => font },
  ).items[0].str;
  const msGothic = { 3526: "内", 6786: "新", 4427: "団" };
  const undeclared = { unicode: "嚨", width: 1000, originalCharCode: 22184 };
  assert.equal(read({ type: "CIDFontType2", toUnicode: { _map: msGothic } }, undeclared), "辻\u{E0100}");
  assert.equal(read({ type: "CIDFontType2", toUnicode: { _map: { ...msGothic, 4427: "田" } } }, undeclared), "〓");
  assert.equal(read({ type: "CIDFontType2", toUnicode: { _map: msGothic } }, { ...undeclared, originalCharCode: 22185 }), "〓");
  assert.equal(read({ type: "CIDFontType2", toUnicode: { _map: { 22184: "嚨" } } }, undeclared), "嚨");
});
