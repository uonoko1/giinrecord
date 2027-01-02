/**
 * ローマ字で打った氏名を、名簿のふりがなと比べる。どちらも訓令式の綴りに揃える。
 * 長音は、旅券の綴り（ono・ito）では書かれないので、書いてあっても無くても一致させる。
 */
const CONSONANTS: readonly (readonly [string, string])[] = [
  ["", "あいうえお"], ["k", "かきくけこ"], ["g", "がぎぐげご"], ["s", "さしすせそ"], ["z", "ざじずぜぞ"], ["t", "たちつてと"],
  ["d", "だ\0\0でど"], ["z", "\0ぢづ\0\0"], ["n", "なにぬねの"], ["h", "はひふへほ"], ["b", "ばびぶべぼ"], ["p", "ぱぴぷぺぽ"],
  ["m", "まみむめも"], ["y", "や\0ゆ\0よ"], ["r", "らりるれろ"], ["w", "わ\0\0\0\0"], ["", "\0ゐ\0ゑを"],
];

const SPELLING = new Map([["ん", "n"], ["ー", ""], ["ゔ", "vu"]]);
for (const [consonant, row] of CONSONANTS) [...row].forEach((kana, i) => SPELLING.set(kana, consonant + "aiueo"[i]));
SPELLING.delete("\0");

const SMALL: Readonly<Record<string, string>> = { ぁ: "a", ぃ: "i", ぅ: "u", ぇ: "e", ぉ: "o", ゃ: "ya", ゅ: "yu", ょ: "yo" };

/** 1 拍ずつのローマ字。小さい字は前の拍の母音と置き換え、「っ」は次の拍の子音を重ねる。 */
function moras(kana: string): string[] {
  const out: string[] = [];
  let doubled = false;
  for (const ch of kana) {
    if (ch === "っ") doubled = true;
    else if (SMALL[ch] && out.length > 0) out.push((out.pop() ?? "").slice(0, -1) + SMALL[ch]);
    else {
      const mora = SPELLING.get(ch) ?? ch;
      out.push(doubled ? mora.slice(0, 1) + mora : mora);
      doubled = false;
    }
  }
  return out;
}

/** かな 1 語 → `romajiPattern` が当たる綴り。 */
export const romajiSpelling = (kana: string): string => moras(kana).join("");

/**
 * ふりがな → `姓名 名姓`。姓と名の間に空白が無いふりがなは区切りが分からないので、どの拍からでも一致させる。
 */
export function romajiKey(kana: string): string {
  const words = kana.split(/\s+/).map(moras);
  const parts = words.length > 1 ? words.map((w) => w.join("")) : words[0];
  return parts.map((_, i) => [...parts.slice(i), ...parts.slice(0, i)].join("")).join(" ");
}

const TO_KUNREI: readonly (readonly [RegExp, string])[] = [
  [/[\s'’.,-]/g, ""],
  [/c(?=ch)/g, "t"], [/tch/g, "tty"], [/ch/g, "ty"], [/sh/g, "sy"], [/ts/g, "t"], [/f/g, "h"], [/j(?=[auoe])/g, "zy"], [/j/g, "z"],
  [/([szt])yi/g, "$1i"], [/([st])y$/, "$1"], [/c$/, "t"], [/d(?=[iu])|dz/g, "z"], [/wo/g, "o"],
  [/m(?=[bp])/g, "n"], [/nn(?![aiueoy])/g, "n"],
];

/** oh は、長音（ohno）と、は行の前の「お」（ohara、shohei）のどちらもある。 */
const LONG_VOWELS: Readonly<Record<string, string>> = { o: "o[uo]?", u: "uu?", oh: "o(?:[uo]?h|[uo])" };

/** ローマ字だけの語を、`romajiKey` に当てる式にする。ローマ字でなければ null。 */
export function romajiPattern(query: string): RegExp | null {
  const latin = query.normalize("NFD").replace(/[\u0302\u0304]/g, "").toLowerCase();
  if (!/^[a-z\s'’.,-]+$/.test(latin) || !/[a-z]/.test(latin)) return null;
  const spelling = TO_KUNREI.reduce((s, [from, to]) => s.replace(from, to), latin);
  const loose = spelling.replace(/oh|[ou]/g, (v) => LONG_VOWELS[v]);
  return new RegExp(`(?:^| )${loose}`);
}
