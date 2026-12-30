import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { LocalRollCallPage } from "../routes/local-rollcall";
import { MemberPage } from "../routes/member";
import { RollCallPage } from "../routes/rollcall";
import localRollCallFixture from "../test-fixtures/assemblies/data/assemblies/pref-31/rollcalls/2026-06/pref-31-2026-06-20260629-知事提案-第10号.json";
import memberFixture from "../test-fixtures/member.json";
import rollCallFixture from "../test-fixtures/rollcall.json";
import type { Assembly, LocalRollCall, MemberDetail, RollCall } from "./data-contract";
import { checkPageFacts, type MemberRow, type RollCallRow, type VoteRow } from "./page-facts";

const html = (page: React.ReactElement) => renderToString(<MemoryRouter>{page}</MemoryRouter>);
const member = memberFixture as MemberDetail;
const term = member.terms[0]!;
const row: MemberRow = { id: member.id, name: member.name, assemblyName: "参議院", district: term.district, group: term.group, termEnd: term.to };
const checkMember = (detail: MemberDetail, expected: MemberRow) =>
  checkPageFacts(new Map([[`members/${member.id}/index.html`, html(<MemberPage detail={detail} meta={null} />)]]), { members: [expected], rollCalls: new Map() }).failures;

describe("checkPageFacts 議員ページ", () => {
  it("氏名・院・選挙区・会派・任期満了が members/index.json と同じなら何も言わない", () => {
    expect(checkMember(member, row)).toEqual([]);
    expect(checkMember({ ...member, current: false }, { ...row, current: false })).toEqual([]);
  });
  it("ページが前の会派・任期の行を読んでいたら、出ている字と正しい字を言う（#1816 の型）", () => {
    const old = { ...term, group: "前の会派", to: "2022-07-25" };
    const failures = checkMember({ ...member, terms: [old, term] }, row);
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain("前の会派");
    expect(failures[0]).toContain(term.group);
    expect(failures[1]).toContain("任期満了 2022.07");
  });
  it("元職の書き落としを見つける", () => {
    expect(checkMember(member, { ...row, current: false })).toHaveLength(1);
  });
});

const rollCall = rollCallFixture as unknown as RollCall;
const localRollCall = localRollCallFixture as unknown as LocalRollCall;
const tottori: Assembly = { id: "pref-31", name: "鳥取県議会", kind: "prefectural", prefCode: "31", sourceUrl: "https://www.pref.tottori.lg.jp/gikai/" };
const pages: Record<string, { page: string; votes: VoteRow[]; result: string }> = {
  国会: { page: html(<RollCallPage rollCall={rollCall} outcome={{ decision: "否決" }} meta={null} />), result: "否決", votes: rollCall.votes.map((v) => ({ memberId: v.memberId, label: v.value })) },
  県議会: {
    page: html(<LocalRollCallPage rollCall={localRollCall} assembly={tottori} meta={null} />),
    result: localRollCall.result,
    votes: localRollCall.votes.map((v) => ({ memberId: v.memberId, label: `${v.value.raw}（${v.value.legend}）` })),
  },
};

describe("checkPageFacts 採決のページ", () => {
  for (const [name, { page, votes, result }] of Object.entries(pages)) {
    const check = (expected: VoteRow[], more: Partial<RollCallRow> = {}) => checkPageFacts(new Map([["x/index.html", page]]), { members: [], rollCalls: new Map([["x/index.html", { votes: expected, result, ...more }]]) });
    it(`${name}: 全員の票が data/ と同じなら何も言わない`, () => {
      expect(check(votes)).toEqual({ checkedMembers: 0, checkedVotes: votes.length, failures: [] });
      expect(votes.length).toBeGreaterThan(0);
    });
    it(`${name}: 1 人の票が違う・1 人足りない、を見つける`, () => {
      expect(check(votes.map((v, i) => (i === 0 ? { ...v, label: "別の票" } : v))).failures).toHaveLength(1);
      expect(check(votes.slice(1)).failures).toHaveLength(1);
    });
    it(`${name}: 議決の結果が違う・データに無い結果が出ている、を見つける`, () => {
      expect(check(votes, { result: "別の結果" }).failures).toEqual([`x/index.html: 議決の結果が「${result}」。data/ では「別の結果」`]);
      expect(check(votes, { result: undefined }).failures).toHaveLength(1);
    });
  }
});
