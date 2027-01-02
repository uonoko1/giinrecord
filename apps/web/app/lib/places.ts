/**
 * 市区町村名 → 選挙区。対応表はビルドが data/districts/ から作り（scripts/shard-districts.ts）、議員一覧が必要になったときだけ fetch する。
 * 同じ名前の市区町村は全部返し、どれかを選ばない。
 */
import type { ZipDistricts } from "@seiji-kiroku/shared";
import { DISTRICTS_DATA_PATH, prefecturesOf } from "./districts";
import { foldGlyphs } from "./glyph-fold";
import { plainKey } from "./member-search";
import { romajiPattern } from "./romaji";

export const PLACES_URL = `/${DISTRICTS_DATA_PATH}/places.json`;
export const READINGS_URL = `/${DISTRICTS_DATA_PATH}/place-readings.json`;

/** data/districts/municipalities.json の 1 行。 */
export interface MunicipalityRow {
  pref: string;
  city: string;
  shugiin: string[];
}

/** 配る形。キー名を 1,892 回くり返さない。 */
export interface PlacesFile {
  /** 都道府県 → 参議院の選挙区 */
  sangiin: Record<string, string>;
  municipalities: [pref: string, city: string, shugiin: string[]][];
  /** 議員の氏名にも当たる読みのうち、市区町村も出すもの（「わかやまし」）。氏名が見つかった語では、ここに無ければ読みの表を取りに行かない */
  alsoNames?: string[];
}

export interface Place {
  /** 「東京都世田谷区」「神奈川県横浜市」 */
  name: string;
  pref: string;
  sangiin: string;
  /** 政令市と郡は、その区と町村のすべて。`name` は親の名前を除いたもの（「青葉区」） */
  municipalities: { name: string; fullName: string; shugiin: string[] }[];
}

export type PlaceIndex = Record<"exact" | "loose", ReadonlyMap<string, Place[]>> & { prefectures: string[] };

export function placesFile(byZip: Record<string, ZipDistricts>, rows: readonly MunicipalityRow[]): PlacesFile {
  const sangiin: Record<string, string> = {};
  for (const zip of Object.values(byZip)) {
    const [pref, other] = prefecturesOf(zip);
    if (pref && !other) sangiin[pref] = zip.sangiin[0]!;
  }
  const unknown = rows.find((row) => !sangiin[row.pref]);
  if (unknown) throw new Error(`places: no sangiin district for ${unknown.pref}`);
  return { sangiin, municipalities: rows.map(({ pref, city, shugiin }) => [pref, city, shugiin]) };
}

/** 「横浜市青葉区」→ 横浜市と青葉区、「虻田郡倶知安町」→ 虻田郡と倶知安町。 */
export function splitCity(city: string): { parent: string; name: string } {
  const [, parent = "", name = city] = /^(.+?市)(.+区)$/.exec(city) ?? /^(.+?郡|三宅島|八丈島)(.+[町村])$/.exec(city) ?? [];
  return { parent, name };
}

const stem = (name: string): string => name.replace(/[市区町村]$/, "");
/** 「鎌ヶ谷」「鎌ケ谷」「鎌が谷」。 */
const looseKey = (key: string): string => foldGlyphs(key).replace(/[ゖが]/g, "け");

const MIN_LENGTH = 2;

/** 氏名と区別できない長さの語と、ローマ字・郵便番号では、対応表を取りに行かない。 */
export function mayBePlace(query: string): boolean {
  const key = plainKey(query);
  return key.length >= MIN_LENGTH && /[^\p{ASCII}]/u.test(key);
}

/** 「いんざいし」「いんざい市」「千葉県いんざいし」。ほかの漢字が混ざる語は、氏名か町名。 */
const KANA_PLACE = /^(?:.{2,3}[都道府県])?[ぁ-ん][ぁ-んー]+[市区町村郡]?$/;

/** 読みの表（かな・ローマ字の市区町村名）を取りに行く語。氏名が見つかった語（`named`）では、対応表が挙げたものだけ。 */
export function needsReadings(query: string, named: boolean, alsoNames: readonly string[] = []): boolean {
  const key = plainKey(query);
  if (named) return alsoNames.includes(key);
  return KANA_PLACE.test(key) || (key.length >= 3 && romajiPattern(key) !== null);
}

export function indexPlaces({ sangiin, municipalities }: PlacesFile): PlaceIndex {
  const exact = new Map<string, Place[]>();
  const loose = new Map<string, Place[]>();
  const put = (map: Map<string, Place[]>, key: string, place: Place) => {
    const known = map.get(key) ?? [];
    if (!known.includes(place)) map.set(key, [...known, place]);
  };
  const add = (place: Place, names: string[]) => {
    for (const key of names.map(plainKey).filter((k) => k.length >= MIN_LENGTH)) {
      put(exact, key, place);
      put(loose, looseKey(key), place);
    }
  };
  const parents = new Map<string, Place>();
  for (const [pref, city, shugiin] of municipalities) {
    const { parent, name } = splitCity(city);
    const fullName = pref + city;
    const place = { pref, sangiin: sangiin[pref]! };
    add({ ...place, name: fullName, municipalities: [{ name, fullName, shugiin }] }, [city, name, stem(name), stem(parent) + name]);
    if (!parent) continue;
    const group = parents.get(pref + parent) ?? { ...place, name: pref + parent, municipalities: [] };
    group.municipalities.push({ name, fullName, shugiin });
    parents.set(group.name, group);
    add(group, [parent, stem(parent)]);
  }
  return { exact, loose, prefectures: Object.keys(sangiin) };
}

const shortPrefecture = (pref: string): string => pref.replace(/[都府県]$/, "");

/** 名前の全体が一致する市区町村・政令市・郡。都道府県は「東京都」「東京」のどちらを前に付けてもよい。 */
function namedPlaces(map: PlaceIndex["exact"], prefectures: string[], key: string): Place[] {
  const plain = map.get(key);
  if (plain) return plain;
  for (const head of [(pref: string) => pref, shortPrefecture]) {
    const found = prefectures.filter((pref) => key.startsWith(head(pref))).flatMap((pref) => (map.get(key.slice(head(pref).length)) ?? []).filter((p) => p.pref === pref));
    if (found.length > 0) return found;
  }
  return [];
}

/**
 * 「昭和町1-1」の昭和町は、ほかの市の町名かもしれない。住所の先頭の町村は、都道府県か郡が付いているときだけ市区町村と読む。
 * 「四日市場」を四日市市と読まないよう、市・区・町・村まで書いた名前に限る。
 */
function startsAddress({ name, pref, municipalities }: Place, head: string): boolean {
  const city = name.slice(pref.length);
  const own = municipalities.length === 1 ? municipalities[0]!.name : city;
  const written = [city, own].find((n) => looseKey(head).endsWith(looseKey(plainKey(n))));
  if (!written || head.endsWith("郡")) return false;
  return /[市区]$/.test(head) || head.includes("郡") || (head.length > written.length && head.startsWith(shortPrefecture(pref)));
}

/** 市区町村名か、市区町村名で始まる住所。住所は、いちばん長く一致する名前で読む（「千葉市川市八幡」は千葉市でなく市川市）。 */
export function findPlaces({ exact, loose, prefectures }: PlaceIndex, query: string): Place[] {
  if (!mayBePlace(query)) return [];
  const key = plainKey(query);
  for (let length = key.length; length >= MIN_LENGTH; length--) {
    const head = key.slice(0, length);
    for (const [map, k] of [[exact, head], [loose, looseKey(head)]] as const) {
      const found = namedPlaces(map, prefectures, k).filter((p) => length === key.length || startsAddress(p, head));
      if (found.length > 0) return found;
    }
  }
  return [];
}

const collator = new Intl.Collator("ja", { numeric: true });

export function placeDistricts({ sangiin, municipalities }: Place): Required<ZipDistricts> {
  const shugiin = [...new Set(municipalities.flatMap((m) => m.shugiin))].sort(collator.compare);
  return { sangiin: [sangiin], shugiin, municipalities: municipalities.map((m) => m.fullName) };
}

/** 政令市・郡の中で、その小選挙区に入る区・町村。 */
export function areasIn({ municipalities }: Place, district: string): string {
  const inside = municipalities.filter((m) => m.shugiin.includes(district));
  return inside.map((m) => (m.shugiin.length > 1 ? `${m.name}の一部` : m.name)).join("、");
}
