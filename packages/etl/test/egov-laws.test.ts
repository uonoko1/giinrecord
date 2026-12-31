import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { LawAbbreviations } from "@seiji-kiroku/shared";
import { fetchLawNames } from "../src/sources/egov-laws.ts";

const law = (law_id: string, law_title: string, abbrev: string | null, former = law_title, revision = "1") => ({
  law_info: { law_id },
  revision_info: { law_title: former, law_revision_id: `${law_id}_${revision}` },
  current_revision_info: { law_title, abbrev },
});
const params = (url: string) => new URL(url).searchParams;
const KYUTOKU = law("346AC0000000077", "公立の義務教育諸学校等の教育職員の給与等に関する特別措置法", "給特法,教員給与特別措置法");
const KENPO = law("419AC1000000051", "日本国憲法の改正手続に関する法律", null);

describe("fetchLawNames", () => {
  it("続きのページまで取り、カンマで並ぶ略称を分け、略称の無い法律は空にする", async () => {
    const offsets: (string | null)[] = [];
    const names = await fetchLawNames(async (url) => {
      const offset = params(url).get("offset");
      offsets.push(offset);
      return JSON.stringify(offset === "0" ? { total_count: 2, next_offset: 1, laws: [KENPO] } : { total_count: 2, laws: [KYUTOKU] });
    }, "2017-03-31");
    assert.deepEqual(offsets, ["0", "1"]);
    assert.deepEqual(names, [
      { lawId: "346AC0000000077", title: "公立の義務教育諸学校等の教育職員の給与等に関する特別措置法", abbreviations: ["給特法", "教員給与特別措置法"] },
      { lawId: "419AC1000000051", title: "日本国憲法の改正手続に関する法律", abbreviations: [] },
    ]);
  });

  it("総数に足りない一覧や空の一覧は、全件として返さない", async () => {
    await assert.rejects(fetchLawNames(async () => JSON.stringify({ total_count: 2, laws: [KYUTOKU] }), "2017-03-31"), /got 1 of 2/);
    await assert.rejects(fetchLawNames(async () => JSON.stringify({ total_count: 0, laws: [] }), "2017-03-31"), /got 0 of 0/);
  });

  it("毎年 4 月 1 日の一覧から、いまと違う名称を古い順に 1 つずつ、その名称の最後の版と一緒に残す", async () => {
    const asofs: (string | null)[] = [];
    const at: Record<string, [string, string]> = { "2017-04-01": ["甲法", "a"], "2018-04-01": ["甲法", "b"], "2019-04-01": ["乙法", "c"] };
    const names = await fetchLawNames(async (url) => {
      const asof = params(url).get("asof")!;
      asofs.push(asof);
      return JSON.stringify({ total_count: 2, laws: [law("1", "丙法", null, ...(at[asof] ?? ["丙法", "d"])), KENPO] });
    }, "2020-04-01");
    assert.deepEqual(asofs, ["2017-04-01", "2018-04-01", "2019-04-01", "2020-04-01", "2020-04-01"]);
    assert.deepEqual(names[0], { lawId: "1", title: "丙法", abbreviations: [], formerTitles: [{ title: "甲法", revisionId: "1_b" }, { title: "乙法", revisionId: "1_c" }] });
    assert.equal(names[1].formerTitles, undefined);
  });
});

describe("data/laws/abbreviations.json（実物）", () => {
  const { source, laws } = JSON.parse(readFileSync(new URL("../../../data/laws/abbreviations.json", import.meta.url), "utf8")) as LawAbbreviations;

  it("出典・利用条件・加工したこと・取得日時を持つ", () => {
    assert.match(source.name, /e-Gov法令検索/);
    assert.match(source.licenseUrl, /public_data_license_v1\.0$/);
    assert.match(source.note, /議員レコードが作成/);
    assert.ok(!Number.isNaN(Date.parse(source.fetchedAt)));
  });

  it("法令IDが重ならず、空の名称と空の略称が無い", () => {
    assert.ok(laws.length > 2000);
    assert.equal(new Set(laws.map((l) => l.lawId)).size, laws.length);
    assert.deepEqual(laws.filter((l) => [l.title, ...l.abbreviations].some((s) => s.trim() === "")), []);
  });

  it("旧名称は、いまのどの法律の名称とも重ならず、自分の法律の版を指す", () => {
    const current = new Set(laws.map((l) => l.title));
    const former = laws.flatMap((l) => (l.formerTitles ?? []).map((t) => ({ ...t, lawId: l.lawId })));
    assert.ok(former.length >= 60);
    assert.deepEqual(former.filter((t) => current.has(t.title) || !t.revisionId.startsWith(`${t.lawId}_`)), []);
    assert.deepEqual(
      former.filter((t) => t.lawId === "331AC0000000120").map((t) => t.title),
      ["下請代金支払遅延等防止法"],
    );
  });
});
