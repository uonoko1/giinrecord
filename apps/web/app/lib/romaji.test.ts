import { describe, expect, it } from "vitest";
import { romajiKey, romajiPattern } from "./romaji";

const matches = (typed: string, kana: string) => romajiPattern(typed)?.test(romajiKey(kana));

describe("ローマ字で打った氏名と、ふりがなの照合", () => {
  it.each([
    ["Shinji Takeuchi", "たけうち しんじ"],
    ["takeuti sinzi", "たけうち しんじ"],
    ["takeuchishinji", "たけうち しんじ"],
    ["TAKEUCHI, Shinji", "たけうち しんじ"],
    ["Ito Koichi", "いとう こういち"],
    ["itou kouichi", "いとう こういち"],
    ["Itoh Kohichi", "いとう こういち"],
    ["Itō Kōichi", "いとう こういち"],
    ["ohno", "おおの たろう"],
    ["oono", "おおの たろう"],
    ["ono", "おおの たろう"],
    ["shohei", "おおたに しょうへい"],
    ["ohara", "おはら たろう"],
    ["Namba Jun'ichi", "なんば じゅんいち"],
    ["nanba zyuniti", "なんば じゅんいち"],
    ["Hatchoji Teppei", "はっちょうじ てっぺい"],
    ["hattyoji", "はっちょうじ てっぺい"],
    ["Fujitsuka", "ふじつか はな"],
    ["huzituka", "ふじつか はな"],
    ["fujiduka", "ふじづか はな"],
    ["Eri Arufiya", "えり あるふぃや"],
    ["jojiyamamoto", "やまもと じょーじ"],
    ["hirotaka", "いわたひろたか"],
  ])("%s → %s", (typed, kana) => expect(matches(typed, kana)).toBe(true));

  it.each([
    ["abe", "わたなべ しん"],
    ["ito", "さいとう しん"],
    ["kouno", "この しん"],
    ["ohno", "おの しん"],
    ["takaki", "たかあき しん"],
    ["tanaka", ""],
  ])("%s では %s に一致しない", (typed, kana) => expect(matches(typed, kana)).toBe(false));

  it("打っている途中のどこでも消えない", () => {
    for (const [typed, kana] of [["fujitsukashouhei", "ふじつか しょうへい"], ["shoheiohtani", "おおたに しょうへい"], ["jounouchi", "じょうのうち はな"]]) {
      for (let i = 1; i <= typed.length; i++) expect([typed.slice(0, i), matches(typed.slice(0, i), kana)]).toEqual([typed.slice(0, i), true]);
    }
  });

  it("ローマ字でない語は扱わない", () => {
    for (const q of ["", " ", "山田", "ふじk", "東京1", "(", "a.*"]) expect(romajiPattern(q)).toBeNull();
  });
});
