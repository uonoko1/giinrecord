import { describe, expect, it } from "vitest";
import type { MemberDetail } from "./data-contract";
import { groupHistory } from "./group-history";

const term = (group: string, sessionFrom: number, sessionTo: number) => ({ group, sessionFrom, sessionTo, house: "sangiin", district: "比例", from: "" }) as MemberDetail["terms"][number];

describe("衆議院の会派の移り変わり", () => {
  const terms = [term("立憲", 222, 222), term("中道改革連合・無所属", 221, 221)];
  const last = { from: "中道改革連合・無所属", to: "立憲", lastSeen: "2026-11-18", firstSeen: "2026-12-28" };

  it("変わった日は書けないので、それぞれの会派だと確かめた日を書く", () => {
    expect(groupHistory({ house: "shugiin", terms, groupChanges: [last] })).toEqual([
      { group: "立憲", when: "2026.12.28 の時点" },
      { group: "中道改革連合・無所属", when: "2026.11.18 の時点" },
    ]);
  });

  it("2 回変わった人は、間の会派を確かめた日で書く", () => {
    const changes = [
      { from: "無所属", to: "志士の会", lastSeen: "2026-09-25", firstSeen: "2026-09-28" },
      { from: "甲", to: "無所属", lastSeen: "2026-07-09", firstSeen: "2026-09-24" },
    ];
    expect(groupHistory({ house: "shugiin", terms, groupChanges: changes }).map((s) => `${s.when} ${s.group}`)).toEqual(["2026.09.28 の時点 志士の会", "2026.09.24 と 2026.09.25 の時点 無所属", "2026.07.09 の時点 甲"]);
    const sameDay = [{ ...changes[0]!, lastSeen: "2026-09-24" }, { ...changes[1]!, lastSeen: undefined }];
    expect(groupHistory({ house: "shugiin", terms, groupChanges: sameDay }).map((s) => s.when)).toEqual(["2026.09.28 の時点", "2026.09.24 の時点", "その前"]);
  });

  it("名簿の書き方が回次で違うだけの人（改称）は、変わったと言わない", () => {
    expect(groupHistory({ house: "shugiin", terms: [term("中道", 222, 222), term("中道改革連合・無所属", 221, 221)] })).toEqual([]);
  });
});

describe("参議院の会派の移り変わり", () => {
  it("国会ごとの名簿の会派を並べ、同じ会派が続く行はまとめる", () => {
    const terms = [term("自由党", 222, 222), term("立憲民主・無所属", 217, 221), term("立憲民主・無所属", 216, 216)];
    expect(groupHistory({ house: "sangiin", terms })).toEqual([
      { group: "自由党", when: "第222回国会" },
      { group: "立憲民主・無所属", when: "第216回〜第221回国会" },
    ]);
  });

  it("任期だけが変わった人には出さない", () => {
    expect(groupHistory({ house: "sangiin", terms: [term("参政党", 217, 222), term("参政党", 216, 216)] })).toEqual([]);
  });
});
