import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import iconv from "iconv-lite";
import type { LocalMember, LocalRollCall } from "@seiji-kiroku/shared";
import { mapLegend, parseDateText, resolveDate, toLocalRollCalls } from "../src/sources/local/shiga/rollcalls.ts";
import { parseVotePdf, UNKNOWN_CELL, UNKNOWN_LEGEND, type VotePdf } from "../src/sources/local/shiga/votes-pdf.ts";
import { parseRoster } from "../src/sources/local/shiga/roster.ts";
import { unmatchedReason } from "../src/sources/local/name-match.ts";

const fixture = (name: string): Buffer => readFileSync(fileURLToPath(new URL(`fixtures/shiga/${name}`, import.meta.url)));
const roster = (): LocalMember[] => parseRoster(iconv.decode(fixture("giinlist.html"), "Shift_JIS"), { asOf: "2026-09-13" }).members;
const SESSION = { sessionId: "2026-07", sessionLabel: "令和8年 7月定例会議", year: 2026, month: 7 };

test("#741 parseDateText: 議決日の欄（8/10）。読めなければ undefined（推定しない）", () => {
  assert.deepEqual(parseDateText("8/10"), { month: 8, day: 10 });
  assert.deepEqual(parseDateText("１２／３１"), { month: 12, day: 31 });
  assert.equal(parseDateText("8-10"), undefined);
  assert.equal(parseDateText("13/1"), undefined);
  assert.equal(parseDateText("8/0"), undefined);
  assert.equal(parseDateText(""), undefined);
});

test("#741 resolveDate: **年は PDF に無いので会期から補う。年またぎに注意**", () => {
  // 7月定例会議の 8月10日議決 → 同じ年
  assert.equal(resolveDate({ year: 2026, month: 7 }, 8, 10), "2026-08-10");
  // **11月定例会の 1月議決は翌年**（会期の月より 6 か月以上前の月）。
  // これを外すと 1 年ずれた日付が出る——**会期名は合っているので利用者からは検出できない**
  assert.equal(resolveDate({ year: 2025, month: 11 }, 1, 20), "2026-01-20");
  assert.equal(resolveDate({ year: 2025, month: 11 }, 12, 20), "2025-12-20");
  // 6 か月ちょうどの境目（2月定例会の 8月は翌年にしない＝同じ年）
  assert.equal(resolveDate({ year: 2026, month: 2 }, 8, 1), "2026-08-01");
});

test("#741 mapLegend: 凡例の意味が表にあるときだけ mapped を付ける（記号では引かない）", () => {
  assert.deepEqual(mapLegend("○", "賛成"), { raw: "○", legend: "賛成", mapped: "賛成" });
  assert.deepEqual(mapLegend("×", "反対"), { raw: "×", legend: "反対", mapped: "反対" });
  assert.deepEqual(mapLegend("議", "議長（表決権なし）"), { raw: "議", legend: "議長（表決権なし）", mapped: "投票なし" });
  // **`-` の意味は会期で違う**（「表決に参加していない」／「欠席」）。どちらも投票なしだが、
  // **記号ではなく凡例の意味で引く**ので、意味が変われば別の行として引かれる
  assert.deepEqual(mapLegend("－", "表決に参加していない"), { raw: "－", legend: "表決に参加していない", mapped: "投票なし" });
  assert.deepEqual(mapLegend("-", "欠席"), { raw: "-", legend: "欠席", mapped: "投票なし" });
  assert.deepEqual(mapLegend("退", "退席"), { raw: "退", legend: "退席", mapped: "投票なし" });
  // **凡例が読めなかったセルに mapped を付けない**（#569）
  assert.deepEqual(mapLegend(UNKNOWN_CELL, UNKNOWN_LEGEND), { raw: UNKNOWN_CELL, legend: UNKNOWN_LEGEND });
  assert.deepEqual(mapLegend("○", UNKNOWN_LEGEND), { raw: "○", legend: UNKNOWN_LEGEND });
  // 凡例に無い意味には mapped を付けない（推定しない）
  assert.deepEqual(mapLegend("欠", "欠"), { raw: "欠", legend: "欠" });
});

test("#741 toLocalRollCalls: Kg907 → 8 件。id・日付・票が名簿に寄る", async () => {
  const pdf = await parseVotePdf(fixture("Kg907_sanpi-080810-1.pdf"));
  const { rollCalls, unmatched } = toLocalRollCalls([{ pdf, pdfUrl: "https://www.shigaken-gikai.jp/voices/GikaiDoc/attach/Congress/Kg907_sanpi-080810-1.pdf" }], roster(), SESSION);
  assert.equal(rollCalls.length, 8);
  const rc = rollCalls[0];
  assert.equal(rc.assemblyId, "pref-25");
  assert.equal(rc.sessionId, "2026-07");
  assert.equal(rc.date, "2026-08-10");
  assert.equal(rc.id, "pref-25-2026-07-20260810-議第105号から議第109号まで（人事案件）");
  // **番号の欄が無い議会なので番号を作らない**（「議第105号から議第109号まで」を 1 つに丸めたら嘘になる）
  assert.equal(rc.number, "");
  assert.equal(rc.kind, "議案等");
  assert.equal(rc.result, "同意");
  assert.deepEqual(rc.counts, { present: 44, voting: 43, yes: 43, no: 0 });
  assert.equal(rc.votes.length, 44);
  // 44 名のうち 43 名が名簿に寄る（残り 1 名は `□ 正 隆`）
  assert.equal(rc.votes.filter((v) => v.memberId !== "").length, 43);
  // **id は一意**（同じ議決日で同じ件名の行が複数なら -1, -2 が付く）
  assert.equal(new Set(rollCalls.map((r) => r.id)).size, rollCalls.length);
  // **寄せられなかったのは「字が壊れている」1 名だけ**
  assert.equal(unmatched.length, 1);
  // `隆` は CJK 互換漢字 U+F9DC（PDF の文字層がそう書いている）。**寄せずに原文のまま持つ**
  assert.deepEqual([...unmatched[0].nameText].map((c) => c.codePointAt(0)!.toString(16)), ["25a1", "20", "6b63", "20", "f9dc"]);
  // **`brokenGlyph` と分かること**——これが無いと「名簿に無い議員」と 1 バイトも区別が付かない（#680）
  assert.equal(unmatchedReason(unmatched[0].nameText, roster()), "brokenGlyph");
  // **`辻正隆` に寄せていないこと**（#569／#674。推定は別人の記録を作る側）
  assert.equal(rc.votes.some((v) => v.nameText.includes("辻")), false);
  const brokenVote = rc.votes.find((v) => v.nameText.startsWith("□"));
  assert.ok(brokenVote);
  assert.equal(brokenVote.memberId, "");
  // **票そのものは読めている**（氏名が壊れていても記号は正しく置けている）
  assert.equal(brokenVote.value.raw, "○");
  assert.equal(brokenVote.value.mapped, "賛成");
});

test("#741 toLocalRollCalls: **同じ議決日で同じ件名の行が複数なら全部に連番を足す**", async () => {
  const pdf = await parseVotePdf(fixture("Kg907_sanpi-080810-1.pdf"));
  // 同じ PDF を 2 本渡す（同じ件名・同じ議決日の行が 2 回出る形を作る）
  const src = { pdf, pdfUrl: "https://www.shigaken-gikai.jp/voices/GikaiDoc/attach/Congress/Kg907_sanpi-080810-1.pdf" };
  const { rollCalls } = toLocalRollCalls([src, src], roster(), SESSION);
  assert.equal(rollCalls.length, 16);
  // **全部に連番が付く**（先に出たほうだけ素の id、では突き合わせる側が壊れる）
  assert.equal(new Set(rollCalls.map((r) => r.id)).size, 16);
  for (const r of rollCalls) assert.match(r.id, /-[12]$/);
});

const read = (pdf: VotePdf) => toLocalRollCalls([{ pdf, pdfUrl: "https://www.shigaken-gikai.jp/x.pdf" }], roster(), SESSION).rollCalls;
/** 「記号 → 意味/値」ごとの票の数 */
const meanings = (rc: LocalRollCall): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const { value: v } of rc.votes) out[`${v.raw} ${v.legend}/${v.mapped ?? "-"}`] = (out[`${v.raw} ${v.legend}/${v.mapped ?? "-"}`] ?? 0) + 1;
  return out;
};

test("滋賀: 凡例の無い PDF の ○ と × は公表の人数で読み、説明の無い「議」「―」は抽出不能のまま", async () => {
  const pdf = await parseVotePdf(fixture("Kg835_0425sanpi2.pdf"));
  assert.deepEqual(pdf.legend.votes, {});
  assert.deepEqual(read(pdf).map(meanings), [
    { "○ 賛成/賛成": 40, "議 抽出不能/-": 1, "― 抽出不能/-": 1 },
    { "○ 賛成/賛成": 41, "議 抽出不能/-": 1 },
    { "○ 賛成/賛成": 38, "× 反対/反対": 2, "議 抽出不能/-": 1, "― 抽出不能/-": 1 },
    { "○ 賛成/賛成": 39, "× 反対/反対": 2, "議 抽出不能/-": 1 },
  ]);
});

test("滋賀: 凡例の無い PDF で、人数の欄が無い・記号の数と合わない行は読まない", async () => {
  const pdf = await parseVotePdf(fixture("Kg835_0425sanpi2.pdf"));
  const row = pdf.rows[2];
  for (const counts of [undefined, { ...row.counts!, yes: 37 }, { ...row.counts!, no: 1 }, { ...row.counts!, yes: 2, no: 38 }]) {
    const [rc] = read({ ...pdf, rows: [{ ...row, counts }] });
    assert.deepEqual(meanings(rc), { "○ 抽出不能/-": 38, "× 抽出不能/-": 2, "議 抽出不能/-": 1, "― 抽出不能/-": 1 });
  }
});

test("滋賀: 人数で読んだ意味は、凡例のある PDF の凡例と同じ。賛成と反対が同数の 3 採決だけは読まない", async () => {
  const pdf = await parseVotePdf(fixture("Kg744_sanpi-0315.pdf"));
  const marks = (rc: LocalRollCall) => rc.votes.filter((v) => /[○×]/.test(v.value.raw)).map((v) => v.value);
  const byLegend = read(pdf);
  const byCounts = read({ ...pdf, legend: { votes: {}, notes: [] } });
  assert.equal(byLegend.length, 18);
  const tied = byLegend.filter((rc) => rc.counts!.yes === rc.counts!.no).map((rc) => rc.title);
  assert.deepEqual(tied, ["意見書第５号", "意見書第６号", "意見書第７号"]);
  byCounts.forEach((rc, i) => {
    if (tied.includes(rc.title)) assert.deepEqual([...new Set(marks(rc).map((v) => v.legend))], [UNKNOWN_LEGEND], rc.title);
    else assert.deepEqual(marks(rc), marks(byLegend[i]), rc.title);
  });
});
