/**
 * かな・ローマ字の市区町村名 → 市区町村。読みは日本郵便の KEN_ALL にあるものだけを使い、作らない。
 * 読みの表は places.json と別のファイルにし、かなかローマ字で打った地名かもしれない語のときだけ、この部品ごと読む。
 */
import type { MemberSummary } from "./data-contract";
import { filterMembers, plainKey } from "./member-search";
import { type Place, type PlaceIndex, type PlacesFile, findPlaces, indexPlaces, splitCity } from "./places";
import { romajiPattern, romajiSpelling } from "./romaji";

export interface ReadingsFile {
  /** どの places.json と並びが同じか。キャッシュで新旧が混ざったまま突き合わせると、別の市の読みになる */
  of: number;
  prefectures: Record<string, string>;
  /** places.json の municipalities と同じ並び。政令市・郡のうしろは空白で区切る（「よこはまし あおばく」） */
  kana: string[];
}

export interface ReadingRow {
  pref: string;
  city: string;
  prefKana?: string;
  cityKana?: string;
}

export interface ReadingIndex {
  kana: ReadonlyMap<string, Place[]>;
  /** 「市」「区」「町」「村」を省いた読み。氏名と同じ綴りが多い */
  stems: ReadonlyMap<string, Place[]>;
  /** 住所の先頭に付けた都道府県の書き方 → 都道府県 */
  heads: [head: string, pref: string][];
}

const orderKey = (names: string[]): number => [...names.join("\n")].reduce((h, ch) => (h * 31 + ch.codePointAt(0)!) | 0, 0);

const PARENT_ENDS: Readonly<Record<string, string>> = { 市: "し", 郡: "ぐん", 島: "じま" };

function sharedStart(words: string[]): string {
  let n = 0;
  while (words.every((w) => n < w.length && w[n] === words[0]![n])) n++;
  return words[0]!.slice(0, n);
}

/** 読みには市と区の境目が無い。同じ市・郡の全部に共通する先頭のうち、いちばん後ろの「し」「ぐん」「じま」で区切る。 */
function parentReading(parent: string, children: string[]): string {
  const end = PARENT_ENDS[parent.slice(-1)]!;
  const shared = sharedStart(children.map((c) => c.slice(0, -1)));
  const at = shared.lastIndexOf(end);
  return at < 0 ? "" : shared.slice(0, at + end.length);
}

/** 読みの無い行がある（古い月次 ETL の）データでは、どの行の読みも配らない。 */
export function readingsFile(rows: readonly ReadingRow[]): ReadingsFile {
  const of = orderKey(rows.map((r) => r.pref + r.city));
  if (!rows.every((r) => r.prefKana && r.cityKana)) return { of, prefectures: {}, kana: [] };
  const children = new Map<string, string[]>();
  const read = rows.map(({ pref, city, cityKana }) => ({ parent: splitCity(city).parent, key: pref + splitCity(city).parent, kana: plainKey(cityKana!) }));
  for (const { parent, key, kana } of read) if (parent) children.set(key, [...(children.get(key) ?? []), kana]);
  const kana = read.map(({ parent, key, kana }) => {
    const head = parent && parentReading(parent, children.get(key)!);
    return head ? `${head} ${kana.slice(head.length)}` : kana;
  });
  return { of, prefectures: Object.fromEntries(rows.map((r) => [r.pref, plainKey(r.prefKana!)])), kana };
}

/** 「町」と「村」は、正しい読みを知らずに打つ人がいるので、どちらの読みでも引く（同じ名前が増えれば全部並ぶ）。 */
const ENDINGS: readonly (readonly [end: string, spoken: readonly string[]])[] = [
  ["市", ["し"]],
  ["区", ["く"]],
  ["町", ["ちょう", "まち"]],
  ["村", ["むら", "そん"]],
  ["郡", ["ぐん"]],
  ["島", ["じま"]],
];

function spoken(name: string, kana: string): { stem: string; full: string[] } {
  const ends = ENDINGS.find(([end]) => name.endsWith(end))?.[1] ?? [];
  const own = ends.find((end) => kana.endsWith(end));
  if (!own) return { stem: kana, full: [kana] };
  const stem = kana.slice(0, -own.length);
  return { stem, full: ends.map((end) => stem + end) };
}

/** 「ず」「じ」と打つ人がいる「づ」「ぢ」。 */
const soundKey = (kana: string): string => kana.replace(/づ/g, "ず").replace(/ぢ/g, "じ");

/** 「いんざい市」の「市」をかなにする。 */
function readingKey(query: string): string {
  const spokenEnd = (_: string, kana: string, end: string) => kana + ENDINGS.find(([e]) => e === end)![1][0];
  return plainKey(query).replace(/([ぁ-んー])([市区町村郡])$/, spokenEnd);
}

/** 並びのちがう places.json とは突き合わせず、null を返す。 */
export function indexReadings(places: PlacesFile, index: PlaceIndex, file: ReadingsFile): ReadingIndex | null {
  if (file.of !== orderKey(places.municipalities.map(([pref, city]) => pref + city))) return null;
  const kana = new Map<string, Place[]>();
  const stems = new Map<string, Place[]>();
  const put = (map: Map<string, Place[]>, keys: string[], [place]: Place[]) => {
    for (const key of keys.flatMap((k) => [k, soundKey(k)])) {
      const known = map.get(key) ?? [];
      if (place && key.length >= 2 && !known.includes(place)) map.set(key, [...known, place]);
    }
  };
  file.kana.forEach((reading, i) => {
    const [pref, city] = places.municipalities[i]!;
    const { parent, name } = splitCity(city);
    const [head, tail] = reading.includes(" ") ? (reading.split(" ") as [string, string]) : ["", reading];
    const own = findPlaces(index, pref + city);
    const ownKana = spoken(name, tail);
    put(kana, [...ownKana.full, ...ownKana.full.map((full) => head + full)], own);
    put(stems, [ownKana.stem], own);
    if (!head) return;
    const group = findPlaces(index, pref + parent);
    const groupKana = spoken(parent, head);
    put(kana, ownKana.full.map((full) => groupKana.stem + full), own);
    put(kana, groupKana.full, group);
    put(stems, [groupKana.stem], group);
  });
  const prefectures = Object.entries(file.prefectures);
  const heads = prefectures.flatMap(([pref, read]): [string, string][] => [[pref, pref], [read, pref], [read.replace(/(?:けん|ふ|と)$/, ""), pref]]);
  return { kana, stems, heads };
}

/** 読みは 1 万語に満たないので、1 度だけローマ字にする。 */
const spellings = new Map<string, string>();
function spelling(reading: string): string {
  const known = spellings.get(reading) ?? romajiSpelling(reading);
  spellings.set(reading, known);
  return known;
}

/**
 * 読みの全体が一致する市区町村・政令市・郡を全部。氏名が見つかった語（`named`）では、「市」などまで打ったものだけ。
 * `written` は、その語のままの字で見つかった市区町村。「さくら」は、さくら市のほか佐倉市かもしれないので、氏名があっても足す。
 */
export function findByReading({ kana, stems, heads }: ReadingIndex, query: string, named: boolean, written: Place[]): Place[] {
  const maps = named && written.length === 0 ? [kana] : [kana, stems];
  const lookup = (key: string) => maps.flatMap((map) => map.get(key) ?? []);
  const romaji = romajiPattern(query.normalize("NFKC"));
  const whole = romaji && new RegExp(`${romaji.source}$`);
  const key = readingKey(query);
  const found = whole
    ? maps.flatMap((map) => [...map].filter(([reading]) => whole.test(spelling(reading))).flatMap(([, places]) => places))
    : [...lookup(key), ...heads.filter(([head]) => key.startsWith(head)).flatMap(([head, pref]) => lookup(key.slice(head.length)).filter((p) => p.pref === pref))];
  return [...new Set([...written, ...found])];
}

/** ビルドで `PlacesFile.alsoNames` を作る。 */
export function readingsInNames(places: PlacesFile, file: ReadingsFile, members: readonly MemberSummary[]): string[] {
  const index = indexPlaces(places);
  const readings = indexReadings(places, index, file)!;
  // 全部の読みを全員の検索にかけると分単位になるので、先に、氏名（姓名と名姓）のどこにも無い綴りを落とす。
  const names = members.flatMap(({ name, kana }) => [name, kana, kana.split(/\s+/).reverse().join("")].map(plainKey)).join("\n");
  return [...new Set([...readings.kana.keys(), ...readings.stems.keys()])].filter((key) => {
    if (!names.includes(key)) return false;
    const written = findPlaces(index, key);
    return findByReading(readings, key, true, written).length > written.length && filterMembers(members, { query: key }).length > 0;
  });
}
