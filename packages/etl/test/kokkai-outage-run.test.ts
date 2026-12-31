import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatasetMeta, House, Member, Nomination, RollCall, Speech } from "@seiji-kiroku/shared";
import type { CommitteeMeeting } from "../src/sources/kokkai-attendance.ts";
import type { CommitteeRoster } from "../src/sources/kokkai-committee.ts";
import type { ShugiinRollCall } from "../src/sources/shugiin-votes.ts";
import { checkAfter, runEtl, type EtlRun } from "./shugiin-etl-run.ts";

/**
 * 会議録 API が止まった日に、本物の `cli.ts` を流し、会議録の記録は前の日のまま、ほかの記録は新しくなることを見る。
 * 止まった日の会議録には、前の日に無い記録を必ず足す。途中まで取れた分が混ざれば、ここに出る。
 */
const roster: Member[] = [["h_kou", "甲"], ["h_otsu", "乙"]].map(([id, name]) => ({
  id, name, kana: "かな", house: "shugiin", sourceUrl: "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm",
  terms: [{ house: "shugiin", group: "日本維新の会", district: "岡山1", from: "", sessionFrom: 221 }],
}) as Member);
const DATE = "2026-03-13";
const record = (id: string) => `https://kokkai.ndl.go.jp/txt/${id}/1`;
const speech = (n: number, house: House, speakerText: string): Speech => ({
  id: `S${n}`, session: 221, speakerText, house, meeting: `予算委員会 第${n}号`, date: DATE, excerpt: "発言", chars: 2, sourceUrl: record(`S${n}`),
});
const attended = (n: number, nameText: string): CommitteeMeeting => ({
  id: `A${n}`, session: 221, meeting: `農林水産委員会 第${n}号`, date: DATE, attendees: [{ role: "発議者", nameText }], bills: [{ billId: "221-参法-1", title: "法律案" }], sourceUrl: record(`A${n}`),
});
const sat = (n: number, house: House, role: string, nameText: string): CommitteeRoster => ({
  id: `R${n}`, session: 221, house, meeting: `内閣委員会 第${n}号`, date: DATE, members: [{ role, nameText }], sourceUrl: record(`R${n}`),
});
const vote = (n: number): ShugiinRollCall => ({
  rollCall: {
    id: `221-0313-h00${n}`, house: "shugiin", session: 221, date: DATE, title: `予算${n}`, totals: { total: 3, yes: 2, no: 1 }, groups: [],
    votes: [["甲", "賛成"], ["名簿に無い人", "賛成"], ["乙", "反対"]].map(([nameText, value]) => ({ memberId: "", nameText, group: "", value }) as RollCall["votes"][number]),
    sourceUrl: "https://kokkai.ndl.go.jp/txt/122105254X00620260313/43",
  },
  decision: "可決", subjects: [],
});
/** 会期に日付が無いので、載せずに `misfiled-rollcalls.json` に理由を残す採決。 */
const misfiledVote: ShugiinRollCall = { ...vote(9), rollCall: { ...vote(9).rollCall, id: "221-0110-h001", date: "2026-01-10" } };
const sangiinVote = (n: number): RollCall => ({
  id: `221-0313-v00${n}`, session: 221, date: DATE, title: `参院の採決${n}`, totals: { total: 1, yes: 1, no: 0 },
  groups: [{ group: "自由民主党・無所属の会", size: 1, yes: 1, no: 0 }],
  votes: [{ memberId: "", nameText: "一 郎", group: "自由民主党・無所属の会", value: "賛成" }], sourceUrl: `https://www.sangiin.go.jp/japanese/touhyoulist/221/221-0313-v00${n}.htm`,
});
/** 1 人目が甲（参院は一郎）、2 人目は名簿に無い人。 */
const nomination = (house: House, n: number): Nomination => ({
  id: `221-0218-${house === "sangiin" ? "v" : "n"}00${n}`, house, session: 221, date: "2026-02-18", title: `内閣総理大臣の指名${n}`, total: 2,
  tallies: [{ ballot: "候補", count: 1 }, { ballot: "白票", count: 1 }],
  votes: [[house === "sangiin" ? "一 郎" : "甲", "候補"], ["名簿に無い人", "白票"]].map(([nameText, ballot]) => ({ memberId: "", nameText, group: house === "sangiin" ? "自由民主党・無所属の会" : "", ballot })),
  sourceUrl: house === "sangiin" ? `https://www.sangiin.go.jp/japanese/touhyoulist/221/221-0218-v00${n}.pdf` : `https://kokkai.ndl.go.jp/txt/122105254X00120260218/${n}`,
});
const before = {
  shugiinVotes: [vote(1), misfiledVote],
  speeches: [speech(1, "sangiin", "一郎"), speech(2, "sangiin", "甲"), speech(3, "shugiin", "乙"), speech(4, "shugiin", "名簿に無い人")],
  attendance: [attended(1, "一郎"), attended(2, "名簿に無い人")],
  rosters: [sat(1, "sangiin", "委員長", "一郎"), sat(2, "shugiin", "理事", "甲"), sat(3, "shugiin", "委員", "名簿に無い人")],
  nominations: [nomination("shugiin", 1), nomination("sangiin", 1)],
};
const after = {
  shugiinVotes: [...before.shugiinVotes, vote(2)],
  speeches: [...before.speeches, speech(5, "sangiin", "一郎"), speech(6, "shugiin", "名簿に無い人")],
  attendance: [...before.attendance, attended(3, "一郎")],
  rosters: [...before.rosters, sat(4, "sangiin", "委員長", "一郎"), sat(5, "shugiin", "委員", "乙")],
  nominations: [...before.nominations, nomination("shugiin", 2), nomination("sangiin", 2)],
};
const day = (extra: Partial<EtlRun>): EtlRun => ({
  sessions: [221], roster, asOf: "2026-12-28", dietSessions: [{ session: 221, convened: "2026-02-18" }], rollCalls: [sangiinVote(1)], ...before, ...extra,
});
const first = day({});
const next = { rollCalls: [sangiinVote(1), sangiinVote(2)], ...after };
/** 1 回次の取得は 7 回（記名投票・首相の指名・発言 2・発議者・役職 2）。 */
const CALLS = 7;

async function published(runs: EtlRun[]) {
  const { data, members, rollCalls } = await runEtl(runs);
  const json = async (file: string): Promise<unknown> => JSON.parse(await readFile(join(data, file), "utf8"));
  const nominations = (await json("nominations.json")) as Nomination[];
  const kokkai = {
    nominations: nominations.filter((n) => n.house === "shugiin"),
    timeline: Object.values(members).map((m) => [m.name, m.speeches, m.timeline.filter((e) => e.sourceUrl.startsWith("https://kokkai.ndl.go.jp/"))]),
    rollCalls: await Promise.all(rollCalls.filter((r) => r.house === "shugiin").map(async (r) => [r, await json(`rollcalls/221/${r.id}.json`)])),
    misfiled: await json("misfiled-rollcalls.json"),
    unmatched: await Promise.all(["unmatched.json", "unmatched/221.json"].map(async (file) => ((await json(file)) as { rollCallId?: string }[]).filter((u) => !u.rollCallId?.includes("-v00")))),
  };
  const meta = (await json("meta.json")) as DatasetMeta;
  const dates = (fromKokkai: boolean) => [...new Set(meta.sources.filter((s) => s.kind !== "cabinet" && s.url.startsWith("https://kokkai.ndl.go.jp/") === fromKokkai).map((s) => s.fetchedAt))];
  const sangiin = [...rollCalls, ...nominations].filter((r) => r.house !== "shugiin").map((r) => r.id).sort();
  return { kokkai, sangiin, meta, dates };
}

for (const answered of [...Array(CALLS).keys()]) {
  test(`${answered} 回答えたあと止まった日: 会議録の記録は前の日と一致し、参院の採決は増え、取得日時を分けて書く`, async () => {
    const [old, now] = [await published([first]), await published([first, day({ ...next, kokkaiStopsAfter: answered })])];
    // 比べる記録が空でないこと
    for (const kind of ["speech", "vote", "attendance", "committeeRole"]) assert.ok(JSON.stringify(old.kokkai.timeline).includes(`"kind":"${kind}"`), kind);
    assert.deepEqual(old.kokkai.nominations.map((n) => n.votes.map((v) => v.memberId)), [["h_kou", ""]]);
    assert.equal((old.kokkai.misfiled as unknown[]).length, 1);
    assert.deepEqual(now.kokkai, old.kokkai);
    assert.deepEqual(now.sangiin, ["221-0218-v001", "221-0218-v002", "221-0313-v001", "221-0313-v002"]);
    assert.notEqual(now.meta.fetchedAt, old.meta.fetchedAt);
    assert.deepEqual([now.dates(false), now.dates(true)], [[now.meta.fetchedAt], [old.meta.fetchedAt]]);
  });
}

test("止まった日が続いても前の記録を失わず、戻った日に、止まらなかったときと同じ記録になる", async () => {
  const down = day({ ...next, kokkaiStopsAfter: 0 });
  const old = await published([first]);
  const second = await published([first, down, down]);
  assert.deepEqual([second.kokkai, second.dates(true)], [old.kokkai, [old.meta.fetchedAt]]);
  const [back, healthy] = [await published([first, down, down, day(next)]), await published([first, day(next)])];
  assert.deepEqual(back.kokkai, healthy.kokkai);
  assert.notDeepEqual(back.kokkai, old.kokkai);
  assert.deepEqual(back.dates(true), [back.meta.fetchedAt]);
});

test("前回の記録が無い回次で止まったら、0 件と公開せずに止める", async () => {
  const session = (n: number) => ({ dietSessions: [{ session: 221, convened: "2026-02-18" }, { session: 222, convened: "2026-10-20" }], sessions: n === 221 ? [221] : [221, 222] });
  await assert.rejects(runEtl([day({ ...session(221), kokkaiStopsAfter: 0 })]), /引き継げる前回の会議録の記録が無い/);
  await assert.rejects(runEtl([day(session(221)), day({ ...session(222), kokkaiStopsAfter: 0 })]), /第222回は、引き継げる前回の会議録の記録が無い/);
});

test("公開のあとの照合は、会議録の記録が古い日だけ赤になり、止まっている API に取りに行かない", async () => {
  const stale = await checkAfter([first, day({ ...next, kokkaiStopsAfter: 0 })], day({ kokkaiStopsAfter: 0, rollCalls: [] }));
  assert.equal(stale.code, 1);
  assert.match(stale.log, /::error::国会会議録検索システムが止まっていたので、発言・委員会・衆議院の記名投票と首相の指名は \d{4}-\d\d-\d\dT\S+ に取得した分のまま公開した/);
  assert.match(stale.log, /照合: data\/ の最新は第221回/);
  const fresh = await checkAfter([first], day({ rollCalls: [] }));
  assert.deepEqual([fresh.code, /::error::/.test(fresh.log)], [0, false]);
  const unread = await checkAfter([first], day({ rollCalls: [], unreadNomination: "票数が違う: https://example.com/" }));
  assert.equal(unread.code, 1);
  assert.match(unread.log, /::error::衆議院の首相の指名が読めず、載せていない: 票数が違う/);
});

test("首相の指名: 取り直さない回次の分も残る。載っていた投票が消えるなら、公開せずに止める", async () => {
  const convened = { dietSessions: [{ session: 221, convened: "2026-02-18" }, { session: 222, convened: "2026-10-20" }] };
  const { data } = await runEtl([day(convened), day({ ...convened, sessions: [222], nominations: [] })]);
  const rows = JSON.parse(await readFile(join(data, "nominations.json"), "utf8")) as Nomination[];
  assert.deepEqual(rows.map((n) => [n.id, n.votes[0].memberId]), [["221-0218-v001", "m_fixture"], ["221-0218-n001", "h_kou"]]);
  await assert.rejects(runEtl([first, day({ nominations: [nomination("shugiin", 1)] })]), /221-0218-v001: 1 -> 0/);
  await assert.rejects(runEtl([first, day({ nominations: [nomination("sangiin", 1)] })]), /221-0218-n001: 1 -> 0/);
});
