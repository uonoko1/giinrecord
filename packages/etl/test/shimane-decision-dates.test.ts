import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CONFIRMED_DATES, checkDecisionDates, decisionOf, type DecisionDates } from "../src/sources/local/shimane/decision-dates.ts";
import { parsePetitionIndex, parsePetitionResults, PETITION_INDEX_URL, petitionPdfFor } from "../src/sources/local/shimane/petitions.ts";
import { parseResultsPdf, parseVotePdf, type VoteRow } from "../src/sources/local/shimane/votes-pdf.ts";
import { publishedRollCalls } from "./published-data.ts";
import { before, on, speakers, vices } from "./shimane-speakers.ts";

/** 島根の採決の議決日（decision-dates.ts・petitions.ts）。確かめられない日を、会期の最終議決日などで埋めない。 */
const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/shimane/${name}`, import.meta.url));

// 県の PDF から件名と請願者（個人名）の欄を除き、残りの文字を同じ位置に描き直したもの
const petitions = await parsePetitionResults(fixture("seigan_r5-r8.pdf"));
const vote0806 = await parseVotePdf(fixture("r0806_giinbetu_kekka.pdf"));
const results0806 = await parseResultsPdf(fixture("r0806_giketu_kekka.pdf"));
const dates: DecisionDates = { results: results0806, petitions };
const row = (number: string): VoteRow => vote0806.rows.find((r) => r.number === number) ?? assert.fail(number);

test("請願の議決結果 PDF: 32 件の議決日と結果。採択と日付の間が空いた行（第32号）と、受理の 2 年後に議決した第17号も読む", () => {
  assert.equal(petitions.size, 32);
  assert.deepEqual(petitions.get("請願第1号"), { date: "2023-07-06", result: "採択" });
  assert.deepEqual(petitions.get("請願第17号"), { date: "2026-07-02", result: "採択" });
  assert.deepEqual(petitions.get("請願第32号"), { date: "2026-12-15", result: "不採択" });
  assert.deepEqual(petitions.get("請願第33号"), { date: "2026-12-15", result: "趣旨採択" });
  assert.equal(petitions.has("請願第20号"), false, "県の一覧に無い番号");
});

test("請願の議決結果 PDF は、会期の年度で選ぶ（受理番号は任期ごとに 1 から振り直される）", () => {
  const pdfs = parsePetitionIndex(fixture("petition.html").toString("utf8"), PETITION_INDEX_URL);
  assert.deepEqual(pdfs.map((p) => [p.fromYear, p.toYear]), [[2023, 2026], [2019, 2022], [2015, 2018]]);
  assert.match(petitionPdfFor(pdfs, { year: 2023, month: 6 })!.url, /seigan_R5-R8/);
  assert.match(petitionPdfFor(pdfs, { year: 2023, month: 2 })!.url, /seigan_R1-R4/);
  assert.match(petitionPdfFor(pdfs, { year: 2027, month: 2 })!.url, /seigan_R5-R8/);
  assert.equal(petitionPdfFor(pdfs, { year: 2027, month: 6 }), undefined);
});

test("認定の議決日も「議決結果一覧」から読む（令和5年11月の 6 件）", async () => {
  const results = await parseResultsPdf(fixture("r0511_giketsukekka.pdf"));
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((n) => results.get(`認定第${n}号`)), Array(6).fill({ date: "2023-12-21", result: "認定" }));
});

test("令和8年6月: 議案・請願は県の一覧の日、議長と副議長の辞職は 6月9日", () => {
  checkDecisionDates(vote0806, "2026-06", dates);
  assert.equal(decisionOf(row("第77号"), "2026-06", dates).date, "2026-07-02");
  assert.equal(decisionOf(row("請願第17号"), "2026-06", dates).date, "2026-07-02");
  assert.deepEqual(vote0806.rows.filter((r) => r.kind === "その他表決").map((r) => decisionOf(r, "2026-06", dates).date), Array(4).fill("2026-06-09"));
});

test("県のどの資料でも日付を確かめていない採決があれば、最終議決日で埋めずに例外にする", () => {
  const undated = /議決日が分からない/;
  assert.throws(() => checkDecisionDates(vote0806, "2027-06", dates), undated, "確かめていない会期の議長の辞職");
  assert.throws(() => decisionOf({ ...row("第77号"), number: "第999号" }, "2026-06", dates), undated, "一覧に無い議案");
  assert.throws(() => decisionOf(row("請願第17号"), "2026-06", { ...dates, petitions: new Map() }), undated, "一覧に無い請願");
  assert.throws(() => decisionOf({ ...row("第77号"), kind: "その他表決", number: "ー", title: "特別委員会の設置" }, "2026-06", dates), undated, "確かめた会期の、確かめていない種類の採決");
});

test("請願の議決結果が 2 つの資料で違うか、議決日がその会期の議決日でなければ例外にする", () => {
  const listed = (date: string, result: string): DecisionDates => ({ ...dates, petitions: new Map([["請願第17号", { date, result }]]) });
  assert.throws(() => decisionOf(row("請願第17号"), "2026-06", listed("2026-07-02", "不採択")), /議決結果 differs/);
  assert.throws(() => decisionOf(row("請願第17号"), "2026-06", listed("2024-10-09", "採択")), /この会期の議決日ではない/);
});

test("前の年に提出された継続議案が 2月定例会で議決されたら、会期の年にする。それでも会期より前になる日は載せない", () => {
  const listed = (date: string): DecisionDates => ({ ...dates, results: new Map([["第77号", { date, result: row("第77号").result }]]) });
  assert.equal(decisionOf(row("第77号"), "2027-02", listed("2026-03-12")).date, "2027-03-12");
  assert.equal(decisionOf(row("第77号"), "2027-02", listed("2027-03-12")).date, "2027-03-12");
  assert.throws(() => decisionOf(row("第77号"), "2027-02", listed("2026-01-20")), /会期 2027-02 より前/);
});

/* ---------- 公表したデータ ---------- */

const published = publishedRollCalls("pref-32");

test("本番 pref-32: 確かめた日を付けた採決は 20 件で、資料の名前がすべてに書いてある", () => {
  const used = CONFIRMED_DATES.map((c) => {
    assert.match(c.source, /r0\d+_\w+\.pdf|県議会の中継/);
    const hits = published.filter((r) => r.sessionId === c.sessionId && c.rows.test(`${r.kind} ${r.title}`.normalize("NFKC")));
    assert.deepEqual([...new Set(hits.map((r) => r.date))], [c.date], c.source);
    return `${c.date} ${hits.length}`;
  });
  assert.deepEqual(used, ["2023-11-27 1", "2024-06-10 4", "2025-03-13 3", "2025-05-20 2", "2025-06-09 4", "2025-06-24 2", "2026-06-09 4"]);
});

test("本番 pref-32: 辞職の 12 件の議決日は、議長席と除斥の議員が歴代議長・副議長一覧と合う", () => {
  const who = (r: (typeof published)[number], raw: RegExp): string => r.votes.filter((v) => raw.test(v.value.raw)).map((v) => v.nameText).join();
  const rows = published.filter((r) => /議[長⾧]辞職/.test(r.title));
  assert.equal(rows.length, 12);
  for (const r of rows) {
    const vice = r.title.startsWith("副");
    assert.equal(who(r, /^議[長⾧]$/), vice ? on(speakers, r.date) : before(vices, r.date), `${r.id} 議長席`);
    assert.equal(who(r, /^除斥$/), before(vice ? vices : speakers, r.date), `${r.id} 除斥`);
  }
});

test("本番 pref-32: 同じ議決日なら、欠席の議員も同じ", () => {
  const absent = new Map<string, Set<string>>();
  for (const r of published) {
    const key = `${r.sessionId} ${r.date}`;
    const names = r.votes.filter((v) => /^[－−ー]$/.test(v.value.raw)).map((v) => v.nameText).join();
    (absent.get(key) ?? absent.set(key, new Set()).get(key)!).add(names);
  }
  // 2026-03-12 は 82 件のうち 1 件だけ、福田正明が出席している
  assert.deepEqual([...absent].filter(([, s]) => s.size > 1).map(([k]) => k), ["2026-02 2026-03-12"]);
});
