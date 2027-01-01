/** 採決・表決・議案の一覧を件名で絞る。並べ替えはしない。 */
import { foldGlyphs } from "./glyph-fold";
import type { NamedLaw } from "./law-names";
import { normalizeForSearch } from "./member-search";

const KANJI_DIGITS = "〇一二三四五六七八九";

/** 件名の年は漢数字（「令和八年度」）。元号の直後の漢数字だけを数字にする。 */
function eraYearToDigits(s: string): string {
  return s.replace(/(令和|平成|昭和)(元|[〇一二三四五六七八九十]+)/g, (_, era: string, year: string) => {
    if (year === "元") return `${era}1`;
    const [tens, ones] = year.includes("十") ? year.split("十") : ["", year];
    const digit = (ch: string | undefined, empty: number) => (ch ? KANJI_DIGITS.indexOf(ch) : empty);
    return `${era}${year.includes("十") ? digit(tens, 1) * 10 + digit(ones, 0) : digit(ones, 0)}`;
  });
}

const searchKey = (s: string): string => eraYearToDigits(foldGlyphs(normalizeForSearch(s))).replace(/([衆参])院/g, "$1議院");

/** 1 万件の件名を打つたびに作り直すと、携帯で入力が引っかかる。 */
const titleKeys = new Map<string, string>();
function titleKey(title: string): string {
  const key = titleKeys.get(title) ?? searchKey(title);
  titleKeys.set(title, key);
  return key;
}

const wordsOf = (query: string): string[] => query.split(/\s+/).map(searchKey).filter((w) => w !== "");

const includesAll = (title: string, words: readonly string[]): boolean => words.every((w) => title.includes(w));

/** 空白で区切った語をすべて含むか。全角と半角、かなとカナ、旧字体、年の漢数字、「衆院」と「衆議院」の違いは無視する。 */
export function matchesTitle(text: string, query: string): boolean {
  return includesAll(searchKey(text), wordsOf(query));
}

/** 「皇室典範改正案」の「改正案」、「国旗損壊罪」の「罪」。件名は「…の一部を改正する法律案」なので、呼び名の終わり方は件名に無い。 */
const withoutSuffix = (word: string): string => word.replace(/^(.{2,}?)(?:改正)?(?:法律案|法案|案|罪)?$/, "$1");

/** 「給特法」「給特法改正案」「給特」を同じ略称とみなす。 */
const abbreviationKey = (s: string): string => searchKey(s).toLowerCase().replace(/法?(?:改正(?:法律案|法案|案)?|案)?$/, "");

/** 略称の一部だけの一致は、別の法律を拾うので採らない。 */
const isAbbreviatedAs = (word: string) => (abbreviation: string): boolean => abbreviationKey(abbreviation) === abbreviationKey(word);

const isPartOf = (word: string) => ({ title }: { title: string }): boolean => searchKey(title).includes(word);

const hasAbbreviation = ({ abbreviations }: NamedLaw, word: string): boolean => abbreviations.some(isAbbreviatedAs(word));

const isCalled = (law: NamedLaw, word: string): boolean => hasAbbreviation(law, word) || (law.otherTitles ?? []).some(isPartOf(word));

export type MatchedLawName = { kind: "略称" | "いまの名称" | "旧名称"; name: string; /** e-Gov法令検索で、その名称の載っている版 */ path: string };

/** 件名に無い入力の語が、件名の法律のどの名称に当たったか。旧名称の件名が略称で見つかったら、いまの名称も添える。 */
export function matchedLawNames(title: string, laws: readonly NamedLaw[] = [], query: string): MatchedLawName[] {
  const words = wordsOf(query);
  const missing = words.map(withoutSuffix).filter((w) => !searchKey(title).includes(w));
  return laws.flatMap(({ lawId, abbreviations, otherTitles = [] }) => {
    const abbreviated = abbreviations.filter((a) => words.some((w) => isAbbreviatedAs(w)(a)));
    const titles = otherTitles.filter((t) => missing.some((w) => isPartOf(w)(t)) || (abbreviated.length > 0 && !t.revisionId));
    return [
      ...abbreviated.map((name): MatchedLawName => ({ kind: "略称", name, path: lawId })),
      ...titles.map(({ title: name, revisionId }): MatchedLawName =>
        revisionId ? { kind: "旧名称", name, path: revisionId.replace("_", "/") } : { kind: "いまの名称", name, path: lawId },
      ),
    ];
  });
}

/** 語を 2 字以上ずつに区切ると、そのすべてが件名にあるか（「国旗損壊」と「国旗の損壊等の処罰」）。区切れた位置を 1 度ずつ見るので、長い法律名でも止まらない。 */
function madeOfPartsOf(title: string, word: string): boolean {
  const cuts = new Set([0]);
  for (const from of cuts) {
    for (let to = from + 2; to <= word.length && title.includes(word.slice(from, to)); to++) cuts.add(to);
  }
  return cuts.has(word.length);
}

export type TitleHits<T> = { hits: T[]; /** 入力をそのまま含む件名は無く、区切った語をすべて含むものを出している */ split: boolean };

/**
 * 入力をそのまま含む件名と、件名の法律の略称が入力と同じか、旧名称やいまの名称が入力をそのまま含むもの。
 * 件名にも略称にも無いときだけ、助詞や「改正案」の違いを越えて探す。
 */
export function searchTitles<T>(
  rows: readonly T[],
  query: string,
  textOf: (row: T) => string,
  lawsOf: (row: T) => readonly NamedLaw[] | undefined = () => undefined,
): TitleHits<T> {
  const words = wordsOf(query);
  const titled = rows.map((row) => ({ row, title: titleKey(textOf(row)) }));
  const rowsWhere = (each: readonly string[], inTitle: (title: string, word: string) => boolean, ofLaw: (law: NamedLaw, word: string) => boolean): T[] =>
    titled.filter(({ row, title }) => each.every((w) => inTitle(title, w) || lawsOf(row)?.some((law) => ofLaw(law, w)))).map((t) => t.row);
  const contains = (title: string, w: string): boolean => title.includes(w);
  const whole = rowsWhere(words, contains, isCalled);
  if (rowsWhere(words, contains, hasAbbreviation).length > 0) return { hits: whole, split: false };
  const parts = rowsWhere(words.map(withoutSuffix), madeOfPartsOf, isCalled);
  return { hits: parts, split: parts.length > whole.length };
}
