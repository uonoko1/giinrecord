import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toLocalRollCalls } from "../src/sources/local/tottori/rollcalls.ts";
import { parseResultsPage, parseSessionIndex, SESSION_INDEX_URL } from "../src/sources/local/tottori/sessions.ts";
import { parseVotePdf, type VotePdf, type VotePdfRow } from "../src/sources/local/tottori/votes-pdf.ts";

/**
 * 鳥取の、いまの任期の最初の 4 会期（令和5年5月臨時会〜9月定例会。#1273）。
 * 読めなかった理由は会期ごとに違う: 結果ページのリンクに日付が無い（5月）、記号でなく語で書かれた欄と見出しだけのページ（6月）、
 * 2pt を超える罫線（8月）、90 度回して保存されたページと隣の列とつながった文字（9月。回転は 5月も）。
 */
const read = (f: string) => readFileSync(new URL(`./fixtures/tottori-term/${f}`, import.meta.url));

const BOOKS = [
  { file: "R5.5giketsukekka.pdf", date: "2023-05-10", rows: 1, members: 35 },
  { file: "R5.6giketsukekka_sengir.pdf", date: "2023-06-14", rows: 2, members: 35 },
  { file: "R5.6giketsukekka.pdf", date: "2023-06-30", rows: 39, members: 35 },
  { file: "R5.8giketsukekka.pdf", date: "2023-08-30", rows: 3, members: 35 },
  { file: "R5_9_giketsukekka.pdf", date: "2023-10-13", rows: 51, members: 34 },
];
const books = new Map<string, VotePdf>();
for (const { file } of BOOKS) books.set(file, await parseVotePdf(read(file)));
const book = (file: string): VotePdf => books.get(file)!;
const row = (file: string, kind: string, number: string): VotePdfRow => {
  const hit = book(file).rows.filter((r) => r.kind === kind && r.number === number);
  assert.equal(hit.length, 1, `${file} ${kind} ${number}`);
  return hit[0];
};
const holders = (file: string, r: VotePdfRow, glyph: string): string[] => r.cells.flatMap((c, i) => (c === glyph ? [book(file).members[i].nameText] : []));

test("#1273 5 本すべてが 1 セルも不明なく読める（96 採決・3,309 票）", () => {
  assert.deepEqual(
    BOOKS.map(({ file }) => ({ file, date: book(file).date, rows: book(file).rows.length, members: book(file).members.length, unknown: book(file).unknownCells })),
    BOOKS.map((b) => ({ ...b, unknown: 0 })),
  );
  assert.equal([...books.values()].flatMap((b) => b.rows).reduce((n, r) => n + r.cells.length, 0), 3_309);
});

test("#1273 記号の数は、県が書いた賛成者数・反対者数と一致する（94 / 94 件）", () => {
  let checked = 0;
  for (const [file, { rows }] of books) for (const r of rows) {
    if (!r.counts) continue;
    checked++;
    const count = (g: string) => r.cells.filter((c) => c === g).length;
    assert.deepEqual({ yes: count("○"), no: count("×"), voting: count("○") + count("×") }, r.counts, `${file} ${r.kind} ${r.number}`);
  }
  assert.equal(checked, 94);
});

test("#1273 「議」の列は、県の歴代正副議長ページが書く議長（浜崎晋一、令和5年5月10日から）の列にある（96 / 96 件）", () => {
  for (const [file, { rows }] of books) for (const r of rows) assert.deepEqual(holders(file, r, "議"), ["浜崎議員"], `${file} ${r.kind} ${r.number}`);
});

test("#1273 「除」は、件名に名前のある本人の列にある", () => {
  const file = "R5_9_giketsukekka.pdf";
  const excluded = book(file).rows.filter((r) => r.cells.includes("除"));
  assert.deepEqual(excluded.map((r) => [r.title, holders(file, r, "除")]), [["藤縄喜和議員に対する辞職勧告決議", ["藤縄議員"]]]);
});

test("#1273 太い罫線で区切られた 8月臨時会の 3 件は、別々の採決になる", () => {
  const rows = book("R5.8giketsukekka.pdf").rows;
  assert.equal(new Set(rows.map((r) => `${r.kind} ${r.number}`)).size, 3);
  for (const r of rows) assert.deepEqual(r.counts, { yes: 33, no: 0, voting: 33 });
});

test("#1273 隣の列とつながった文字は、間の罫線で分けて読む（9月定例会）", () => {
  const rows = book("R5_9_giketsukekka.pdf").rows;
  for (const r of rows) assert.doesNotMatch(r.result, /\d/, `${r.kind} ${r.number}`);
  const compensation = row("R5_9_giketsukekka.pdf", "知事提案", "議案第10号");
  assert.match(compensation.title, /^損害賠償/);
});

const WORDED = [["請願", "05-19"], ["陳情", "05-17"]] as const;
const JUNE = "R5.6giketsukekka.pdf";

test("#1273 「不採択」「採択」の語で書かれた 2 件は、賛成・反対に読み替えず、語と人数の欄の原文を残す", () => {
  const { rollCalls } = toLocalRollCalls([{ pdfUrl: "https://www.pref.tottori.lg.jp/secure/1/x.pdf", pdf: book(JUNE) }], [], { sessionId: "2023-06", sessionLabel: "令和5年6月定例会" });
  const worded = rollCalls.filter((r) => r.countsRaw !== undefined);
  assert.deepEqual(worded.map((r) => [r.kind, r.number]).sort(), WORDED.map((w) => [...w]).sort());
  for (const r of worded) {
    assert.equal(r.counts, undefined);
    assert.equal(r.voteSubject, undefined, "県の結果ページは、この行の「委員長報告に対する賛否」を「－」にしている");
    assert.equal(r.committeeReport, "審議未了");
    for (const { value } of r.votes) assert.equal(value.mapped, /^[議欠]$/.test(value.raw) ? "投票なし" : undefined, value.raw);
  }
  const petition = worded.find((r) => r.kind === "請願")!;
  assert.equal(petition.countsRaw, "賛成者数「不採択24」、反対者数「採択・趣旨採択9」、表決者数「33」");
  const said = (raw: string) => petition.votes.filter((v) => v.value.raw === raw).length;
  assert.deepEqual([said("不採択"), said("採択") + said("趣旨採択")], [24, 9]);
});

test("#1273 「採択※１」の意味は、表の下の注記の原文", () => {
  assert.equal(book(JUNE).legend.votes["採択※１"], "「採択」が否決された後、次に行われた採決では「趣旨採択」");
  assert.equal(row(JUNE, "陳情", "05-17").cells.filter((c) => c === "採択※１").length, 1);
});

test("#1273 件名に、陳情の本文の引用が混ざらない", () => {
  for (const file of [JUNE, "R5_9_giketsukekka.pdf"]) {
    for (const r of book(file).rows.filter((x) => /請願|陳情/.test(x.kind))) assert.doesNotMatch(r.title, /。|▶/, `${file} ${r.number}`);
  }
});

const DATED = "https://www.pref.tottori.lg.jp/310746.htm";

test("#1273 議決日が見出しにあるページでは「同意」だけのリンクも賛否の PDF として読む（令和5年5月臨時会）", () => {
  const html = read("310746.htm").toString("utf-8");
  assert.deepEqual(parseResultsPage(html, DATED).pdfUrls, ["https://www.pref.tottori.lg.jp/secure/1321310/R5.5giketsukekka.pdf"]);
  // 見出しに議決日が無いページの「同意」は、何の日の PDF か分からないので読まない
  assert.deepEqual(parseResultsPage(html.replace(/[(（][0-9０-９]+月[0-9０-９]+日議決分[)）]/g, ""), DATED).pdfUrls, []);
});

test("#1273 任期の最初は令和5年5月臨時会。その 1 つ前の令和5年2月（2023-04 の一般選挙の前）は読まない", async () => {
  const names = (pdf: VotePdf) => pdf.members.map((m) => m.nameText).sort();
  const after = names(book("R5.5giketsukekka.pdf"));
  assert.deepEqual(names(book(JUNE)), after);
  assert.deepEqual(names(book("R5.8giketsukekka.pdf")), after);
  assert.deepEqual(after.filter((n) => !names(book("R5_9_giketsukekka.pdf")).includes(n)), ["平井議員"]);
  const index = parseSessionIndex(readFileSync(new URL("./fixtures/tottori/87621.htm", import.meta.url), "utf-8"), SESSION_INDEX_URL).map((s) => s.sessionId);
  assert.deepEqual(index.slice(index.indexOf("2023-09"), index.indexOf("2023-09") + 5), ["2023-09", "2023-08-rinji", "2023-06", "2023-05-rinji", "2023-02"]);
  await assert.rejects(parseVotePdf(read("R5.2giketasu_0313.pdf")), /no member cell is readable/);
});
