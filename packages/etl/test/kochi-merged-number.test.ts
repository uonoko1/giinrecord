import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseVotePdf } from "../src/sources/local/kochi/votes-pdf.ts";
import { toLocalRollCalls } from "../src/sources/local/kochi/rollcalls.ts";

// 1 つの番号のセルが複数の採決の行に架かる形。番号の字の無い行が、1 件も落ちずに同じ番号で読めること。
const read = async (file: string, sessionLabel: string) => {
  const pdf = await parseVotePdf(readFileSync(new URL(`./fixtures/kochi/${file}`, import.meta.url)));
  const { rollCalls } = toLocalRollCalls([{ pdf, pdfUrl: "https://example.invalid/" }], [], { sessionId: "s", sessionLabel });
  assert.equal(rollCalls.length, pdf.rows.length);
  return rollCalls;
};
type Rows = Awaited<ReturnType<typeof read>>;
const view = (rows: Rows, number: string) =>
  rows.filter((r) => r.number === number).map((r) => [r.id.split("-").slice(4).join("-"), r.title, r.result, r.counts?.yes, r.counts?.no]);
const excluded = (rows: Rows, number: string) =>
  rows.filter((r) => r.number === number).map((r) => r.votes.filter((v) => v.value.raw === "除").map((v) => v.nameText).join());

test("2 人を選ぶ議案は 2 件の採決。番号の字がある行は番号だけの id のまま、無い行にだけ -2 が付く（令和7年2月 第75号）", async () => {
  const rows = await read("0702.pdf", "令和７年２月定例会");
  assert.deepEqual(view(rows, "第75号"), [
    ["知事提出議案-第75号", "高知県監査委員の選任についての同意議案（土森議員）", "同意", 28, 6],
    ["知事提出議案-第75号-2", "高知県監査委員の選任についての同意議案（上治議員）", "同意", 28, 6],
  ]);
  assert.deepEqual(excluded(rows, "第75号"), ["土森正一", "上治堂司"], "除斥の議員は件名の本人");
  assert.deepEqual(rows.filter((r) => /号-\d+$/.test(r.id)).map((r) => r.number), ["第75号"]);
});

test("番号の字が 3 行の真ん中にある議案。前後の行は -1 と -3（令和6年12月 第41号）", async () => {
  const rows = await read("0612.pdf", "令和６年12月定例会");
  assert.deepEqual(view(rows, "第41号"), [
    ["知事提出議案-第41号-1", "高知県教育委員会の委員の任命についての同意議案（小田氏）", "同意", 36, 0],
    ["知事提出議案-第41号", "高知県教育委員会の委員の任命についての同意議案（町田氏）", "同意", 36, 0],
    ["知事提出議案-第41号-3", "高知県教育委員会の委員の任命についての同意議案（弥勒氏）", "同意", 36, 0],
  ]);
  assert.deepEqual(rows.filter((r) => r.result === "〃"), [], "1 行目の「同意」を読めば、続く「〃」は全部継げる");
});

test("修正案の採決は、原案と別の 1 件として読む（令和8年6月 第1号）", async () => {
  const rows = await read("080710.pdf", "令和８年６月定例会");
  assert.deepEqual(view(rows, "第1号"), [
    ["知事提出議案-第1号", "令和８年度高知県一般会計補正予算", "原案可決", 29, 6],
    ["知事提出議案-第1号-2", "（議発第２号令和８年度高知県一般会計補正予算に対する修正案）", "修正案否決", 6, 29],
  ]);
});
