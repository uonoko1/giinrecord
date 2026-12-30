import { describe, expect, it } from "vitest";
import { matchedAbbreviations, matchesTitle, searchTitles } from "./title-search";

describe("matchesTitle", () => {
  const title = "令和８年度三重県一般会計予算";

  it("語の一部で一致し、全角と半角、かなとカナの違いは無視する", () => {
    expect(matchesTitle(title, "令和8年")).toBe(true);
    expect(matchesTitle("こども条例", "コドモ")).toBe(true);
    expect(matchesTitle(title, "決算")).toBe(false);
  });

  it("空白で区切った語は、すべて含む案件だけに一致する", () => {
    expect(matchesTitle(title, "予算　三重県")).toBe(true);
    expect(matchesTitle(title, "予算 奈良県")).toBe(false);
  });

  it("空白だけの入力は絞り込まない", () => {
    expect(matchesTitle(title, " 　")).toBe(true);
  });

  it("件名の漢数字の年と、数字で打った年は同じとみなす", () => {
    expect(matchesTitle("令和八年度一般会計予算", "令和8年度")).toBe(true);
    expect(matchesTitle("平成三十年度一般会計予算", "平成30年")).toBe(true);
    expect(matchesTitle("平成二十九年度一般会計予算", "平成２９年")).toBe(true);
    expect(matchesTitle("令和元年度一般会計予算", "令和1年")).toBe(true);
    expect(matchesTitle("令和八年度一般会計予算", "令和7年")).toBe(false);
  });

  it("旧字体と「衆院」でも見つかる", () => {
    expect(matchesTitle("日本学術会議法案", "日本學術會議")).toBe(true);
    expect(matchesTitle("現行の衆議院選挙制度の見直し", "衆院選挙制度")).toBe(true);
  });
});

describe("searchTitles", () => {
  const TITLES = [
    "皇室典範等の一部を改正する法律案",
    "国旗の損壊等の処罰に関する法律案",
    "国民年金法等の一部を改正する法律案",
    "日本国憲法の改正手続に関する法律の一部を改正する法律案",
    "令和七年度一般会計補正予算",
    "令和八年度一般会計予算",
  ];
  const search = (query: string) => searchTitles(TITLES, query, (t) => t);

  it.each([
    ["皇室典範改正案", 0],
    ["皇室典範改正", 0],
    ["国旗損壊罪", 1],
    ["国旗損壊処罰法案", 1],
    ["憲法改正手続", 3],
    ["令和7年度補正予算", 4],
  ])("助詞の抜けた「%s」で見つかり、区切って一致したと分かる", (query, index) => {
    expect(search(query)).toEqual({ hits: [TITLES[index]], split: true });
  });

  it("そのまま含む件名があれば、それだけを返す", () => {
    expect(search("国民年金法")).toEqual({ hits: [TITLES[2]], split: false });
  });

  it.each(["国民投票法改正案", "令和9年度予算", "国旗損壊 奈良県", "旗罰", "案", "法"])("一部しか重ならない「%s」に、別の法案を出さない", (query) => {
    expect(search(query).hits.filter((t) => !t.includes(query))).toEqual([]);
  });

  it("空の入力は絞り込まない", () => {
    expect(search(" ")).toEqual({ hits: TITLES, split: false });
  });
});

describe("略称でさがす", () => {
  const ROWS = [
    { title: "公立の義務教育諸学校等の教育職員の給与等に関する特別措置法の一部を改正する法律案", laws: [{ lawId: "346AC0000000077", abbreviations: ["給特法", "教員給与特別措置法"] }] },
    { title: "人工知能関連技術の研究開発及び活用の推進に関する法律案", laws: [{ lawId: "507AC0000000053", abbreviations: ["ＡＩ法"] }] },
    { title: "刑事訴訟法の一部を改正する法律案", laws: [{ lawId: "323AC0000000131", abbreviations: ["刑訴法"] }] },
    { title: "刑訴法という語を件名に含む決議案" },
  ];
  const search = (query: string) => searchTitles(ROWS, query, (r) => r.title, (r) => r.laws);

  it.each([
    ["給特法", [0]],
    ["給特", [0]],
    ["給特法改正", [0]],
    ["給特法改正案", [0]],
    ["給特法案", [0]],
    ["AI法", [1]],
    ["ai法案", [1]],
    ["刑訴法", [2, 3]],
    ["給特法 教育職員", [0]],
    ["給特法 刑訴法", []],
    ["特法", []],
    ["再審法", []],
  ])("「%s」", (query, rows) => {
    expect(search(query)).toEqual({ hits: rows.map((i) => ROWS[i]), split: false });
  });

  it("どの略称で見つかったのかを、出典の文字のまま返す", () => {
    expect(matchedAbbreviations(ROWS[1].laws, "AI法")).toEqual([{ lawId: "507AC0000000053", abbreviation: "ＡＩ法" }]);
    expect(matchedAbbreviations(ROWS[0].laws, "教育職員")).toEqual([]);
    expect(matchedAbbreviations(undefined, "給特法")).toEqual([]);
  });
});
