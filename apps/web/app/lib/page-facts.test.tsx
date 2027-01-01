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
import { checkPageFacts, districtInForce, type GroupCount, type MemberRow, type RollCallRow, type VoteRow } from "./page-facts";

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
const located = { ...rollCall, votes: rollCall.votes.map((v) => (v.memberId ? { ...v, district: "比例" } : v)) };
const cells = (group: string, counts: Record<string, number>): GroupCount[] => Object.entries(counts).map(([label, count]) => ({ group, label, count }));
const pages: Record<string, { page: string; votes: VoteRow[]; result: string; groupCounts: GroupCount[] }> = {
  国会: {
    groupCounts: rollCall.groups.flatMap(({ group, size, yes, no }) => cells(group, { 人数: size, 賛成: yes, 反対: no, 投票なし: size - yes - no })),
    page: html(<RollCallPage rollCall={located} districts={["比例"]} outcome={{ decision: "否決" }} meta={null} />), result: "否決", votes: rollCall.votes.map((v) => ({ memberId: v.memberId, label: v.value, district: v.memberId ? "比例" : undefined })) },
  県議会: {
    page: html(<LocalRollCallPage rollCall={localRollCall} assembly={tottori} meta={null} />),
    result: localRollCall.result,
    groupCounts: [...cells("自由民主党", { 人数: 2, 賛成: 1, 反対: 1 }), ...cells("公明党", { 人数: 2, 議長: 1, 棄権: 1 })],
    votes: localRollCall.votes.map((v) => ({ memberId: v.memberId, label: `${v.value.raw}（${v.value.legend}）` })),
  },
};

describe("checkPageFacts 採決のページ", () => {
  for (const [name, { page, votes, result, groupCounts }] of Object.entries(pages)) {
    const check = (expected: VoteRow[], more: Partial<RollCallRow> = {}) => checkPageFacts(new Map([["x/index.html", page]]), { members: [], rollCalls: new Map([["x/index.html", { votes: expected, result, groupCounts, ...more }]]) });
    it(`${name}: 全員の票が data/ と同じなら何も言わない`, () => {
      expect(check(votes)).toEqual({ checkedMembers: 0, checkedVotes: votes.length, checkedDistricts: votes.filter((v) => v.district).length, failures: [] });
      expect(votes.length).toBeGreaterThan(0);
    });
    it(`${name}: 1 人の票が違う・1 人足りない、を見つける`, () => {
      expect(check(votes.map((v, i) => (i === 0 ? { ...v, label: "別の票" } : v))).failures).toHaveLength(1);
      expect(check(votes.slice(1)).failures).toHaveLength(1);
    });
    it(`${name}: 1 人の選挙区が違う・出ていない、を見つける`, () => {
      const other = check(votes.map((v, i) => (i === 1 ? { ...v, district: "東京" } : v))).failures;
      expect(other).toHaveLength(1);
      expect(other[0]).toContain("東京");
    });
    it(`${name}: 会派の表の数が違う・1 マス足りない・表が無い、を見つける`, () => {
      const [first, ...rest] = groupCounts;
      const shown = `${first!.group} ${first!.label} ${first!.count}`;
      for (const wrong of [[{ ...first!, count: first!.count + 1 }, ...rest], rest, []]) {
        const failures = check(votes, { groupCounts: wrong }).failures;
        expect(failures).toHaveLength(1);
        expect(failures[0]).toContain(shown);
      }
    });
    it(`${name}: 議決の結果が違う・データに無い結果が出ている、を見つける`, () => {
      expect(check(votes, { result: "別の結果" }).failures).toEqual([`x/index.html: 議決の結果が「${result}」。data/ では「別の結果」`]);
      expect(check(votes, { result: undefined }).failures).toHaveLength(1);
    });
  }
});

it("districtInForce は、採決の日のあとで最初に満了する任期の選挙区を返す", () => {
  const terms = [{ district: "比例", to: "2031-07-28" }, { district: "鳥取・島根", to: "2025-07-28" }];
  expect(districtInForce(terms, "2025-06-20")).toBe("鳥取・島根");
  expect(districtInForce(terms, "2025-11-28")).toBe("比例");
  expect(districtInForce([{ district: "大阪", to: "2028-07-25" }, { district: "比例", to: "2028-07-25" }], "2026-12-23")).toBeUndefined();
  expect(districtInForce([], "2026-12-23")).toBeUndefined();
});
