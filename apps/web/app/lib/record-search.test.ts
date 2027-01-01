import { describe, expect, it } from "vitest";
import { lawTitlesFile } from "./law-titles";
import { searchRecords, type TitledEntry } from "./record-search";
import { defaultDataDir, readBills, readLawAbbreviations, readRollCallIndex } from "./data-files";
import { withLaws } from "./law-names";
import { searchTitles } from "./title-search";

const entry = (kind: string, title: string) => ({ kind, title, date: "2026-01-01" }) as TitledEntry;

describe("searchRecords", () => {
  it("質問主意書の件名にそのまま含まれる言葉でも、語に区切れば見つかる採決を隠さない（採決一覧と同じ結果）", () => {
    const vote = entry("vote", "令和八年度一般会計予算");
    const question = entry("question", "令和八年度予算に関する質問主意書");
    const found = searchRecords([vote, question], "令和8年度予算")!;
    expect([...found.hits]).toEqual([vote, question]);
    expect(found.split).toBe(false);
    expect(searchRecords([vote], "令和8年度予算")!.split).toBe(true);
  });

  it("空白だけなら絞らない", () => {
    expect(searchRecords([entry("vote", "予算")], " 　")).toBeNull();
  });
});

describe("lawTitlesFile", () => {
  it("採決一覧と同じ略称で、同じ採決が見つかる", async () => {
    const dir = defaultDataDir();
    const [rollCalls, bills, laws] = await Promise.all([readRollCallIndex(dir), readBills(dir), readLawAbbreviations(dir)]);
    const { titles } = lawTitlesFile([...rollCalls, ...bills].map((t) => t.title), laws);
    const listed = withLaws(rollCalls, laws);
    for (const word of ["給特法", "入管法", "AI法", "風営法"]) {
      const onList = searchTitles(listed, word, (r) => r.title, (r) => r.laws).hits.map((r) => r.title);
      const onMember = [...searchRecords(rollCalls.map((r) => entry("vote", r.title)), word, titles)!.hits].map((e) => (e as TitledEntry).title);
      expect(onList.length, word).toBeGreaterThan(0);
      expect(onMember, word).toEqual(onList);
    }
  });
});
