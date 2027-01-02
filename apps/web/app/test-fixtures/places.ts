import type { DistrictsMeta } from "@seiji-kiroku/shared";
import { readingsFile } from "../lib/place-readings";
import type { PlacesFile } from "../lib/places";

const tokyoMap = { name: "総務省 衆議院小選挙区選出議員の選挙区（東京都）", url: "https://www.soumu.go.jp/main_content/000853814.pdf", fetchedAt: "2026-12-02T15:59:36.360Z" };

const file: PlacesFile = {
  sangiin: { 北海道: "北海道", 東京都: "東京", 神奈川県: "神奈川", 島根県: "鳥取・島根", 愛知県: "愛知" },
  municipalities: [
    ["北海道", "札幌市中央区", ["北海道1"]],
    ["東京都", "中央区", ["東京2"]],
    ["東京都", "世田谷区", ["東京5", "東京6"]],
    ["神奈川県", "横浜市鶴見区", ["神奈川1"]],
    ["神奈川県", "横浜市青葉区", ["神奈川8", "神奈川10"]],
    ["島根県", "大田市", ["島根1"]],
    ["愛知県", "藤川市", ["愛知5"]],
  ],
};

const meta: DistrictsMeta = {
  fetchedAt: tokyoMap.fetchedAt,
  asOf: { kenAll: "2026-11-30", shugiinDistricts: "2022-12-28" },
  counts: { zips: 1, municipalities: 7, shugiinDistricts: 7, splitMunicipalities: 2 },
  splitMunicipalities: [],
  sources: [tokyoMap],
};

const kana = [
  ["ホッカイドウ", "サッポロシチュウオウク"],
  ["トウキョウト", "チュウオウク"],
  ["トウキョウト", "セタガヤク"],
  ["カナガワケン", "ヨコハマシツルミク"],
  ["カナガワケン", "ヨコハマシアオバク"],
  ["シマネケン", "オオダシ"],
  ["アイチケン", "フジカワシ"],
];

export const places = { file: { ...file, alsoNames: ["ふじかわし"] }, meta };
export const readings = readingsFile(file.municipalities.map(([pref, city], i) => ({ pref, city, prefKana: kana[i]![0], cityKana: kana[i]![1] })));
