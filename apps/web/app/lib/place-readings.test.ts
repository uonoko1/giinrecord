import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { places as fixture, readings } from "../test-fixtures/places";
import type { MemberSummary } from "./data-contract";
import { type ReadingIndex, type ReadingRow, findByReading, indexReadings, readingsFile, readingsInNames } from "./place-readings";
import { type MunicipalityRow, findPlaces, indexPlaces, needsReadings, placesFile } from "./places";

const index = indexReadings(fixture.file, indexPlaces(fixture.file), readings)!;
const names = (query: string, from = index, named = false) => findByReading(from, query, named, []).map((p) => p.name);

describe("findByReading", () => {
  it("かなの市区町村名を、都道府県や政令市の名前を付けても省いても見つける", () => {
    for (const query of ["せたがやく", "セタガヤク", "ｾﾀｶﾞﾔｸ", "せたがや", "せたがや区", "とうきょうとせたがやく", "とうきょう せたがや", "東京都せたがやく"]) expect(names(query)).toEqual(["東京都世田谷区"]);
    for (const query of ["よこはましあおばく", "よこはまあおばく", "あおばく", "かながわけんあおばく", "かながわけんよこはましあおばく"]) expect(names(query)).toEqual(["神奈川県横浜市青葉区"]);
    for (const query of ["よこはまし", "よこはま"]) expect(names(query)).toEqual(["神奈川県横浜市"]);
  });

  it("ローマ字でも、長音や区切りの書き方によらず見つける", () => {
    for (const query of ["setagaya", "Setagaya-ku", "ｓｅｔａｇａｙａｋｕ"]) expect(names(query)).toEqual(["東京都世田谷区"]);
    for (const query of ["chuo-ku", "chuuouku", "Chūō-ku"]) expect(names(query)).toEqual(["北海道札幌市中央区", "東京都中央区"]);
  });

  it("同じ読みは全部返し、都道府県を付ければ 1 つになる", () => {
    expect(names("ちゅうおうく")).toEqual(["北海道札幌市中央区", "東京都中央区"]);
    expect(names("とうきょうとちゅうおうく")).toEqual(["東京都中央区"]);
  });

  it("名前の一部や、町名まで続く語では何も返さない", () => {
    for (const query of ["せたが", "たがや", "せたがやくかみのげ", "とうきょうと", "おおた", "setaga", "あおば し", ""]) expect(names(query)).toEqual([]);
  });

  it("氏名が見つかった語では、「市」などまで打ったものだけを返す", () => {
    expect(names("ふじかわ", index, true)).toEqual([]);
    expect(names("ふじかわし", index, true)).toEqual(["愛知県藤川市"]);
  });
});

it("読みの表を取りに行くのは、かなかローマ字で、氏名だけでは済まない語だけ", () => {
  for (const query of ["せたがや", "せたがや区", "東京都せたがやく", "setagaya"]) expect(needsReadings(query, false)).toBe(true);
  for (const query of ["世田谷区", "世田谷区かみのげ", "藤川たろう", "せ", "せt", "se", "100-0001", ""]) expect(needsReadings(query, false)).toBe(false);
  for (const query of ["ふじかわ", "fujikawa", "きよし"]) expect(needsReadings(query, true, ["ふじかわし"])).toBe(false);
  expect(needsReadings("フジカワシ", true, ["ふじかわし"])).toBe(true);
});

describe("対応表と読みの表の新旧が混ざったとき", () => {
  const rows = (kana?: string): ReadingRow[] => fixture.file.municipalities.map(([pref, city]) => ({ pref, city, prefKana: kana, cityKana: kana }));

  it("並びのちがう対応表とは突き合わせない", () => {
    const older = { ...fixture.file, municipalities: [...fixture.file.municipalities].reverse() };
    expect(indexReadings(older, indexPlaces(older), readings)).toBeNull();
  });

  it("読みの無い古いデータからは、何も見つからない表を作る", () => {
    const file = readingsFile(rows());
    expect(file.kana).toEqual([]);
    const empty = indexReadings(fixture.file, indexPlaces(fixture.file), file)!;
    expect(names("せたがやく", empty)).toEqual([]);
    const written = findPlaces(indexPlaces(fixture.file), "世田谷区");
    expect(findByReading(empty, "せたがやく", false, written)).toEqual(written);
  });
});

describe("公開データ", () => {
  const read = (file: string) => JSON.parse(readFileSync(join(import.meta.dirname, "../../../../data/districts", file), "utf8"));
  const hiragana = (s: string) => s.replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
  let rows: (MunicipalityRow & Required<ReadingRow>)[];
  let kana: string[];
  let published: ReadingIndex;
  let alsoNames: string[];
  let members: MemberSummary[];
  beforeAll(() => {
    rows = read("municipalities.json");
    const file = placesFile(read("by-zip.json"), rows);
    const table = readingsFile(rows);
    kana = table.kana;
    published = indexReadings(file, indexPlaces(file), table)!;
    members = read("../members/index.json");
    alsoNames = readingsInNames(file, table, members);
  });

  it("すべての市区町村が、読みのままで見つかり、都道府県の読みを付ければ自分だけになる", () => {
    for (const { pref, city, prefKana, cityKana } of rows) {
      expect(names(hiragana(cityKana), published, true)).toContain(pref + city);
      expect(names(hiragana(prefKana + cityKana), published)).toEqual([pref + city]);
    }
  });

  it("氏名にも当たる読みを残らず挙げるので、「市」などまで打ったかなは、どの市区町村も取りに行く", () => {
    const names = members.map((m) => m.kana.replace(/\s+/g, ""));
    const shared = rows.map(({ cityKana }) => hiragana(cityKana)).filter((query) => names.some((name) => name.includes(query)));
    expect(shared).toContain("わかやまし");
    expect(shared.filter((query) => !needsReadings(query, true, alsoNames))).toEqual([]);
    expect(alsoNames).toContain("さくら");
    expect(alsoNames.length).toBeLessThan(100);
  });

  it("政令市と郡の読みを、市と区・郡と町村の境目で区切る", () => {
    for (const head of ["ひろしまし あさきたく", "きたぐんまぐん しんとうむら", "にしむろぐん しらはまちょう", "みやけじま みやけむら", "しずおかし しみずく"]) expect(kana).toContain(head);
    expect(kana.filter((k) => k.includes(" ")).length).toBe(rows.filter(({ city }) => /^.+?市.+区$|^.+?郡.+[町村]$|^.+島.+[町村]$/.test(city)).length);
  });

  it("同じ読みの別の市区町村を、どれかに決めない", () => {
    expect(names("ふちゅうし", published)).toEqual(["東京都府中市", "広島県府中市"]);
    expect(names("さくら", published)).toEqual(["栃木県さくら市", "埼玉県さいたま市桜区", "千葉県佐倉市"]);
    expect(names("みよし市", published)).toEqual(expect.arrayContaining(["愛知県みよし市", "広島県三次市", "徳島県三好市"]));
    expect(names("かしまし", published)).toEqual(["茨城県鹿嶋市", "佐賀県鹿島市"]);
  });

  it("「町」「村」は、どちらの読みでも引く", () => {
    for (const query of ["くっちゃんちょう", "くっちゃんまち", "くっちゃん町"]) expect(names(query, published)).toEqual(["北海道虻田郡倶知安町"]);
    expect(names("あさひちょう", published)).toEqual(names("あさひまち", published));
  });

  it("「づ」を「ず」と打っても見つける", () => {
    for (const query of ["やいづし", "やいずし", "yaizu"]) expect(names(query, published)).toEqual(["静岡県焼津市"]);
  });
});
