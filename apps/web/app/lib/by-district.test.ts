import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { distinctDistricts, groupByDistrict } from "./by-district";
import type { MemberSummary } from "./data-contract";

const published = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../data/members/index.json"), "utf8")) as MemberSummary[];
const districtsOf = (assemblyId: string) => groupByDistrict(published.filter((m) => m.assemblyId === assemblyId)).map((g) => g.district);

describe("groupByDistrict", () => {
  it("公表データの全員が、自分の選挙区の下に 1 回ずつ入る", () => {
    for (const assemblyId of new Set(published.map((m) => m.assemblyId))) {
      const members = published.filter((m) => m.assemblyId === assemblyId);
      const groups = groupByDistrict(members);
      expect(groups.flatMap((g) => g.members.map((m) => m.id)).sort()).toEqual(members.map((m) => m.id).sort());
      expect(groups.every((g) => g.members.every((m) => m.district === g.district))).toBe(true);
    }
  });
  it("国会の選挙区は北海道から順で、比例は末尾", () => {
    const sangiin = districtsOf("diet-sangiin");
    expect(sangiin.slice(0, 3)).toEqual(["北海道", "青森", "岩手"]);
    expect(sangiin.slice(-2)).toEqual(["沖縄", "比例"]);
    expect(sangiin.indexOf("鳥取・島根")).toBe(sangiin.indexOf("岡山") - 1);
    const shugiin = districtsOf("diet-shugiin");
    expect(shugiin.filter((d) => /^東京\d/.test(d)).slice(0, 3)).toEqual(["東京1", "東京2", "東京3"]);
    expect(shugiin.slice(-11).every((d) => d.startsWith("（比）"))).toBe(true);
  });
  it("選挙区の中はかな順", () => {
    const tokyo = groupByDistrict(published.filter((m) => m.assemblyId === "diet-sangiin")).find((g) => g.district === "東京")!;
    const kana = tokyo.members.map((m) => m.kana);
    expect(kana).toEqual([...kana].sort(new Intl.Collator("ja").compare));
  });
});

it("distinctDistricts は北海道から順に並べ、合区は先の県の位置、比例は最後に置く", () => {
  expect(distinctDistricts(["比例", "愛知", undefined, "鳥取・島根", "東京", "北海道", "東京", "岡山"])).toEqual(["北海道", "東京", "愛知", "鳥取・島根", "岡山", "比例"]);
});
