import { readFile } from "node:fs/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bill, GroupChange, Member, Speech } from "@seiji-kiroku/shared";
import { matchSpeeches } from "../src/match-speeches.ts";
import { SHUGIIN_GROUPS } from "../src/sources/shugiin-groups.ts";
import { groupChangesOf, groupChangeViolations, narrowGroupChanges, stanceOf } from "../src/shugiin-group-changes.ts";
import { checkAfter, type EtlRun, runEtl } from "./shugiin-etl-run.ts";

/** 会期の途中で会派が変わった衆院議員の「会派の態度」は、議決の日に居た会派のものだけを出す。 */
const [JIMIN, ISHIN, KYOSAN] = ["自由民主党・無所属の会", "日本維新の会", "日本共産党"];
const member = (name: string, group: string, extra: Partial<Member> = {}): Member => ({
  id: `h_${name}`, name: `議員${name}`, kana: "ぎいん", house: "shugiin", sourceUrl: "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm",
  terms: [{ house: "shugiin", group, district: "東京1", from: "", sessionFrom: 223, timesElected: 1 }], ...extra,
});
const bill = (number: number, date: string): Bill => ({
  id: `223-閣法-${number}`, session: 223, kind: "閣法", number, title: "法案", house: "shugiin", received: { shugiin: "2027-01-20" },
  shugiinGroupStance: { stanceText: "多数", yes: [JIMIN], no: [ISHIN, KYOSAN], date },
  sourceUrl: `https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/1DE000${number}.htm`,
});
const speech = (name: string, group: string, date: string): Speech => ({
  id: `1223_${name}_${date}`, session: 223, speakerText: `議員${name}`, group, house: "shugiin", meeting: "予算委員会 第1号", date, excerpt: "発言", chars: 2,
  sourceUrl: "https://kokkai.ndl.go.jp/txt/122305254X00120270201/1",
});

const BEFORE: EtlRun = {
  sessions: [223], dietSessions: [{ session: 223, convened: "2027-01-20" }], roster: [member("残留", KYOSAN), member("移籍", KYOSAN)], asOf: "2027-02-01", speeches: [],
  bills: [bill(1, "2027-01-28"), bill(2, "2027-02-10")],
};
const AFTER: EtlRun = { ...BEFORE, roster: [member("残留", KYOSAN), member("移籍", JIMIN)], asOf: "2027-03-01", bills: [...BEFORE.bills!, bill(3, "2027-02-25"), bill(4, "2027-03-01")] };
const stances = async (...runs: EtlRun[]) => {
  const { members } = await runEtl(runs);
  const of = (name: string) => Object.fromEntries(members[name].timeline.flatMap((e) => (e.kind === "stance" ? [[e.billId.slice(-1), `${e.group} ${e.stance}`]] : [])));
  return { moved: of("議員移籍"), stayed: of("議員残留"), changes: members["議員移籍"].groupChanges };
};

test("移る前の議決は前の会派、移ったあとは新しい会派で出る。間の、どちらか決められない議決は出さない", async () => {
  const { moved, stayed, changes } = await stances(BEFORE, AFTER, AFTER);
  assert.deepEqual(changes, [{ from: KYOSAN, to: JIMIN, lastSeen: "2027-02-01", firstSeen: "2027-03-01" }]);
  assert.deepEqual(moved, { 1: `${KYOSAN} 反対`, 4: `${JIMIN} 賛成` });
  assert.deepEqual(Object.keys(stayed), ["1", "2", "3", "4"]);
});

test("会議録の発言に付いた会派で、間の議決もどちらの会派か決まる。その回次を取り直さなくなっても残る", async () => {
  const spoken: EtlRun = { ...AFTER, speeches: [speech("移籍", KYOSAN, "2027-02-10"), speech("移籍", JIMIN, "2027-02-25")] };
  const expected = { 1: `${KYOSAN} 反対`, 2: `${KYOSAN} 反対`, 3: `${JIMIN} 賛成`, 4: `${JIMIN} 賛成` };
  assert.deepEqual((await stances(BEFORE, spoken)).moved, expected);
  const nextSession: EtlRun = { ...AFTER, sessions: [224], dietSessions: [{ session: 224, convened: "2027-09-01" }, { session: 223, convened: "2027-01-20", closes: "2027-06-18" }], asOf: "2027-09-01", bills: [], speeches: [] };
  assert.deepEqual((await stances(BEFORE, spoken, nextSession)).moved, expected);
});

/** 対応表に無い会派が現れた日。名簿は略称「新党」、議案のページと公式の一覧は正式名称「新党クラブ」と書く。 */
const NEW_BILLS = AFTER.bills!.map((b) => (b.id.endsWith("4") ? { ...b, shugiinGroupStance: { ...b.shugiinGroupStance!, no: [ISHIN, "新党クラブ"] } } : b));
const LISTED: EtlRun = { ...AFTER, roster: [member("残留", KYOSAN), member("移籍", "新党")], bills: NEW_BILLS, groupNames: { ...SHUGIIN_GROUPS, 新党: "新党クラブ" } };
const UNLISTED: EtlRun = { ...LISTED, groupNames: undefined };
const FULL = { changes: [{ from: KYOSAN, to: "新党クラブ", lastSeen: "2027-02-01", firstSeen: "2027-03-01" }], moved: { 1: `${KYOSAN} 反対`, 4: "新党クラブ 反対" } };
const unnamed = async (...runs: EtlRun[]) => (JSON.parse(await readFile(`${(await runEtl(runs)).data}/unmatched-groups.json`, "utf8")) as { group: string }[]).map((g) => g.group);

test("対応表に無い会派も、公式の一覧に載っていれば、その日から正式名称で出る", async () => {
  const { stayed: _stayed, ...got } = await stances(BEFORE, LISTED);
  assert.deepEqual(got, FULL);
  assert.deepEqual(await unnamed(BEFORE, LISTED), []);
});

test("公式の一覧に載るまでは略称で出し、載った日に正式名称になる。移籍が 2 回にならず、態度の行も落ちない", async () => {
  for (const day of [UNLISTED, { ...LISTED, groupNames: null }]) {
    assert.deepEqual(await unnamed(BEFORE, day), ["新党"]);
    const { stayed: _stayed, ...got } = await stances(BEFORE, day, LISTED);
    assert.deepEqual(got, FULL);
  }
});

test("略称のまま公開した日、対応表に足していない会派がある日、一覧が読めない日は、公開のあとの照合が赤になる", async () => {
  assert.deepEqual(await checkAfter([BEFORE], BEFORE).then(({ code }) => code), 0);
  const red = async (runs: EtlRun[], day: EtlRun) => {
    const { code, log } = await checkAfter(runs, day);
    assert.equal(code, 1);
    return log;
  };
  assert.match(await red([BEFORE, UNLISTED], UNLISTED), /略称のまま公開した: 新党 https/);
  const added = await red([BEFORE, LISTED], LISTED);
  assert.match(added, /対応表に無いか、名前が違う会派がある: 新党＝新党クラブ/);
  assert.doesNotMatch(added, /略称のまま公開した/);
  assert.match(await red([BEFORE], { ...BEFORE, groupNames: null }), /会派の一覧が読めない/);
});

const CHANGED: GroupChange = { from: KYOSAN, to: JIMIN, lastSeen: "2027-02-01", firstSeen: "2027-03-01" };
const spokenIn = (...rows: [string, string][]) => narrowGroupChanges([member("移籍", JIMIN, { groupChanges: [CHANGED] })], rows.map(([group, date]) => ({ ...speech("移籍", group, date), memberId: "h_移籍" })))[0].groupChanges;

test("発言の会派が前後で食い違う・別の会派・別の人のときは、確かめた日を寄せない", () => {
  assert.deepEqual(spokenIn([JIMIN, "2027-02-10"], [KYOSAN, "2027-02-20"]), [CHANGED]);
  assert.deepEqual(spokenIn([JIMIN, "2027-02-10"], [KYOSAN, "2027-02-10"]), [CHANGED]);
  assert.deepEqual(spokenIn([ISHIN, "2027-02-10"], [KYOSAN, "2027-03-20"], [JIMIN, "2027-01-20"]), [CHANGED]);
  assert.deepEqual(spokenIn([KYOSAN, "2027-01-22"], [JIMIN, "2027-03-20"]), [CHANGED], "確かめた日を外へ広げない");
  const other = { ...speech("残留", KYOSAN, "2027-02-10"), memberId: "h_残留" };
  assert.deepEqual(narrowGroupChanges([member("移籍", JIMIN, { groupChanges: [CHANGED] })], [other])[0].groupChanges, [CHANGED]);
});

test("議決の日が分からない議案は、会派が変わった人には出さない。変わっていない人にはこれまでどおり出す", () => {
  const { date: _date, ...undated } = bill(1, "").shugiinGroupStance!;
  assert.equal(stanceOf(member("移籍", JIMIN, { groupChanges: [CHANGED] }), 223, undated), undefined);
  assert.deepEqual(stanceOf(member("残留", KYOSAN), 223, undated), { group: KYOSAN, stance: "反対" });
});

test("改称は移籍ではない。議案のページに書かれた名前で出す", () => {
  const before = member("改称", "中道改革連合・無所属");
  assert.deepEqual(groupChangesOf(before, member("改称", "中道"), { previousAsOf: "2026-09-28", asOf: "2026-12-28", today: "2026-12-29" }), []);
  assert.deepEqual(stanceOf(before, 223, { stanceText: "多数", yes: ["中道"], no: [] }), { group: "中道", stance: "賛成" });
  const listedLater = member("改称", "中道", { groupChanges: [{ from: "中道改革連合・無所属", to: "中道", firstSeen: "2026-12-28" }] });
  assert.deepEqual(stanceOf(listedLater, 223, { stanceText: "多数", yes: ["中道"], no: [], date: "2026-11-06" }), { group: "中道", stance: "賛成" });
});

test("名簿の日付が進まずに会派だけ変わっていたら、取得した日を、新しい会派を確かめた日にする", () => {
  const dates = { previousAsOf: "2027-02-01", asOf: "2027-02-01", today: "2027-03-05" };
  assert.deepEqual(groupChangesOf(member("移籍", KYOSAN), member("移籍", JIMIN), dates), [{ ...CHANGED, firstSeen: "2027-03-05" }]);
  assert.deepEqual(groupChangesOf(member("移籍", KYOSAN, { lastListedAsOf: "2026-06-01" }), member("移籍", JIMIN), dates), [{ ...CHANGED, lastSeen: "2026-06-01", firstSeen: "2027-02-01" }]);
  const again = groupChangesOf(member("移籍", JIMIN, { groupChanges: [{ ...CHANGED, firstSeen: "2027-03-05" }] }), member("移籍", ISHIN), { ...dates, asOf: "2027-03-10", today: "2027-03-11" });
  assert.deepEqual(again[0], { from: JIMIN, to: ISHIN, lastSeen: "2027-03-05", firstSeen: "2027-03-10" });
});

test("記録し始める前の変更: 泉 健太さんは 2 回、野間 健さんは 1 回。次の変更はその上に積む", () => {
  const known = (id: string, group: string) => groupChangesOf({ ...member("", group), id }, { ...member("", group), id }, { asOf: "2027-01-05", today: "2027-01-05" });
  assert.deepEqual(known("h_761d532f90", "志士の会").map((c) => [c.from, c.lastSeen, c.to, c.firstSeen]), [
    ["無所属", "2026-09-24", "志士の会", "2026-09-28"], ["中道改革連合・無所属", "2026-02-18", "無所属", "2026-09-24"],
  ]);
  assert.equal(known("h_160953340c", "立憲民主党・無所属").length, 1);
  assert.deepEqual(known("h_160953340c", "日本維新の会").map((c) => [c.from, c.to]), [["立憲民主党・無所属", "日本維新の会"], ["中道改革連合・無所属", "立憲民主党・無所属"]]);
});

test("同姓同名が居ても、移る前の会派で話した発言は移った本人に付く", () => {
  const moved = member("同名", JIMIN, { groupChanges: [CHANGED] });
  const namesake = { ...member("同名", ISHIN), id: "h_別人" };
  const { speeches } = matchSpeeches([speech("同名", KYOSAN, "2027-01-25"), speech("同名", ISHIN, "2027-01-25"), speech("同名", JIMIN, "2027-01-25")], [moved, namesake]);
  assert.deepEqual(speeches.map((s) => s.memberId), ["h_同名", "h_別人", undefined]);
});

test("順の崩れた記録は公開しない", () => {
  const older: GroupChange = { from: ISHIN, to: KYOSAN, lastSeen: "2026-12-01", firstSeen: "2027-02-01" };
  const violations = (groupChanges: GroupChange[], house: Member["house"] = "shugiin") => groupChangeViolations("m", { ...member("移籍", JIMIN, { groupChanges }), house }).length;
  assert.equal(violations([CHANGED, older]), 0);
  assert.deepEqual([violations([older, CHANGED]), violations([{ ...CHANGED, lastSeen: "2027-03-02" }]), violations([CHANGED, { ...older, to: JIMIN }]), violations([]), violations([CHANGED], "sangiin")], [1, 1, 1, 1, 1]);
});
