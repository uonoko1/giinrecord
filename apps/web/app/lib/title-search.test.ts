import { describe, expect, it } from "vitest";
import { matchedLawNames, matchesTitle, searchTitles } from "./title-search";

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

  it("区切り方が何通りもある長い語でも、すぐに終わる", () => {
    const started = performance.now();
    expect(searchTitles(["及び".repeat(20)], `${"及び".repeat(20)}法`, (t) => t).hits).toEqual([]);
    expect(performance.now() - started).toBeLessThan(500);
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
    expect(matchedLawNames(ROWS[1].title, ROWS[1].laws, "AI法")).toEqual([{ kind: "略称", name: "ＡＩ法", path: "507AC0000000053" }]);
    expect(matchedLawNames(ROWS[0].title, ROWS[0].laws, "教育職員")).toEqual([]);
    expect(matchedLawNames(ROWS[3].title, undefined, "刑訴法")).toEqual([]);
  });
});

describe("名称が変わった法律", () => {
  const NOW = "製造委託等に係る中小受託事業者に対する代金の支払の遅延等の防止に関する法律";
  const OLD = "下請代金支払遅延等防止法";
  const law = { lawId: "331AC0000000120", abbreviations: ["取適法"] };
  const former = { title: OLD, revisionId: "331AC0000000120_20100101_421AC0000000051" };
  const ROWS = [
    { title: `${OLD}の一部を改正する法律案`, laws: [{ ...law, otherTitles: [{ title: NOW }] }] },
    { title: `${NOW}の一部を改正する法律案`, laws: [{ ...law, otherTitles: [former] }] },
    { title: "中小企業等経営強化法の一部を改正する法律案" },
  ];
  const search = (query: string) => searchTitles(ROWS, query, (r) => r.title, (r) => r.laws);
  const names = (row: number, query: string) => matchedLawNames(ROWS[row].title, ROWS[row].laws, query);

  it.each([OLD, NOW, "取適法", "下請代金", "中小受託", "取適法 下請代金"])("「%s」で、旧名称の改正案もいまの名称の改正案も出る", (query) => {
    expect(search(query)).toEqual({ hits: ROWS.slice(0, 2), split: false });
  });

  it.each([`${OLD}改正案`, `${NOW}改正案`])("「%s」でも、両方出る", (query) => {
    expect(search(query)).toEqual({ hits: ROWS.slice(0, 2), split: true });
  });

  it("件名に無い方の名称だけに当たっても、区切ると一致する件名を隠さない", () => {
    const rows = [ROWS[0], { title: "中小事業の受託者の支援に関する法律案" }];
    const searchIn = (query: string) => searchTitles(rows, query, (r) => r.title, (r) => ("laws" in r ? r.laws : undefined));
    expect(searchIn("中小受託")).toEqual({ hits: rows, split: true });
    expect(searchIn("中小受託事業者")).toEqual({ hits: [ROWS[0]], split: false });
  });

  it("名称を 2 つ以上に区切って合わせることはしない", () => {
    expect(search("受託代金").hits).toEqual([ROWS[1]]);
  });

  it("件名に無い方の名称で見つかった行に、その名称と、その名称が載っている版を示す", () => {
    expect(names(0, "中小受託")).toEqual([{ kind: "いまの名称", name: NOW, path: "331AC0000000120" }]);
    expect(names(1, `${OLD}改正案`)).toEqual([{ kind: "旧名称", name: OLD, path: "331AC0000000120/20100101_421AC0000000051" }]);
  });

  it("件名に書かれた語で見つかった行には、もう一方の名称を書かない", () => {
    expect(names(0, OLD)).toEqual([]);
    expect(names(0, "代金")).toEqual([]);
  });

  it("旧名称の件名が略称で見つかったら、いまの名称も示す。いまの名称の件名なら略称だけを示す", () => {
    expect(names(0, "取適法").map((n) => n.kind)).toEqual(["略称", "いまの名称"]);
    expect(names(1, "取適法").map((n) => n.kind)).toEqual(["略称"]);
  });
});
