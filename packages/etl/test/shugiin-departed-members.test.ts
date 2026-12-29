import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bill, Member, Speech } from "@seiji-kiroku/shared";
import { continueShugiinRoster, MAX_VANISHED, type PreviousShugiin } from "../src/shugiin-roster.ts";
import { type EtlRun, runEtl } from "./shugiin-etl-run.ts";

/**
 * 衆院の名簿から外れた人が、記録ごと消えないこと（#1045）。
 *
 * 名簿は「現在」の 1 枚しか公開されない。渡辺 孝一が外れた日、ページと記録（議案 1・発言 5・委員会 2・会派の態度 105）が消えた。
 */
const GROUP = "自由民主党・無所属の会";
const person = (n: number, timesElected: number, district = `東京${n}`): Member => ({
  id: `h_${n}`, name: `議員${n}`, kana: "ぎいん", house: "shugiin",
  sourceUrl: "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm",
  terms: [{ house: "shugiin", group: GROUP, district, from: "", sessionFrom: 0, timesElected }],
});
const people = (from: number, to: number, timesElected: number): Member[] =>
  Array.from({ length: to - from + 1 }, (_, i) => person(from + i, timesElected));
const speech = (session: number, n: number, date: string): Speech => ({
  id: `1${session}05254X001_${n}_${date}`, session, memberId: "", speakerText: `議員${n}`, group: GROUP, house: "shugiin",
  meeting: "本会議 第1号", date, excerpt: "抜粋", chars: 10, sourceUrl: `https://kokkai.ndl.go.jp/txt/1${session}05254X00120261101/1`,
});
const bill = (number: number, received: string): Bill => ({
  id: `222-衆法-${number}`, session: 222, kind: "衆法", number, title: `法案${number}`, house: "shugiin", received: { shugiin: received },
  shugiinGroupStance: { stanceText: "多数", yes: [GROUP], no: [] },
  sourceUrl: `https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/1DE000${number}.htm`,
});

const SPEECHES = people(1, 40, 1).map((_, i) => speech(222, i + 1, "2026-11-01"));
const BEFORE: EtlRun = { sessions: [222], roster: people(1, 40, 3), asOf: "2026-11-01", speeches: SPEECHES, bills: [bill(1, "2026-10-20")] };
/** 3 番が会期の途中で外れ、そのあとに 2 本目の議案の態度が公表された日。 */
const ONE_LEFT: EtlRun = { ...BEFORE, roster: BEFORE.roster.filter((m) => m.id !== "h_3"), asOf: "2026-11-20", bills: [bill(1, "2026-10-20"), bill(2, "2026-11-25")] };
/** 総選挙で 1〜10 番（3 番を除く）が残り、41〜71 番が初当選した。 */
const ELECTED = [...people(1, 10, 4).filter((m) => m.id !== "h_3"), ...people(41, 71, 1)];
const AFTER_ELECTION: EtlRun = { ...ONE_LEFT, roster: ELECTED, asOf: "2027-02-18", bills: ONE_LEFT.bills!.map((b) => ({ ...b, status: "成立" })) };
const NEXT_SESSION: EtlRun = { ...AFTER_ELECTION, sessions: [222, 223], speeches: [...SPEECHES, speech(223, 41, "2027-03-01"), speech(223, 1, "2027-03-01")] };
const shugiinCount = { assemblyId: "diet-shugiin" };

test("#1045 会期の途中で外れた人は、記録ごと元職として残る。次の日も同じ", async () => {
  const { members, byAssembly } = await runEtl([BEFORE, ONE_LEFT, ONE_LEFT]);
  const left = members["議員3"];
  assert.equal(left.current, false);
  assert.equal(left.lastListedAsOf, "2026-11-01");
  assert.equal(left.departure, undefined);
  assert.equal(left.speeches.length, 1);
  assert.deepEqual(byAssembly.find((a) => a.assemblyId === "diet-shugiin"), { ...shugiinCount, current: 39, total: 40 });
});

test("#1045 外れたあとの「会派の態度」は元職に付かない。外れる前の行は残る", async () => {
  const { members } = await runEtl([BEFORE, ONE_LEFT, NEXT_SESSION]);
  const stances = (name: string) => members[name].timeline.flatMap((e) => (e.kind === "stance" ? [e.billId] : [])).sort();
  assert.deepEqual(stances("議員1"), ["222-衆法-1", "222-衆法-2"]);
  assert.deepEqual(stances("議員3"), ["222-衆法-1"]);
  assert.ok(members["議員3"].timeline.every((e) => e.kind === "stance" && e.status === "成立"), "審議状況は今の議案の値にする");
});

test("#1045 総選挙で 31 人が入れ替わっても、外れた人の記録は残り、現職は新しい名簿の人数になる", async () => {
  const { members, byAssembly } = await runEtl([BEFORE, NEXT_SESSION]);
  assert.deepEqual(byAssembly.find((a) => a.assemblyId === "diet-shugiin"), { ...shugiinCount, current: 40, total: 71 });
  const lost = Object.values(members).filter((m) => m.house === "shugiin" && !m.current);
  assert.equal(lost.length, 31);
  assert.ok(lost.every((m) => m.lastListedAsOf === "2026-11-01" && m.speeches.length === 1 && m.terms.every((t) => t.sessionTo === 222)));
});

test("#1045 次の国会を取り込むまで、総選挙のあとの名簿を前の国会に当てない", async () => {
  const held = await runEtl([BEFORE, AFTER_ELECTION]);
  assert.deepEqual(held.byAssembly.find((a) => a.assemblyId === "diet-shugiin"), { ...shugiinCount, current: 40, total: 40 });
  assert.equal(held.members["議員41"], undefined);
  const { members } = await runEtl([BEFORE, AFTER_ELECTION, NEXT_SESSION]);
  assert.deepEqual(members["議員41"].terms.map((t) => [t.sessionFrom, t.sessionTo]), [[223, 223]]);
  assert.deepEqual(members["議員41"].timeline, []);
  assert.equal(members["議員11"].lastListedAsOf, "2026-11-01");
});

test("#1045 戻ってきた人は 1 人のままで、元職の印が消え、居なかった国会は在職にならない", async () => {
  const back: EtlRun = { ...NEXT_SESSION, sessions: [223, 224], roster: [...ELECTED, person(3, 4)], asOf: "2027-06-01" };
  const { members, index } = await runEtl([BEFORE, NEXT_SESSION, back]);
  assert.equal(index.filter((m) => m.name === "議員3").length, 1);
  const m = members["議員3"];
  assert.equal(m.current, true);
  assert.equal(m.lastListedAsOf, undefined);
  assert.equal(m.speeches.length, 1);
  assert.deepEqual(m.terms.map((t) => [t.sessionFrom, t.sessionTo, t.timesElected]), [[224, 224, 4], [222, 222, 3]]);
});

test("#1045 次の国会までに外れた大臣の役職は消えない", async () => {
  const posts: EtlRun["posts"] = [{ kind: "閣僚等", roles: ["総務大臣"], name: "議員20", kana: "ぎいん", house: "shugiin",
    effectiveDate: "2026-09-17", effectiveDateText: "令和８年９月１７日発足", sourceUrl: "https://www.kantei.go.jp/jp/105/meibo/index.html" }];
  const { members } = await runEtl([{ ...BEFORE, posts }, { ...NEXT_SESSION, posts }, { ...NEXT_SESSION, posts }]);
  assert.equal(members["議員20"].current, false);
  assert.deepEqual(members["議員20"].timeline.flatMap((e) => (e.kind === "cabinetRole" ? [e.role] : [])), ["総務大臣"]);
});

const PREVIOUS: PreviousShugiin = { session: 222, asOf: "2026-11-01", members: people(1, 40, 3).map((m) => ({ ...m, current: true, terms: [{ ...m.terms[0], sessionFrom: 222, sessionTo: 222 }] })) };
const next = (members: Member[], session = 222, previous = PREVIOUS) => () => continueShugiinRoster(previous, { asOf: "2026-12-01", members }, session);

test("#1045 総選挙でないのに大勢が消えた名簿は、取り漏れとして止める", () => {
  assert.doesNotThrow(next(people(1, 40 - MAX_VANISHED, 3)));
  assert.throws(next(people(1, 40 - MAX_VANISHED - 1, 3)), /名簿の取り漏れとみなして止める/);
  assert.throws(next(people(1, 40 - MAX_VANISHED - 1, 3), 223), /名簿の取り漏れとみなして止める/);
});

test("#1045 総選挙のあとの名簿でも、全体の人数が大きく減っていれば止める", () => {
  assert.doesNotThrow(next(ELECTED, 223));
  assert.throws(next(ELECTED.slice(0, 40 - MAX_VANISHED - 1), 223), /名簿の取り漏れとみなして止める/);
});

test("#1045 当選回数がつながらない同姓同名の人は、前の人の記録を付けずに止める", () => {
  const left = continueShugiinRoster(PREVIOUS, { asOf: "2026-12-01", members: people(2, 40, 3) }, 222);
  const after = { ...left, session: 222 };
  assert.throws(next([person(1, 1), ...people(2, 40, 3)], 222, after), /別人かもしれない人が 1 人いる.*h_1/);
  assert.throws(next([person(1, 3, "北海道1"), ...people(2, 40, 3)], 222, after), /別人かもしれない/);
  assert.doesNotThrow(next([person(1, 3), ...people(2, 40, 3)], 222, after), "1 日だけ載っていなかった人は同じ人として戻る");
});
