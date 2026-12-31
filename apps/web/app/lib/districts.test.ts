/**
 * 郵便番号 → 選挙区（Issue #112）の純粋ロジックの仕様。
 * 入力の正規化・分割ファイルの割り当て・/members へのリンク・分割市区町村の名前。評価や推定は一切しない。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Assembly, DistrictsMeta, House, ZipDistricts } from "@seiji-kiroku/shared";
import { describe, expect, it } from "vitest";
import byZipJson from "../test-fixtures/districts/by-zip.json";
import metaJson from "../test-fixtures/districts/meta.json";
import { disclosureForPrefecture } from "./assemblies";
import type { MemberSummary } from "./data-contract";
import { SANGIIN_PROPORTIONAL, SHUGIIN_BLOCKS, ZIP_NOT_FOUND, membersByDistrictUrl, normalizeZip, prefecturesOf, seatMembers, shardByZip, shugiinBlocksOf, splitMunicipalitiesOf, splitMunicipalityFor, zipShardUrl } from "./districts";
import { filterMembers, membersScopeFromQuery } from "./member-search";

const byZip = byZipJson as Record<string, ZipDistricts>;
const meta = metaJson as DistrictsMeta;
const published = <T,>(file: string): T => JSON.parse(readFileSync(join(import.meta.dirname, "../../../../data", file), "utf8"));
const publishedByZip = published<Record<string, ZipDistricts>>("districts/by-zip.json");
const publishedRoster = published<MemberSummary[]>("members/index.json");
const publishedMembers = publishedRoster.filter((m) => m.current !== false);
/** 議員が亡くなる・辞めると、次の選挙まで現職が 0 人になる。元職の選挙区として残っていれば、表記の食い違いではなく空席 */
const isVacant = (assemblyId: string, district: string) =>
  !publishedMembers.some((m) => m.assemblyId === assemblyId && m.district === district) && publishedRoster.some((m) => m.assemblyId === assemblyId && m.district === district);
const publishedAssemblies = published<Assembly[]>("assemblies/index.json");

describe("normalizeZip", () => {
  it("7桁の半角数字はそのまま", () => {
    expect(normalizeZip("1000001")).toBe("1000001");
  });
  it("ハイフン（半角・全角・長音・マイナス）と空白・〒を取り除く", () => {
    expect(normalizeZip("100-0001")).toBe("1000001");
    expect(normalizeZip("100ー0001")).toBe("1000001");
    expect(normalizeZip("100－0001")).toBe("1000001");
    expect(normalizeZip(" 100 − 0001 ")).toBe("1000001");
    expect(normalizeZip("〒100-0001")).toBe("1000001");
  });
  it("全角数字を半角に直す", () => {
    expect(normalizeZip("１００－０００１")).toBe("1000001");
  });
  it("7桁でなければ null（空・6桁・8桁・文字混じり）", () => {
    expect(normalizeZip("")).toBeNull();
    expect(normalizeZip("100000")).toBeNull();
    expect(normalizeZip("10000011")).toBeNull();
    expect(normalizeZip("100000a")).toBeNull();
  });
});

describe("zipShardUrl", () => {
  it("上3桁で分割したファイルを指す", () => {
    expect(zipShardUrl("1000001")).toBe("/data/districts/zip/100.json");
  });
});

describe("shardByZip", () => {
  it("上3桁ごとにまとめ、各分割ファイルの中身は元の値と同じ", () => {
    const shards = shardByZip(byZip);
    expect([...shards.keys()].sort()).toEqual(["100", "104", "498", "680"]);
    expect(shards.get("100")).toEqual({ "1000001": byZip["1000001"], "1000014": byZip["1000014"] });
    expect(shards.get("680")).toEqual({ "6800001": { sangiin: ["鳥取・島根"], shugiin: ["鳥取1"], municipalities: ["鳥取県鳥取市"] } });
  });
  it("分割ファイルは最大 1,000 個（上3桁 000〜999）", () => {
    const all: Record<string, ZipDistricts> = {};
    for (let i = 0; i < 1000; i++) all[`${String(i).padStart(3, "0")}0000`] = { sangiin: ["x"], shugiin: ["x1"] };
    all["0000001"] = { sangiin: ["x"], shugiin: ["x1"] };
    expect(shardByZip(all).size).toBe(1000);
  });
  it("空なら空", () => {
    expect(shardByZip({}).size).toBe(0);
  });
});

describe("membersByDistrictUrl", () => {
  it("院と選挙区で絞った /members の URL を返す", () => {
    expect(membersByDistrictUrl("shugiin", "東京4")).toBe("/members?assembly=diet-shugiin&district=%E6%9D%B1%E4%BA%AC4");
    expect(membersByDistrictUrl("sangiin", "鳥取・島根")).toBe("/members?assembly=diet-sangiin&district=%E9%B3%A5%E5%8F%96%E3%83%BB%E5%B3%B6%E6%A0%B9");
  });
  it("公表データの、郵便番号に出る選挙区と比例の選挙区は、どのリンクもその院の現職だけに絞れる", () => {
    const names = (house: House) => [...new Set(Object.values(publishedByZip).flatMap((d) => d[house]))];
    const urls = [
      ...names("sangiin").map((d) => ["diet-sangiin", membersByDistrictUrl("sangiin", d)]),
      ...names("shugiin").map((d) => ["diet-shugiin", membersByDistrictUrl("shugiin", d)]),
      ["diet-sangiin", membersByDistrictUrl("sangiin", SANGIIN_PROPORTIONAL)],
      ...Object.keys(SHUGIIN_BLOCKS).map((b) => ["diet-shugiin", membersByDistrictUrl("shugiin", `（比）${b}`)]),
    ] as const;
    expect(urls).toHaveLength(45 + 289 + 1 + 11);
    const wrong = urls.filter(([assembly, url]) => {
      const query = new URL(url, "https://x").searchParams;
      if (isVacant(assembly, query.get("district")!)) return false;
      const { assemblyId, district } = membersScopeFromQuery(query, publishedAssemblies, publishedMembers);
      const hits = filterMembers(publishedMembers, { assemblyId, district });
      return district === "" || hits.length === 0 || hits.some((m) => m.assemblyId !== assembly);
    });
    expect(wrong).toEqual([]);
  });
});

describe("seatMembers", () => {
  it("公表データの、郵便番号に出る選挙区の現職を過不足なく抜き出し、空席でない選挙区には 1 人以上いる", () => {
    const seats = seatMembers(publishedRoster);
    const inZips = new Set(Object.values(publishedByZip).flatMap((d) => [...d.sangiin, ...d.shugiin]));
    const vacant = [...inZips].filter((d) => isVacant("diet-sangiin", d) || isVacant("diet-shugiin", d));
    expect(new Set([...seats.map((m) => m.district), ...vacant])).toEqual(inZips);
    const expected = publishedMembers.filter((m) => m.assemblyId === `diet-${m.house}` && inZips.has(m.district));
    expect(seats.map((m) => m.id)).toEqual(expected.map((m) => m.id));
  });
});

describe("prefecturesOf / shugiinBlocksOf", () => {
  it("公表データのどの郵便番号も、載っている市区町村の数だけ都道府県が読め、比例の選挙区が決まる", () => {
    const unread = Object.entries(publishedByZip).filter(([, d]) => {
      const prefectures = prefecturesOf(d);
      return !d.municipalities!.every((name) => prefectures.filter((pref) => name.startsWith(pref)).length === 1) || shugiinBlocksOf(prefectures).length === 0;
    });
    expect(unread).toEqual([]);
  });
  it("47 都道府県が 11 の選挙区に 1 回ずつ入り、どれも調査表の自分の行に当たる", () => {
    const prefectures = Object.values(SHUGIIN_BLOCKS).flat();
    const ids = prefectures.map((pref) => disclosureForPrefecture(pref)?.assemblyId);
    expect(ids.sort()).toEqual(Array.from({ length: 47 }, (_, i) => `pref-${String(i + 1).padStart(2, "0")}`));
    expect(Object.keys(SHUGIIN_BLOCKS)).toHaveLength(11);
  });
  it("県をまたぐ郵便番号は両方の県と比例の選挙区を返す", () => {
    const prefectures = prefecturesOf({ sangiin: ["福岡", "大分"], shugiin: ["福岡11", "大分3"], municipalities: ["福岡県築上郡吉富町", "大分県中津市"] });
    expect(prefectures).toEqual(["福岡県", "大分県"]);
    expect(shugiinBlocksOf(prefectures)).toEqual(["九州"]);
    expect(shugiinBlocksOf(prefecturesOf(byZip["4980000"]))).toEqual(["東海"]);
  });
});

describe("splitMunicipalityFor", () => {
  it("候補の区の集合が meta.splitMunicipalities の1件と一致すれば、その市区町村を返す", () => {
    expect(splitMunicipalityFor(byZip["1040031"], meta)).toEqual({ code: "131024", pref: "東京都", city: "中央区", shugiin: ["東京1", "東京2"] });
  });
  it("順序が違っても同じ集合なら一致する", () => {
    expect(splitMunicipalityFor({ sangiin: ["東京"], shugiin: ["東京2", "東京1"] }, meta)?.city).toBe("中央区");
  });
  it("候補が1つ、または一致する分割市区町村が無い（都道府県をまたぐ郵便番号）なら null", () => {
    expect(splitMunicipalityFor(byZip["1000001"], meta)).toBeNull();
    expect(splitMunicipalityFor(byZip["4980000"], meta)).toBeNull();
  });
});

describe("ZIP_NOT_FOUND", () => {
  it("文言は「該当する郵便番号が見つかりません」", () => {
    expect(ZIP_NOT_FOUND).toBe("該当する郵便番号が見つかりません");
  });
});

describe("splitMunicipalitiesOf（#120: by-zip の市区町村名と meta.splitMunicipalities の突合）", () => {
  it("市区町村名があれば、そのうち分割市区町村だけを名前で返す", () => {
    expect(splitMunicipalitiesOf(byZip["1040031"], meta)).toEqual(["東京都中央区"]);
  });
  it("候補が複数でも分割でない市区の和集合なら空（推定しない）", () => {
    expect(splitMunicipalitiesOf({ sangiin: ["北海道"], shugiin: ["北海道3", "北海道5"], municipalities: ["北海道札幌市厚別区", "北海道札幌市清田区"] }, meta)).toEqual([]);
  });
  it("候補が 1 つなら空", () => {
    expect(splitMunicipalitiesOf(byZip["1000001"], meta)).toEqual([]);
  });
  it("市区町村名が無い（旧 by-zip）ときは小選挙区の集合が一致する分割市区町村 1 件にフォールバックする", () => {
    expect(splitMunicipalitiesOf({ sangiin: ["東京"], shugiin: ["東京1", "東京2"] }, meta)).toEqual(["東京都中央区"]);
    expect(splitMunicipalitiesOf(byZip["4980000"], meta)).toEqual([]);
  });
});
