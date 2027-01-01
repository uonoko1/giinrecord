import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { places as fixture } from "../test-fixtures/places";
import { type MunicipalityRow, type PlaceIndex, areasIn, findPlaces, indexPlaces, mayBePlace, placeDistricts, placesFile } from "./places";

const index = indexPlaces(fixture.file);
const names = (query: string, from = index) => findPlaces(from, query).map((p) => p.name);

describe("findPlaces", () => {
  it("市区町村名を、都道府県や政令市の名前を付けても省いても見つける", () => {
    for (const query of ["世田谷区", "東京都世田谷区", "東京世田谷区", "東京都 世田谷区", "世田谷"]) expect(names(query)).toEqual(["東京都世田谷区"]);
    for (const query of ["横浜市青葉区", "神奈川県横浜市青葉区", "横浜青葉区", "青葉区", "神奈川県青葉区"]) expect(names(query)).toEqual(["神奈川県横浜市青葉区"]);
  });

  it("同じ名前は全部返し、都道府県を付ければ 1 つになる", () => {
    expect(names("中央区")).toEqual(["北海道札幌市中央区", "東京都中央区"]);
    expect(names("東京都中央区")).toEqual(["東京都中央区"]);
  });

  it("政令市の名前では、市のすべての区と選挙区を返す", () => {
    const [yokohama] = findPlaces(index, "横浜市");
    expect(yokohama!.name).toBe("神奈川県横浜市");
    expect(placeDistricts(yokohama!)).toEqual({ sangiin: ["神奈川"], shugiin: ["神奈川1", "神奈川8", "神奈川10"], municipalities: ["神奈川県横浜市鶴見区", "神奈川県横浜市青葉区"] });
    expect(areasIn(yokohama!, "神奈川1")).toBe("鶴見区");
    expect(areasIn(yokohama!, "神奈川8")).toBe("青葉区の一部");
  });

  it("名前の一部や、町名まで書いた住所では何も返さない", () => {
    for (const query of ["谷区", "浜市", "世田", "世田谷区上野毛", "東京都", "大田区", "", "区"]) expect(names(query)).toEqual([]);
  });
});

it("対応表を取りに行くのは、市区町村名かもしれない語だけ", () => {
  expect(["世田谷", "津市", "つくば"].map(mayBePlace)).toEqual([true, true, true]);
  expect(["", "津", "ふ", "yamada", "100-0001", " 　"].map(mayBePlace)).toEqual([false, false, false, false, false, false]);
});

it("参議院の選挙区は、県をまたぐ郵便番号からは決めない", () => {
  const one = { sangiin: ["福岡"], shugiin: ["福岡11"], municipalities: ["福岡県築上郡吉富町"] };
  const two = { sangiin: ["大分"], shugiin: ["大分3"], municipalities: ["大分県中津市"] };
  const both = { sangiin: ["大分", "福岡"], shugiin: ["大分3", "福岡11"], municipalities: ["福岡県築上郡吉富町", "大分県中津市"] };
  expect(placesFile({ a: one, b: two, c: both }, []).sangiin).toEqual({ 福岡県: "福岡", 大分県: "大分" });
  expect(() => placesFile({ a: one }, [{ pref: "大分県", city: "中津市", shugiin: ["大分3"] }])).toThrow("大分県");
});

describe("公開データ", () => {
  const read = (file: string) => JSON.parse(readFileSync(join(import.meta.dirname, "../../../../data/districts", file), "utf8"));
  let rows: MunicipalityRow[];
  let published: PlaceIndex;
  beforeAll(() => {
    rows = read("municipalities.json");
    published = indexPlaces(placesFile(read("by-zip.json"), rows));
  });

  it("すべての市区町村が、そのままの名前で見つかり、都道府県を付ければ自分だけになる。選挙区はデータのとおり", () => {
    for (const { pref, city, shugiin } of rows) {
      expect(names(city, published)).toContain(pref + city);
      const found = findPlaces(published, pref + city);
      expect(found.map((p) => p.name)).toEqual([pref + city]);
      expect(placeDistricts(found[0]!).shugiin.sort()).toEqual([...shugiin].sort());
    }
  });

  it("同じ名前・字体・「ヶ」の書き方がちがっても、別の場所に決めない", () => {
    expect(names("府中市", published)).toEqual(["東京都府中市", "広島県府中市"]);
    expect(names("伊達市", published)).toEqual(["北海道伊達市", "福島県伊達市"]);
    expect(names("横浜", published)).toEqual(["青森県上北郡横浜町", "神奈川県横浜市"]);
    expect(names("鹿嶋市", published)).toEqual(["茨城県鹿嶋市"]);
    expect(names("鹿島市", published)).toEqual(["佐賀県鹿島市"]);
    expect(names("鎌ヶ谷市", published)).toEqual(["千葉県鎌ケ谷市"]);
    expect(names("長野原町", published)).toEqual(["群馬県吾妻郡長野原町"]);
  });

  it("合区の県は、参議院の選挙区が 2 県で 1 つ", () => {
    expect(findPlaces(published, "松江市")[0]!.sangiin).toBe("鳥取・島根");
  });
});
