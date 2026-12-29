import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toLocalRollCalls } from "../src/sources/local/oita/rollcalls.ts";
import { parseRoster } from "../src/sources/local/oita/roster.ts";
import type { SessionLink, VotePdfLink } from "../src/sources/local/oita/sessions.ts";
import { parseVotePdf } from "../src/sources/local/oita/votes-pdf.ts";

const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/oita/${name}`, import.meta.url));
const { members: roster } = parseRoster(fixture("roster.html").toString("utf-8"));
const pdf = await parseVotePdf(fixture("2187591.pdf"));
const session = (over: Partial<SessionLink> = {}): SessionLink => ({
  year: 2023, round: 1, kind: "臨時会", sessionId: "2023-rinji-1", sessionLabel: "令和5年第1回臨時会", sessionUrl: "https://www.pref.oita.jp/x.html", ...over,
});
const link = (over: Partial<VotePdfLink> = {}): VotePdfLink => ({ url: "https://www.pref.oita.jp/uploaded/attachment/2187591.pdf", month: 5, day: 19, ...over });

test("大分: 字が落ちた氏名を、残った字の並びで 1 人に決める。同じ姓の別人には寄せない", () => {
  const [rc] = toLocalRollCalls(pdf, link(), roster, session());
  const idOf = (name: string) => rc.votes.find((v) => v.nameText === name)?.memberId;
  assert.equal(idOf("村 哲 彦"), "p_44_ooita_yoshimura", "𠮷村 哲彦（大分市）");
  assert.equal(idOf("吉 村 尚 久"), "p_44_nakatsu_yoshimura", "吉村 尚久（中津市）");
  assert.equal(idOf("元 俊 博"), "p_44_usa_motoyoshi");
  assert.equal(idOf("井 上 明 夫"), "", "いまの名簿に居ない");
  const twins = [...roster, { ...roster.find((m) => m.name === "𠮷村 哲彦")!, id: "p_44_other", name: "中村 哲彦" }];
  const [other] = toLocalRollCalls(pdf, link(), twins, session());
  assert.equal(other.votes.find((v) => v.nameText === "村 哲 彦")?.memberId, "", "2 人に当たるなら決めない");
});

test("大分: 同じ番号の 2 行は、出た順に番号を足して別の採決にする", () => {
  assert.deepEqual(toLocalRollCalls(pdf, link(), roster, session()).map((r) => [r.id, r.kind, r.result]), [
    ["pref-44-2023-rinji-1-20230519-第５２号議案-1", "議案", "同意"],
    ["pref-44-2023-rinji-1-20230519-第５２号議案-2", "議案", "同意"],
    ["pref-44-2023-rinji-1-20230519-第１号報告", "報告", "承認"],
  ]);
});

test("大分: 請願と継続請願に、何への賛否か書かれていないことを付ける", () => {
  const as = (number: string) => {
    const one = { ...pdf, rows: [{ ...pdf.rows[0], number }] };
    return toLocalRollCalls(one, link(), roster, session())[0].voteSubject;
  };
  const subject = "請願への賛否か、委員会の報告への賛否かは PDF に記載なし";
  assert.deepEqual(["請願18", "継続請願２", "第５２号議案"].map(as), [subject, subject, undefined]);
});

test("大分: 「欠」の意味は、凡例の「議場に不在」のまま", async () => {
  const june = await parseVotePdf(fixture("2271846.pdf"));
  const [rc] = toLocalRollCalls(june, link({ month: 6, day: 26 }), roster, session({ year: 2026, round: 2, kind: "定例会" }));
  assert.deepEqual(rc.votes.find((v) => v.nameText === "木 付 親 次")?.value, { raw: "欠", legend: "議場に不在", mapped: "投票なし" });
});

test("大分: 表題の会期か議決月日が、リンクと違えば止める", () => {
  assert.throws(() => toLocalRollCalls(pdf, link(), roster, session({ kind: "定例会" })), /表題/);
  assert.throws(() => toLocalRollCalls(pdf, link(), roster, session({ round: 2 })), /表題/);
  assert.throws(() => toLocalRollCalls(pdf, link({ day: 18 }), roster, session()), /議決月日/);
});

test("大分: 人数の欄が数字でなければ止める", () => {
  const broken = { ...pdf, rows: pdf.rows.map((r) => ({ ...r, counts: { ...r.counts, no: "" } })) };
  assert.throws(() => toLocalRollCalls(broken, link(), roster, session()), /人数が数字でない/);
});
