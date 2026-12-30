import type { LawAbbreviations, LawName } from "@seiji-kiroku/shared";
import { describe, expect, it } from "vitest";
import { defaultDataDir, readBills, readLawAbbreviations, readRollCallIndex } from "./data-files";
import { withLaws } from "./law-names";

const law = (title: string, ...abbreviations: string[]): LawName => ({ lawId: title, title, abbreviations });
const FILE = {
  laws: [law("刑法"), law("少年法"), law("航空法", "航空"), law("飛行の禁止に関する法律", "ドローン法"), law("人工知能の研究開発及び活用の推進に関する法律", "ＡＩ法"), law("銃砲刀剣類所持等取締法", "銃刀法")],
} as LawAbbreviations;
const found = (title: string) => (withLaws([{ title }], FILE)[0].laws ?? []).map((l) => l.lawId);

describe("withLaws", () => {
  it.each([
    ["日程第３　航空法の一部を改正する法律案（内閣提出、衆議院送付）", ["航空法"]],
    ["銃砲刀剣類所持等取締法等の一部を改正する等の法律案", ["銃砲刀剣類所持等取締法"]],
    ["安全の確保を図るための航空法及び飛行の禁止に関する法律の一部を改正する法律案", ["航空法", "飛行の禁止に関する法律"]],
    ["刑法、少年法及び航空法の一部を改正する法律案", ["航空法"]],
    ["人工知能の研究開発及び活用の推進に関する法律案", ["人工知能の研究開発及び活用の推進に関する法律"]],
  ])("%s に書かれた、略称のある法律", (title, laws) => {
    expect(found(title)).toEqual(laws);
  });

  it.each([
    ["名称の一部だけが同じ法律", "国際航空法の一部を改正する法律案"],
    ["名称の決まらない法律が並ぶ", "航空法及び旧航空路法の一部を改正する法律案"],
    ["法律を改正した法律の改正", "航空法の一部を改正する法律の一部を改正する法律案"],
    ["法律に触れているだけ", "航空法の特例に関する法律案"],
  ])("%s件名には付けない", (_, title) => {
    expect(found(title)).toEqual([]);
  });

  describe("名称が変わった法律", () => {
    const a = { title: "甲法", revisionId: "1_a" };
    const b = { title: "乙法", revisionId: "1_b" };
    const file = { laws: [{ ...law("丙法"), formerTitles: [a, b] }, law("航空法")] } as LawAbbreviations;
    const otherTitles = (title: string) => withLaws([{ title }], file)[0].laws?.map((l) => l.otherTitles);

    it.each([
      ["甲法の一部を改正する法律案", [{ title: "丙法" }, b]],
      ["航空法及び乙法の一部を改正する法律案", [{ title: "丙法" }, a]],
      ["丙法の一部を改正する法律案", [a, b]],
    ])("%s に、件名に無い方の名称を付ける", (title, titles) => {
      expect(otherTitles(title)).toEqual([titles]);
    });

    it("実データ: 旧名称の改正案にいまの略称が付く", async () => {
      const dir = defaultDataDir();
      const rows = withLaws(await readRollCallIndex(dir), await readLawAbbreviations(dir));
      const shitauke = rows.filter((r) => r.title.includes("下請代金支払遅延等防止法"));
      expect(shitauke.map((r) => r.laws?.[0].abbreviations)).toEqual([expect.arrayContaining(["取適法"])]);
    });
  });

  it("旧名称を持たない一覧（取り直す前の版）でも、略称は付く", () => {
    expect(withLaws([{ title: "航空法の一部を改正する法律案" }], FILE)[0].laws).toEqual([{ lawId: "航空法", abbreviations: ["航空"] }]);
  });

  it("略称の一覧が無ければ、行をそのまま返す", () => {
    expect(withLaws([{ title: "航空法の一部を改正する法律案" }], null)).toEqual([{ title: "航空法の一部を改正する法律案" }]);
  });

  it("実データ: 法律の改正案の 9 割以上で、書かれた法律が 1 つ残らず決まる", async () => {
    const dir = defaultDataDir();
    const file = await readLawAbbreviations(dir);
    // 略称の無い法律にも印を付けて、「法律が決まった」と「略称がある」を分ける
    const marked = { ...file!, laws: file!.laws.map((l) => ({ ...l, abbreviations: [l.title] })) };
    const amendments = [...(await readBills(dir)), ...(await readRollCallIndex(dir))].filter((r) => /の一部を改正する(?:等の)?法律案/.test(r.title));
    expect(amendments.length).toBeGreaterThan(900);
    expect(withLaws(amendments, marked).filter((r) => r.laws).length / amendments.length).toBeGreaterThan(0.9);
  });
});
