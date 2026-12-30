/** 採決・表決・議案の一覧を件名で絞る。並べ替えはしない。 */
import { foldGlyphs } from "./glyph-fold";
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

const wordsOf = (query: string): string[] => query.split(/\s+/).map(searchKey).filter((w) => w !== "");

const includesAll = (title: string, words: readonly string[]): boolean => words.every((w) => title.includes(w));

/** 空白で区切った語をすべて含むか。全角と半角、かなとカナ、旧字体、年の漢数字、「衆院」と「衆議院」の違いは無視する。 */
export function matchesTitle(text: string, query: string): boolean {
  return includesAll(searchKey(text), wordsOf(query));
}

/** 「皇室典範改正案」の「改正案」、「国旗損壊罪」の「罪」。件名は「…の一部を改正する法律案」なので、呼び名の終わり方は件名に無い。 */
const withoutSuffix = (word: string): string => word.replace(/^(.{2,}?)(?:改正)?(?:法律案|法案|案|罪)?$/, "$1");

/** 語を 2 字以上ずつに区切ると、そのすべてが件名にあるか（「国旗損壊」と「国旗の損壊等の処罰」）。 */
function madeOfPartsOf(title: string, word: string): boolean {
  for (let end = word.length; end >= 2; end--) {
    if (title.includes(word.slice(0, end)) && (end === word.length || madeOfPartsOf(title, word.slice(end)))) return true;
  }
  return false;
}

export type TitleHits<T> = { hits: T[]; /** 入力をそのまま含む件名は無く、区切った語をすべて含むものを出している */ split: boolean };

/** 入力をそのまま含む件名が 1 つも無いときだけ、助詞や「改正案」の違いを越えて探す。 */
export function searchTitles<T>(rows: readonly T[], query: string, textOf: (row: T) => string): TitleHits<T> {
  const words = wordsOf(query);
  const titled = rows.map((row) => ({ row, title: searchKey(textOf(row)) }));
  const rowsWhere = (test: (title: string) => boolean): T[] => titled.filter((t) => test(t.title)).map((t) => t.row);
  const whole = rowsWhere((title) => includesAll(title, words));
  if (whole.length > 0) return { hits: whole, split: false };
  const cores = words.map(withoutSuffix);
  const parts = rowsWhere((title) => cores.every((w) => madeOfPartsOf(title, w)));
  return { hits: parts, split: parts.length > 0 };
}
