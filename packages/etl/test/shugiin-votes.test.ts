import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Bill } from "@seiji-kiroku/shared";
import { rollCallHouseViolations, votedBillIds } from "../src/link-shugiin-votes.ts";
import { matchVotes } from "../src/match-votes.ts";
import { fetchShugiinRollCalls, kanjiCount, parseMeeting, parseVoteSearch } from "../src/sources/shugiin-votes.ts";
import { decodeRosterPage, memberListUrl, parseShugiinMemberList } from "../src/sources/shugiin-members.ts";

/** 会議録 API の実物（2026-12-31 取得。採決に関わる発言だけ残した）。 */
const read = (date: string): string => readFileSync(new URL(`./fixtures/kokkai-meeting-shugiin-${date}.json`, import.meta.url), "utf8");
const parse = (text: string) => parseMeeting(JSON.parse(text), "https://kokkai.ndl.go.jp/api/meeting");
const [dismissal, budget] = parse(read("20260313"));

const roster = Array.from({ length: 10 }, (_, i) => i + 1).flatMap((n) =>
  parseShugiinMemberList(decodeRosterPage(readFileSync(new URL(`./fixtures/shugiin-giin-20260218-${n}.htm`, import.meta.url))), memberListUrl(n), 221));

test("1 日に 2 件ある記名投票を、件名・結果・票数ごと読む", () => {
  assert.deepEqual([dismissal, budget].map(({ rollCall: rc, decision }) => [rc.house, rc.session, rc.date, rc.title, decision, rc.totals, rc.votes.length, rc.sourceUrl]), [
    ["shugiin", 221, "2026-03-13", "予算委員長坂本哲志君解任決議案", "否決", { total: 460, yes: 109, no: 351 }, 460, "https://kokkai.ndl.go.jp/txt/122105254X00620260313/19"],
    ["shugiin", 221, "2026-03-13", "令和八年度一般会計予算外二案", "可決", { total: 459, yes: 350, no: 109 }, 459, "https://kokkai.ndl.go.jp/txt/122105254X00620260313/43"],
  ]);
});

test("可とする議員は賛成、否とする議員は反対。「君」を含む氏名と、空白の無い氏名も切り分ける", () => {
  const valueOf = (name: string) => dismissal.rollCall.votes.find((v) => v.nameText === name)?.value;
  assert.deepEqual(["赤羽 一嘉", "畑野 君枝", "山本ジョージ", "逢沢 一郎", "坂本 哲志"].map(valueOf), ["賛成", "賛成", "賛成", "反対", "反対"]);
  assert.equal(valueOf("森 英介"), undefined, "投票していない議長は、反対でも欠席でもなく、載らない");
});

test("その時点の名簿の全員に、1 人ずつ結び付く。会派は会議録に無いので、食い違いとして数えない", () => {
  for (const { rollCall } of [dismissal, budget]) {
    const matched = matchVotes(rollCall, roster);
    assert.deepEqual([matched.unmatched, matched.groupMismatch], [[], []]);
    assert.equal(new Set(matched.rollCall.votes.map((v) => v.memberId)).size, rollCall.votes.length);
  }
});

test("同姓同名が名簿に 2 人いれば、どちらにも付けず不明にする", () => {
  const twin = { ...roster.find((m) => m.name === "逢沢 一郎")!, id: "h_twin" };
  const { rollCall, unmatched } = matchVotes(dismissal.rollCall, [...roster, twin]);
  assert.equal(rollCall.votes.find((v) => v.nameText === "逢沢 一郎")?.memberId, "");
  assert.deepEqual(unmatched.map((u) => u.nameText), ["逢沢 一郎"]);
});

test("無効票は総数にだけ入る", () => {
  const [vote] = parse(read("20210401"));
  assert.deepEqual([vote.rollCall.totals, vote.rollCall.votes.length], [{ total: 452, yes: 130, no: 321 }, 451]);
});

test("読めない・数が合わない会議録は読まない", () => {
  const broken: [name: string, from: string | RegExp, to: string, error: RegExp][] = [
    ["氏名が 1 人欠ける", "赤羽　　一嘉君　　　", "", /可 109・否 351）と氏名の数（可 108/],
    ["報告の総数が違う", "投票総数　四百六十\\", "投票総数　四百六十一\\", /投票総数 461/],
    ["氏名の一覧の見出しが変わる", /否とする議員の氏名|可とする議員の氏名/g, "賛否", /宣言 2 件と、氏名の一覧 0 件/],
    ["宣言の無い一覧がある", "この採決は記名投票をもって行います", "採決します", /宣言 1 件と、氏名の一覧 2 件/],
    ["議長の宣言が読めない", "右の結果、", "", /議長の宣言/],
    ["委員長の報告が否決", "三案の委員長の報告はいずれも可決であります", "三案の委員長の報告はいずれも否決であります", /委員長の報告/],
  ];
  for (const [name, from, to, error] of broken) {
    const text = read("20260313");
    const changed = text.replace(from, to);
    assert.notEqual(changed, text, name);
    assert.throws(() => parse(changed), error, name);
  }
});

test("検索は、読み切れていなければ止める。まだ会議録の無い回次は 0 件", () => {
  assert.deepEqual(parseVoteSearch({ numberOfRecords: 0 }, "u"), []);
  assert.deepEqual(parseVoteSearch({ numberOfRecords: 2, speechRecord: [{ issueID: "b" }, { issueID: "b" }] }, "u"), ["b"]);
  assert.throws(() => parseVoteSearch({ numberOfRecords: 101, speechRecord: [{ issueID: "b" }] }, "u"), /101/);
});

test("読めない会議録があっても、ほかの会議録の採決は返し、読めないほうを知らせる。応答の形が違えば止める", async (t) => {
  const good = read("20260313");
  let broken = good.replace("赤羽　　一嘉君　　　", "");
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const search = JSON.stringify({ numberOfRecords: 2, speechRecord: [{ issueID: "a" }, { issueID: "b" }] });
    return new Response(url.pathname.endsWith("speech") ? search : url.searchParams.get("issueID") === "a" ? broken : good);
  });
  const unread: string[] = [];
  const rows = await fetchShugiinRollCalls(221, (e) => unread.push(e.message));
  assert.deepEqual([rows.map((r) => r.rollCall.id), unread.length], [["221-0313-h001", "221-0313-h002"], 1]);
  assert.match(unread[0], /可 109・否 351）と氏名の数（可 108.*kokkai\.ndl\.go\.jp\/txt/);
  broken = JSON.stringify({ meetingRecord: [{ nameOfHouse: "衆議院", nameOfMeeting: "本会議" }] });
  await assert.rejects(fetchShugiinRollCalls(221, () => assert.fail("応答の形が違うのは、会議録の書き方の問題ではない")), TypeError);
});

test("漢数字", () => assert.deepEqual(["十", "百九", "三百五十一", "四百六十", "千二"].map(kanjiCount), [10, 109, 351, 460, 1002]));

const bill = (id: string, title: string, received = "2026-02-20", session = 221): Bill =>
  ({ id, title, session, kind: "予算", house: "shugiin", received: { shugiin: received }, sourceUrl: "https://www.shugiin.go.jp/" }) as Bill;
const BUDGETS = [bill("221-予算-1", "令和八年度一般会計予算"), bill("221-予算-2", "令和八年度特別会計予算"), bill("221-予算-3", "令和八年度政府関係機関予算")];

test("「外二案」は、一括して議題とした 3 議案に結び付ける。1 件に決まらない議案には結び付けない", () => {
  assert.deepEqual(budget.subjects, BUDGETS.map((b) => b.title));
  const link = (bills: Bill[]) => votedBillIds(budget.rollCall, budget.subjects, bills);
  assert.deepEqual(link(BUDGETS), ["221-予算-1", "221-予算-2", "221-予算-3"]);
  assert.deepEqual(link([bill("221-予算-9", "令和八年度一般会計予算"), ...BUDGETS]), ["221-予算-2", "221-予算-3"], "同じ件名が 2 件");
  assert.deepEqual(link([bill("220-予算-1", "令和八年度一般会計予算", "2026-01-20", 220)]), [], "別の回次");
  assert.deepEqual(link([bill("221-予算-1", "令和八年度一般会計予算", "2026-03-14")]), [], "採決より後に受理");
  for (const [from, to, name] of [["右三案を一括して議題といたします", "右を議題といたします", "一括の宣言が無い"], ["、令和八年度政府関係機関予算、右三案", "、右三案", "件数が「外二」と合わない"]]) {
    const changed = read("20260313").replace(from, to);
    assert.notEqual(changed, read("20260313"));
    assert.deepEqual(parse(changed)[1].subjects, [], `${name}なら、先頭の議案にも結び付けない`);
  }
});

test("公開前の検査は、票の数・会派・院・出典・議案の食い違いを見つける", () => {
  const rc = { ...matchVotes(budget.rollCall, roster).rollCall, billIds: ["221-予算-1"] };
  const check = (change: object) => rollCallHouseViolations("x", { ...rc, ...change }, new Set(["221-予算-1"])).length;
  assert.equal(check({}), 0);
  assert.equal(check({ votes: rc.votes.map((v, i) => (i ? v : { ...v, value: "反対" as const })) }), 1);
  assert.equal(check({ votes: rc.votes.map((v, i) => (i ? v : { ...v, group: "自由民主党" })) }), 1);
  assert.equal(check({ votes: rc.votes.map((v, i) => (i ? v : { ...v, memberId: "m_1" })) }), 1);
  assert.equal(check({ house: undefined }), 1, "参院の採決に衆院議員の票");
  assert.equal(check({ totals: { ...rc.totals, total: 400 } }), 1);
  assert.equal(check({ sourceUrl: "https://www.shugiin.go.jp/" }), 1);
  assert.equal(check({ billIds: ["221-予算-2"] }), 1);
});
