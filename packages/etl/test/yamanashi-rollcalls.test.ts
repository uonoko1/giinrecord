import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { LocalMember } from "@seiji-kiroku/shared";
import { countsOf, PETITION_SUBJECT, toLocalRollCalls, toVote } from "../src/sources/local/yamanashi/rollcalls.ts";
import type { SessionLink } from "../src/sources/local/yamanashi/sessions.ts";
import { parseVotePdf } from "../src/sources/local/yamanashi/votes-pdf.ts";
import "./pdf-once.ts";

const LEGEND = { "○": "賛成", "×": "反対", "議": "議長", "欠": "欠席", "除": "除斥", "－": "議場に不在" };
const session = (over: Partial<SessionLink> = {}): SessionLink => ({
  year: 2026, month: 2, kind: "定例会", sessionId: "2026-02", sessionLabel: "令和8年2月定例会", sessionUrl: "https://www.pref.yamanashi.jp/x.html", ...over,
});
const member = (id: string, name: string): LocalMember => ({
  id, assemblyId: "pref-19", name, kana: "かな", group: "会派", district: "甲府市", profileUrl: "https://www.pref.yamanashi.jp/x.html",
  current: true, asOf: "2026-12-14", sourceUrl: "https://www.pref.yamanashi.jp/x.html", counts: { rollcalls: 0 },
});
const pdf = () => parseVotePdf(readFileSync(new URL("./fixtures/yamanashi/sanpiichiran_0323.pdf", import.meta.url)));
const URL_ = "https://www.pref.yamanashi.jp/documents/124451/sanpiichiran_0323.pdf";

test("山梨: 記号は原文のまま残し、凡例の文言で意味を付ける", () => {
  assert.deepEqual(toVote("〇", LEGEND), { raw: "〇", legend: "賛成", mapped: "賛成" });
  assert.deepEqual(toVote("－", LEGEND), { raw: "－", legend: "議場に不在", mapped: "投票なし" });
  assert.deepEqual(toVote("△", LEGEND), { raw: "△", legend: "抽出不能" });
  assert.deepEqual(toVote("不明", LEGEND), { raw: "不明", legend: "抽出不能" });
  assert.deepEqual(toVote("欠", { "欠": "議場に不在" }), { raw: "欠", legend: "議場に不在", mapped: "投票なし" });
});

test("山梨: 反対者数が空欄の行は 0 と書かず、欄の原文を出す", () => {
  assert.deepEqual(countsOf({ present: "35", voting: "34", yes: "32", no: "2" }), { counts: { yes: 32, no: 2, voting: 34, present: 35 } });
  assert.deepEqual(countsOf({ present: "35", voting: "34", yes: "34", no: "" }),
    { countsRaw: "出席者数「35」、表決者数「34」、賛成者数「34」、反対者数は空欄" });
  assert.throws(() => countsOf({ present: "35", voting: "34", yes: "", no: "" }), /賛成者数/);
});

test("山梨: 名簿に 1 人だけ居る氏名にだけ寄せる", async () => {
  const roster = [member("a", "望月　勝"), member("b", "飯島　力男"), member("c", "名取　泰"), member("d", "名取　泰")];
  const [rc] = toLocalRollCalls(await pdf(), URL_, roster, session());
  const idOf = (name: string) => rc.votes.find((v) => v.nameText === name)!.memberId;
  assert.equal(idOf("望月 勝"), "a");
  assert.equal(idOf("望月大輔"), "", "名簿に居ない");
  assert.equal(idOf("飯島 修"), "", "同じ姓の別人に寄せない");
  assert.equal(idOf("名取 泰"), "", "同姓同名が 2 人なら決めない");
});

test("山梨: 請願にだけ、何への賛否か書かれていないことを付ける", async () => {
  const rcs = toLocalRollCalls(await pdf(), URL_, [], session());
  assert.deepEqual(rcs.filter((r) => r.voteSubject).map((r) => [r.id, r.result, r.voteSubject]),
    [["pref-19-2026-02-20260323-第6-4号", "不採択", PETITION_SUBJECT]]);
  assert.equal(new Set(rcs.map((r) => r.id)).size, 58);
});

test("山梨: PDF の表題と会期が違えば止める", async () => {
  const p = await pdf();
  assert.throws(() => toLocalRollCalls(p, URL_, [], session({ month: 6 })), /表題/);
  assert.throws(() => toLocalRollCalls(p, URL_, [], session({ kind: "臨時会" })), /表題/);
});
