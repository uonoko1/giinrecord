import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Member, RollCall } from "@seiji-kiroku/shared";
import { validateDataset } from "../src/dataset.ts";
import { stableJson } from "../src/json.ts";
import { runEtl, type EtlRun } from "./shugiin-etl-run.ts";

/**
 * 参議院のサイトは、第219回（2025-11-28）の採決 10 件を第209回のページにも「第209回国会」として載せている
 * （2026-12-30 確認）。会期に合わない採決は載せず、理由を misfiled-rollcalls.json に残す。
 */
const DIET = [
  { session: 219, convened: "2025-10-21" }, { session: 218, convened: "2025-08-01" },
  { session: 210, convened: "2022-10-03" }, { session: 209, convened: "2022-08-03" },
];
const rollCall = (session: number): RollCall => ({
  id: `${session}-1128-v001`, session, date: "2025-11-28", title: "国家公務員等の任命に関する件「食品安全委員会委員（春日文子君）」",
  totals: { total: 1, yes: 1, no: 0 }, groups: [{ group: "自由民主党・無所属の会", size: 1, yes: 1, no: 0 }],
  votes: [{ memberId: "", nameText: "二 郎", group: "自由民主党・無所属の会", value: "賛成" }],
  sourceUrl: `https://www.sangiin.go.jp/japanese/touhyoulist/${session}/${session}-1128-v001.htm`,
});
const ROSTER: Member[] = [{
  id: "h_kou", name: "甲", kana: "こう", house: "shugiin", sourceUrl: "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm",
  terms: [{ house: "shugiin", group: "日本維新の会", district: "岡山1", from: "", sessionFrom: 219 }],
}];
const day = (sessions: number[], dietSessions: EtlRun["dietSessions"] = DIET): EtlRun =>
  ({ sessions, dietSessions, roster: ROSTER, asOf: "2026-12-28", speeches: [], rollCalls: [rollCall(209), rollCall(219)] });
const RECORD = [{
  id: "209-1128-v001", session: 209, date: "2025-11-28", title: rollCall(209).title, sourceUrl: rollCall(209).sourceUrl, heldInSession: 219,
}];

test("会期に合わない採決は載せず、どの回次の会期かと出典を残す。正しい回次の採決は残る", async () => {
  const { rollCalls, misfiled, log } = await runEtl([day([209, 219])]);
  assert.deepEqual(rollCalls.map((r) => r.id), ["219-1128-v001"]);
  assert.deepEqual(misfiled, RECORD);
  assert.match(log, /::warning::.*209-1128-v001/);
});

test("その回次を取り直さない日も、記録は残り、採決は戻らない", async () => {
  const { rollCalls, misfiled } = await runEtl([day([209, 219]), day([219])]);
  assert.deepEqual(rollCalls.map((r) => r.id), ["219-1128-v001"]);
  assert.deepEqual(misfiled, RECORD);
});

test("会期一覧が読めない日は、前回の一覧で照合する。前回の一覧も無ければ止まる", async () => {
  const { rollCalls, misfiled, log } = await runEtl([day([219]), day([209, 219], null)]);
  assert.deepEqual(rollCalls.map((r) => r.id), ["219-1128-v001"]);
  assert.deepEqual(misfiled, RECORD);
  assert.match(log, /::warning::国会会期一覧が読めない/);
  await assert.rejects(runEtl([day([209, 219], null)]), /会期一覧が読めない/);
});

// 票は実際の 10 件と同じく議員に紐づいていない。紐づいた票が減るときは lostSessionEntries が止め、人が見る
test("すでに載っている採決が会期に合わないと分かったら、次の日に外して記録する", async () => {
  const before: EtlRun = { ...day([209], [{ session: 209, convened: "2022-08-03" }]), rollCalls: [rollCall(209)] };
  const { rollCalls, misfiled } = await runEtl([before, day([219])]);
  assert.deepEqual(rollCalls.map((r) => r.id), ["219-1128-v001"]);
  assert.deepEqual(misfiled, RECORD);
});

test("validateDataset は、会期に合わない採決が data/ に在れば違反にする", async () => {
  const { data } = await runEtl([day([209, 219])]);
  const index = join(data, "rollcalls/index.json");
  const rows = JSON.parse(await readFile(index, "utf8")) as RollCall[];
  await writeFile(index, stableJson([...rows, { ...rows[0], id: "209-1128-v001", session: 209 }]));
  assert.ok((await validateDataset(data)).includes("rollcalls/index.json 209-1128-v001: 2025-11-28 is in session 219, not 209"));
});
