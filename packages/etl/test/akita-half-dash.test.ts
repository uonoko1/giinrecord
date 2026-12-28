import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { legendOf, parseVotePdf, UNKNOWN_CELL, voteRows } from "../src/sources/local/akita/votes-pdf.ts";
import type { Item, PageGeometry } from "../src/sources/local/pdf-table.ts";

// https://pref.akita.gsl-service.net/doc/2026021300064/file_contents/081218.pdf
// 「議場に不在」を、凡例は全角 `－`、議案第180号・第181号のセルは半角 `-` で書いている
const pdf = await parseVotePdf(readFileSync(new URL("./fixtures/akita-half-dash/081218.pdf", import.meta.url)));

test("#1535 秋田: 半角 `-` の 1 人だけが「議場に不在」になり、残り 40 人の票が読める", () => {
  const chair = pdf.members.findIndex((_, c) => pdf.rows[0].cells[c] === "議");
  for (const n of ["議案第180号", "議案第181号"]) {
    const row = pdf.rows.find((r) => r.number === n)!;
    assert.deepEqual(row.counts, { voting: 39, yes: 39, no: 0 }, n);
    assert.equal(row.cells.filter((c) => c === "○").length, 39, n);
    assert.equal(row.cells.indexOf("議"), chair, n);
    assert.equal(row.cells.indexOf("-"), 32, n);
    assert.equal(row.cells.filter((c) => c === "-").length, 1, n);
  }
  assert.equal(pdf.members[32].nameText.replace(/\s/g, ""), "石田寛");
  assert.equal(legendOf("-", pdf.legend.votes), "議場に不在");
  assert.equal(pdf.rows.flatMap((r) => r.cells).filter((c) => c === UNKNOWN_CELL).length, 0);
});

test("#1535 秋田: 票に挟まれていない `-`（数の欄・件名）は票にしない", () => {
  const item = (str: string, cx: number): Item => ({ str, x: cx - 5, y: 95, w: 10, h: 10, cx, cy: 100 });
  const votes = Array.from({ length: 30 }, (_, k) => item(k === 10 ? "-" : "○", 500 + k * 17));
  const page: PageGeometry = { items: [item("-", 200), item("-", 483), ...votes, item("-", 500 + 30 * 17)], vlines: [], hlines: [] };
  const [row] = voteRows(page);
  assert.equal(row.marks.map((m) => m.ch).join(""), "○".repeat(10) + "-" + "○".repeat(19));
});
