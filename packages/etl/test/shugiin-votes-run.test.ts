import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Bill, Member, RollCall } from "@seiji-kiroku/shared";
import type { ShugiinRollCall } from "../src/sources/shugiin-votes.ts";
import { runEtl, type EtlRun } from "./shugiin-etl-run.ts";

/** 本物の `cli.ts` を続けて走らせ、衆院の記名投票が本人の記録になり、次の日も、回次が変わっても残ることを見る。 */
const member = (id: string, name: string, session: number): Member => ({
  id, name, kana: "かな", house: "shugiin", sourceUrl: "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm",
  terms: [{ house: "shugiin", group: "日本維新の会", district: "岡山1", from: "", sessionFrom: session }],
});
const roster = (session: number) => [member("h_kou", "甲", session), member("h_otsu", "乙", session)];
const vote: ShugiinRollCall = {
  rollCall: {
    id: "221-0313-h001", house: "shugiin", session: 221, date: "2026-03-13", title: "予算外一案", totals: { total: 3, yes: 2, no: 1 }, groups: [],
    votes: [["甲", "賛成"], ["名簿に無い人", "賛成"], ["乙", "反対"]].map(([nameText, value]) => ({ memberId: "", nameText, group: "", value }) as RollCall["votes"][number]),
    sourceUrl: "https://kokkai.ndl.go.jp/txt/122105254X00620260313/43",
  },
  decision: "可決", subjects: ["予算", "暫定予算"],
};
const bill = (number: number, title: string): Bill => ({
  id: `221-予算-${number}`, session: 221, kind: "予算", number, title, house: "shugiin", received: { shugiin: "2026-02-20" },
  sourceUrl: `https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/${number}.htm`,
});
const day = (sessions: number[], extra: Partial<EtlRun> = {}): EtlRun => ({
  sessions, roster: roster(Math.max(...sessions)), asOf: "2026-12-28", speeches: [], bills: [bill(1, "予算"), bill(2, "暫定予算")], shugiinVotes: [vote],
  dietSessions: [{ session: 221, convened: "2026-02-18" }, { session: 222, convened: "2026-10-20" }], ...extra,
});

for (const [name, runs] of [
  ["初めて載る日", [day([221])]],
  ["会議録が遅れて載る", [day([221], { shugiinVotes: [] }), day([221])]],
  ["次の日に取り直す", [day([221]), day([221])]],
  ["第222回だけを取り、第221回は引き継ぐ", [day([221]), day([222], { shugiinVotes: [] })]],
] satisfies [string, EtlRun[]][]) {
  test(`衆院の記名投票: ${name}`, async () => {
    const { members, index, rollCalls, data } = await runEtl(runs);
    assert.deepEqual(rollCalls.map((r) => [r.id, r.house, r.result]), [["221-0313-h001", "shugiin", "可決（賛成 2・反対 1）"]]);
    const votesOf = (who: string) => members[who].timeline.flatMap((e) => (e.kind === "vote" ? [[e.value, e.title, e.groupValue]] : []));
    assert.deepEqual([votesOf("甲"), votesOf("乙")], [[["賛成", "予算外一案", undefined]], [["反対", "予算外一案", undefined]]]);
    assert.equal(index.find((m) => m.id === "h_kou")?.counts.rollcalls, 1);
    const detail = JSON.parse(await readFile(join(data, "rollcalls/221/221-0313-h001.json"), "utf8")) as RollCall;
    assert.deepEqual([detail.billIds, detail.votes.map((v) => v.memberId)], [["221-予算-1", "221-予算-2"], ["h_kou", "", "h_otsu"]]);
    assert.match(await readFile(join(data, "unmatched/221.json"), "utf8"), /名簿に無い人/);
  });
}

test("載せた記名投票が次の日に消えたら、公開せずに止める", async () => {
  await assert.rejects(runEtl([day([221]), day([221], { shugiinVotes: [] })]), /diet-shugiin rollcalls: 2 -> 0/);
});
