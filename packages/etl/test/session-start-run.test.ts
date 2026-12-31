import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bill, Member, RollCall, Speech } from "@seiji-kiroku/shared";
import type { ListedSession } from "../src/sources/diet-sessions.ts";
import { checkAfter, type EtlRun, runEtl } from "./shugiin-etl-run.ts";

/**
 * 第222回の閉会から第223回の始まりまで、本物の `cli.ts` を日ごとに流す。
 * 始まったばかりの国会には、参院の投票結果一覧のページも会議録も無い。第223回の召集日は仮の日付（2027-01-01 の時点で未定）。
 */
const CONVENED = "2027-01-10";
const CLOSED: ListedSession[] = [{ session: 222, convened: "2026-10-05", closes: "2026-12-23" }, { session: 221, convened: "2026-02-18", closes: "2026-07-25" }];
const OPENED: ListedSession[] = [{ session: 223, convened: CONVENED }, ...CLOSED];

const member = (id: string, group: string): Member => ({
  id: `h_${id}`, name: `議員${id}`, kana: "ぎいん", house: "shugiin", sourceUrl: "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm",
  terms: [{ house: "shugiin", group, district: "東京1", from: "", sessionFrom: 0, timesElected: 1 }],
});
const speech = (session: number, id: string, date: string): Speech => ({
  id: `1${session}_${id}_${date}`, session, speakerText: `議員${id}`, house: "shugiin", meeting: "本会議 第1号", date, excerpt: "発言", chars: 2, sourceUrl: `https://kokkai.ndl.go.jp/txt/1${session}05254X00120261101/1`,
});
const bill = (session: number): Bill => ({
  id: `${session}-閣法-1`, session, kind: "閣法", number: 1, title: "法案", house: "shugiin", received: { shugiin: session === 222 ? "2026-10-20" : CONVENED },
  shugiinGroupStance: { stanceText: "多数", yes: ["日本維新の会", "無所属"], no: ["日本共産党"], date: session === 222 ? "2026-12-01" : "2027-01-20" },
  sourceUrl: `https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/1DE${session}.htm`,
});
const vote = (session: number, date: string): RollCall => {
  const id = `${session}-${date.slice(5).replace("-", "")}-v001`;
  return {
    id, session, date, title: "採決", totals: { total: 1, yes: 1, no: 0 }, groups: [{ group: "自由民主党・無所属の会", size: 1, yes: 1, no: 0 }],
    votes: [{ memberId: "", nameText: "一 郎", group: "自由民主党・無所属の会", value: "賛成" }], sourceUrl: `https://www.sangiin.go.jp/japanese/touhyoulist/${session}/${id}.htm`,
  };
};

const STAY = member("残留", "日本共産党");
/** 会期の終わりの 222 回。 */
const AUTUMN: EtlRun = {
  sessions: [222], roster: [STAY, member("移籍", "日本共産党"), member("辞職", "日本共産党")], asOf: "2026-12-20", dietSessions: CLOSED,
  speeches: [speech(222, "残留", "2026-11-01")], bills: [bill(222)], rollCalls: [vote(222, "2026-12-01")],
};
/** 閉会中に、会派の変更・辞職・繰り上げ当選が 1 人ずつ載った名簿。 */
const RECESS: EtlRun = { ...AUTUMN, roster: [STAY, member("移籍", "日本維新の会"), member("繰上", "日本維新の会")], asOf: "2027-01-05" };
/** 召集日。議案と名簿だけが新しい。 */
const OPENING: EtlRun = { ...RECESS, sessions: [222, 223], dietSessions: OPENED, bills: [bill(222), bill(223)], noVoteList: [223] };

const summary = async (runs: EtlRun[]) => {
  const { members, rollCalls } = await runEtl(runs);
  const people = Object.values(members).filter((m) => m.house === "shugiin").map((m) => [m.name, {
    current: m.current, terms: m.terms.map((t) => [t.group, t.sessionFrom, t.sessionTo]),
    stances: m.timeline.flatMap((e) => (e.kind === "stance" ? [`${e.billId} ${e.group} ${e.stance}`] : [])).sort(), speeches: m.speeches.map((s) => s.speechId),
  }]);
  return { people: Object.fromEntries(people) as Record<string, { current?: boolean; terms: unknown[]; stances: string[]; speeches: string[] }>, rollCalls: rollCalls.map((r) => r.id) };
};
const COMMUNIST_222 = "222-閣法-1 日本共産党 反対";

test("閉会中に会派が変わっても、終わった国会の会派と「会派の態度」は変わらない。辞職は載せ、新しい人は次の国会まで待つ", async () => {
  const { people } = await summary([AUTUMN, RECESS, RECESS]);
  assert.deepEqual(people["議員移籍"], { current: true, terms: [["日本共産党", 222, 222]], stances: [COMMUNIST_222], speeches: [] });
  assert.equal(people["議員辞職"].current, false);
  assert.deepEqual(people["議員辞職"].stances, [COMMUNIST_222]);
  assert.equal(people["議員繰上"], undefined);
});

test("会期の終わりまでに出た名簿と、その国会に当てる最初の名簿（すぐ閉会した国会を含む）は、これまでどおり当てる", async () => {
  const during = await summary([AUTUMN, { ...RECESS, asOf: "2026-12-23" }]);
  assert.deepEqual(during.people["議員移籍"].terms, [["日本維新の会", 222, 222]]);
  const first = await summary([{ ...AUTUMN, asOf: "2026-09-28" }, RECESS]);
  assert.deepEqual(first.people["議員移籍"].terms, [["日本維新の会", 222, 222]]);
  const short = [{ session: 223, convened: CONVENED, closes: "2027-01-12" }, ...CLOSED];
  const next = await summary([AUTUMN, { ...RECESS, asOf: "2027-01-11" }, { ...OPENING, asOf: "2027-01-15", dietSessions: short }]);
  assert.deepEqual(next.people["議員移籍"].terms, [["日本維新の会", 223, 223], ["日本共産党", 222, 222]]);
});

test("召集日: 投票結果一覧と会議録が無くても公開し、前の国会の記録を残し、新しい会派は新しい国会から当てる", async () => {
  const { people, rollCalls } = await summary([AUTUMN, RECESS, OPENING]);
  assert.deepEqual(rollCalls, ["222-1201-v001"]);
  assert.deepEqual(people["議員残留"].speeches, ["1222_残留_2026-11-01"]);
  assert.deepEqual(people["議員移籍"], { current: true, terms: [["日本維新の会", 223, 223], ["日本共産党", 222, 222]], stances: [COMMUNIST_222, "223-閣法-1 日本維新の会 賛成"], speeches: [] });
  assert.deepEqual(people["議員繰上"].terms, [["日本維新の会", 223, 223]]);
  const check = await checkAfter([AUTUMN, RECESS, OPENING], OPENING);
  assert.deepEqual([check.code, /::warning::第223回の参議院の投票結果一覧がまだ無い/.test(check.log)], [0, true]);
});

test("始まったあとに遅れて出た前の国会の採決と発言も、新しい国会の採決と一緒に載る", async () => {
  const late: EtlRun = { ...OPENING, noVoteList: [], rollCalls: [...OPENING.rollCalls!, vote(222, "2026-12-23"), vote(223, "2027-01-20")], speeches: [...OPENING.speeches, speech(222, "移籍", "2026-12-23"), speech(223, "繰上", CONVENED)] };
  const { people, rollCalls } = await summary([AUTUMN, RECESS, OPENING, late]);
  assert.deepEqual([...rollCalls].sort(), ["222-1201-v001", "222-1223-v001", "223-0120-v001"]);
  assert.deepEqual([people["議員移籍"].speeches, people["議員繰上"].speeches], [["1222_移籍_2026-12-23"], [`1223_繰上_${CONVENED}`]]);
});
