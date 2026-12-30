/**
 * 明朝 700 の**実測サブセット**（#477）。純粋関数だけ。
 * `pyftsubset` の実行と `data/` の読み取りは `scripts/font-subset.ts` が行う。
 *
 * **なぜ差し替えるのか。** Google の unicode-range 分割は「1 字のために 66 KB」を実在させる。
 * `/members` の展開後（997 名）は 1 字しか使わないスライスが 20 件・1,033 KB で、
 * 明朝 700 の転送量の約半分（#468 の実測、`docs/research/font-subset-member-names.md` §2）。
 * 出る字だけの 1 面に置き換えると、ページによらず 1 面しか引かない。
 *
 * **増えるページもある。** `/` は明朝 700 を 26 字しか使わないので、
 * 今は 8 スライス 114 KB で済んでいるものが 1 面ぶん引かれる。
 * **減る側と増える側の両方がある案**であり、PO は `/members` の減りと釣り合うと判断している（#477）。
 */

/** 差し替える face。#453 の判断（議員名は明朝のまま）に従い、家族もウェイトも変えない。 */
export const SUBSET_FAMILY = "Shippori Mincho";
export const SUBSET_WEIGHT = 700;
/** `sliceFileName({family, weight, slice: "subset"})` と同じ名前。fonts.css と public/fonts/ の両方で使う。 */
export const SUBSET_FILE = "shippori-mincho-700.subset.woff2";
/** 収録する字の一覧。リポジトリにコミットする。 */
export const SUBSET_CHARS_FILE = "shippori-mincho-700.subset.txt";

function codePoints(chars: Iterable<string>): number[] {
  const out = new Set<number>();
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) out.add(cp);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * 範囲を書くのは、**サブセットに無い字がこの face を落としてこない**ようにするため
 * （無い字は明朝を諦めてシステムの明朝に落ちる。#468 §4-1 の実測どおり**名前は消えない**）。
 */
export function subsetUnicodeRange(chars: Iterable<string>): string {
  const runs: [number, number][] = [];
  for (const cp of codePoints(chars)) {
    const last = runs.at(-1);
    if (last && cp === last[1] + 1) last[1] = cp;
    else runs.push([cp, cp]);
  }
  const hex = (n: number) => n.toString(16).toUpperCase();
  return runs
    .map(([start, end]) => (start === end ? `U+${hex(start)}` : `U+${hex(start)}-${hex(end)}`))
    .join(", ");
}

/**
 * コミットする字の一覧の本文。**コードポイント順**に並べるので、
 * 集める順序が変わっても同じ本文になる（＝再生成が冪等で、md5 が一致する）。
 */
export function formatSubsetChars(chars: Iterable<string>): string {
  return `${codePoints(chars)
    .map((cp) => String.fromCodePoint(cp))
    .join("")}\n`;
}

/** `formatSubsetChars` の逆。末尾の改行は字として数えない。 */
export function parseSubsetChars(text: string): Set<string> {
  const out = new Set<string>();
  for (const ch of text) if (ch !== "\n") out.add(ch);
  return out;
}

/** 私用領域・未割り当て・制御・置換文字。どの端末にも字形が無いので、書体が替わるのではなく読めない */
const UNREADABLE = /[\p{Co}\p{Cn}\p{Cs}\p{Cc}\uFFFD]/u;

/** サブセットに無い字を、端末の書体で読める字（`fallback`）と読めない字（`unreadable`）に分ける */
export function missingFromSubset(needed: Iterable<string>, subset: ReadonlySet<string>): { fallback: string[]; unreadable: string[] } {
  const missing = [...needed].filter((c) => !subset.has(c)).sort();
  return { fallback: missing.filter((c) => !UNREADABLE.test(c)), unreadable: missing.filter((c) => UNREADABLE.test(c)) };
}

/** fonts.css に置く 1 面。`renderFontsCss` がそのまま並べられる形にする。 */
export function subsetFace(chars: Iterable<string>) {
  return {
    family: SUBSET_FAMILY,
    weight: SUBSET_WEIGHT,
    slice: "subset",
    unicodeRange: subsetUnicodeRange(chars),
    sourceUrl: "",
  };
}
