import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { keepFormerMembers, type PublishedRoster } from "../src/local-former-members.ts";
import { runGunma, type Fetcher, type GunmaRun } from "../src/sources/local/gunma/index.ts";
import { parseRoster } from "../src/sources/local/gunma/roster.ts";
import { parseIndex, parseSessionPage, parseYearPage } from "../src/sources/local/gunma/sessions.ts";
import { GUNMA_INDEX_URL, GUNMA_ROSTER_URL, resolveGunmaUrl } from "../src/sources/local/gunma/site.ts";

/** 県のページの本文だけを残した写し（2026-12-29 取得。画像は消してある） */
const bytes = (name: string): Buffer => readFileSync(new URL(`./fixtures/gunma/${name}`, import.meta.url));
const html = (name: string): string => bytes(name).toString("utf-8");
const page = (n: string): string => `https://www.pref.gunma.jp/site/gikai/${n}.html`;
const pdfUrl = (n: number): string => `https://www.pref.gunma.jp/uploaded/attachment/${n}.pdf`;
const year = (y: number, file: string) => parseYearPage(html(file), { year: y, url: page("list27-x") });

test("群馬: 名簿 45 人。会派・ふりがな・選挙区がそろい、欠員の席は数えない", () => {
  const { members, asOf, termStart } = parseRoster(html("roster.html"));
  assert.deepEqual([asOf, termStart, members.length], ["2026-12-23", "2023-04-30", 45]);
  const pick = (name: string) => { const m = members.find((x) => x.name === name)!; return [m.id, m.kana, m.group, m.district, m.profileUrl]; };
  assert.deepEqual(pick("水野 喜徳"), ["p_10_202690", "みずの よしのり", "自由民主党", "吾妻郡", page("202690")]);
  const groups: Record<string, number> = {};
  for (const m of members) groups[m.group] = (groups[m.group] ?? 0) + 1;
  assert.deepEqual(groups, { "自由民主党": 30, "つる舞う": 4, "リベラル群馬": 4, "公明党": 3, "日本共産党": 2, "無所属の会": 1, "赤榛会": 1 }, "ページの会派別内訳と同じ");
});

test("群馬: 名簿の行が欠けたら、少ない人数のまま出さずに止める", () => {
  const roster = html("roster.html");
  const row = roster.match(/<tr>\s*<td><a href="\/site\/gikai\/202690\.html">[\s\S]*?<\/tr>/)![0];
  assert.throws(() => parseRoster(roster.replace(row, "")), /吾妻郡 の議員は 2 人のはずだが 1 行/);
  assert.throws(() => parseRoster(roster.replace("現職45人", "現職46人")), /現職 46 人と書かれているが 45 人/);
});

test("群馬: 年のページを会期にまとめる。前期と後期、知事提出と議員提出は同じ会期", () => {
  assert.deepEqual(parseIndex(html("index.html")).slice(0, 4), [
    { year: 2026, url: page("list27-60646") }, { year: 2025, url: page("list27-60366") }, { year: 2024, url: page("list27-60121") }, { year: 2023, url: page("list27-1912") },
  ]);
  assert.deepEqual(year(2026, "year-2026.html").map((s) => [s.sessionId, s.sessionLabel, s.pageUrls.length]), [
    ["2026-teirei-3", "令和8年第3回定例会", 4], ["2026-teirei-2", "令和8年第2回定例会", 2], ["2026-teirei-1", "令和8年第1回定例会", 2],
  ]);
  assert.deepEqual(year(2023, "year-2023.html").map((s) => s.sessionId), ["2023-teirei-3", "2023-rinji-1", "2023-teirei-2", "2023-teirei-1"], "4 番目は選挙の前");
});

test("群馬: 会期が新しい順に並んでいなければ止める", () => {
  const link = (round: number) => `<a href="/site/gikai/${round}.html">令和8年第${round}回定例会　知事提出議案</a>`;
  const listed = (...rounds: number[]) => parseYearPage(`<div id="main_body">${rounds.map(link).join("")}</div>`, { year: 2026, url: page("y") });
  assert.deepEqual(listed(3, 2, 1).map((s) => s.round), [3, 2, 1]);
  assert.throws(() => listed(1, 2, 3), /新しい順に並んでいない/);
  assert.throws(() => parseYearPage(`<div id="main_body">${link(1)}</div>`, { year: 2025, url: page("y") }), /2025年のページに/);
});

test("群馬: 会期のページから PDF を取る。見出しの会期が違えば止める", () => {
  const [, , first] = year(2026, "year-2026.html");
  assert.deepEqual(parseSessionPage(html("session-748005.html"), page("748005"), first), [pdfUrl(680222), pdfUrl(694106)], "680222 は令和7年第3回の PDF。中身の表題で落とす");
  assert.throws(() => parseSessionPage(html("session-670406.html"), page("670406"), first), /令和6年第3回定例会.*と違う/);
  assert.throws(() => resolveGunmaUrl("https://example.com/a.pdf", GUNMA_INDEX_URL), /not on/);
});

/** 1 会期 1 ページに組み替えた作り物の一覧 */
function stub(sessions: Record<string, number[]>, roster = html("roster.html")): Fetcher & { fetched: string[] } {
  const names = Object.keys(sessions);
  const body = (inner: string): string => `<div id="main_body">${inner}</div>`;
  const years = [...new Set(names.map((n) => n.match(/^令和\d+年/)![0]))];
  const pages: Record<string, string> = { [GUNMA_ROSTER_URL]: roster, [GUNMA_INDEX_URL]: body(years.map((y, i) => `<a href="/site/gikai/y${i}.html">${y}</a>`).join("")) };
  years.forEach((y, i) => { pages[page(`y${i}`)] = body(names.flatMap((n, s) => (n.startsWith(y) ? [`<a href="/site/gikai/s${s}.html">${n}</a>`] : [])).join("")); });
  names.forEach((n, s) => { pages[page(`s${s}`)] = body(`<h1>${n}</h1>${sessions[n].map((p) => `<a href="${pdfUrl(p)}">PDF</a>`).join("")}`); });
  const fetched: string[] = [];
  return {
    fetched,
    text: async (url) => { fetched.push(url); return pages[url] ?? assert.fail(url); },
    bytes: async (url) => { fetched.push(url); return bytes(url.split("/").at(-1)!); },
  };
}
const run = (fetcher: Fetcher, sessions: number) => runGunma({ sessions, fetchedAt: "2026-12-29T00:00:00.000Z", fetcher });

test("群馬: 別の会期のページに貼られた PDF は、正しい会期の 1 回だけ採る", async () => {
  const { sessions, unreadableSources } = await run(stub({ "令和8年第3回定例会": [680222, 722330], "令和7年第3回定例会": [680222] }), 2);
  assert.deepEqual(sessions.map((s) => [s.sessionId, s.rollcalls, s.unknownCells, s.pdfUrls]), [["2026-teirei-3", 5, 0, [pdfUrl(722330)]], ["2025-teirei-3", 3, 0, [pdfUrl(680222)]]]);
  assert.deepEqual(unreadableSources, [], "正しい会期で読めた PDF を「読めなかった」に残さない");
  const alone = await run(stub({ "令和8年第3回定例会": [680222, 722330] }), 1);
  assert.deepEqual(alone.unreadableSources.map((u) => u.url), [pdfUrl(680222)], "どこでも読めていなければ残す");
});

test("群馬: 議決日の無い PDF は日付を推測せず、理由を残す。その会期も 1 会期と数える", async () => {
  const fetcher = stub({ "令和8年第3回定例会": [722330], "令和5年第1回臨時会": [600751], "令和5年第1回定例会": [631299] });
  const { sessions, unreadableSources } = await run(fetcher, 2);
  assert.deepEqual(sessions.map((s) => s.sessionId), ["2026-teirei-3"]);
  assert.deepEqual(unreadableSources, [{ url: pdfUrl(600751), reason: "議決日が PDF に書かれていない", sessionLabel: "令和5年第1回臨時会" }]);
  assert.ok(!fetcher.fetched.includes(page("s2")), "選挙の前の会期へ下りない");
});

/** 改選のあとの名簿。1 人が落ちて、同じ姓の新人に替わった */
const elected = (): string => {
  const swap = (s: string, from: string, to: string): string => { assert.ok(s.includes(from), from); return s.replaceAll(from, to); };
  return [["令和5年4月30日", "令和9年4月30日"], ["202690", "902690"], ["水野　喜徳", "水野　花"], ["よしのり", "はな"]].reduce((s, [from, to]) => swap(s, from, to), html("roster.html"));
};
const published = (run: GunmaRun, fetchedOn: string): PublishedRoster => ({
  fetchedOn,
  firstVoteOn: run.rollCalls.map((rc) => rc.date).sort()[0],
  members: run.roster.members.map((row) => ({ row, texts: new Set(run.rollCalls.flatMap((rc) => rc.votes.filter((v) => v.memberId === row.id).map((v) => v.nameText))) })),
});
const JUNE_2027 = "2027-06-04T20:30:00.000Z";

test("群馬: 初めて取り込むとき、いまの任期より前の採決には、いまの名簿を当てない", async () => {
  const run2026 = await run(stub({ "令和8年第3回定例会": [722330] }, elected()), 1);
  assert.throws(() => keepFormerMembers(undefined, run2026, JUNE_2027), /任期（2027-04-30 から）より前/);
});

test("群馬: 改選のあとも、公開済みの採決は残る。前の任期の票は、落ちた人に残り、新人には付かない", async () => {
  const before = await run(stub({ "令和8年第3回定例会": [722330] }), 1);
  const after = await run(stub({ "令和8年第3回定例会": [722330] }, elected()), 1);
  const now = keepFormerMembers(published(before, "2027-04-05"), after, JUNE_2027);
  const owners = (rcs: typeof before.rollCalls) => rcs.map((rc) => rc.votes.map((v) => v.memberId));
  assert.notDeepEqual(owners(after.rollCalls), owners(before.rollCalls), "取得部だけでは、落ちた人の票が分からなくなる");
  assert.deepEqual(owners(now.rollCalls), owners(before.rollCalls));
  assert.deepEqual(now.roster.members.filter((m) => m.district === "吾妻郡" && m.name.startsWith("水野")).map((m) => [m.id, m.name, m.current]), [["p_10_902690", "水野 花", true], ["p_10_202690", "水野 喜徳", false]]);
});

test("群馬: 改選のあとも、公開済みの最古より前の採決は新しく集めない", async () => {
  const before = await run(stub({ "令和8年第3回定例会": [722330] }), 1);
  const deeper = await run(stub({ "令和8年第3回定例会": [722330], "令和7年第3回定例会": [680222] }, elected()), 2);
  assert.throws(() => keepFormerMembers(published(before, "2027-04-05"), deeper, JUNE_2027), /任期（2027-04-30 から）より前/);
});
