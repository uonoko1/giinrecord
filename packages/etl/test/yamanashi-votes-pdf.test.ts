import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { unrotate } from "../src/sources/local/aomori/votes-pdf.ts";
import { readPages, type Item } from "../src/sources/local/pdf-table.ts";
import { checkHeaders, legendOf, parseLegend, parseVotePdf, UNKNOWN_LEGEND, type VotePdf } from "../src/sources/local/yamanashi/votes-pdf.ts";

/** 期待値は、PDF を画像にして議員名の列と記号の列を目で見て書いた（2026-12-29）。 */
const bytes = (name: string): Buffer => readFileSync(new URL(`./fixtures/yamanashi/${name}.pdf`, import.meta.url));
const FILES = ["sanpiichiranr050510", "20240321sannpikekka", "r6_06_giansanpi", "0203_sanpiichiran", "sanpiichiran_0323", "sanpiichiran_1217"] as const;
const parsed = new Map<string, VotePdf>();
const read = async (name: (typeof FILES)[number]): Promise<VotePdf> => {
  const hit = parsed.get(name) ?? await parseVotePdf(bytes(name));
  parsed.set(name, hit);
  return hit;
};
const row = (pdf: VotePdf, number: string) => {
  const hits = pdf.rows.filter((r) => r.number === number);
  assert.equal(hits.length, 1, `${number} の行`);
  return hits[0];
};
/** `○` 以外の議員を「氏名=記号」で並べる */
const notYes = (pdf: VotePdf, number: string): string =>
  row(pdf, number).cells.flatMap((c, i) => (c === "○" ? [] : [`${pdf.members[i].nameText.replaceAll(" ", "")}=${c}`])).join(" ");

test("山梨: 会期・議員の数・採決の数", async () => {
  const seen = [];
  for (const f of FILES) {
    const p = await read(f);
    seen.push([p.year, p.month, p.kind, p.members.length, p.rows.length, p.unknownCells]);
  }
  assert.deepEqual(seen, [
    [2023, 5, "臨時会", 37, 7, 0],
    [2024, 2, "定例会", 37, 54, 0],
    [2024, 6, "定例会", 36, 31, 0],
    [2026, 2, "臨時会", 36, 1, 0],
    [2026, 2, "定例会", 36, 58, 0],
    [2026, 12, "定例会", 35, 58, 0],
  ]);
});

test("山梨: 賛成以外の記号が、画像で見た議員に付く", async () => {
  const cases: [(typeof FILES)[number], string, string][] = [
    ["sanpiichiranr050510", "同第4号", "水岸富美男=議 卯月政人=除 名取泰=× 菅野幹子=×"],
    ["sanpiichiranr050510", "同第5号", "水岸富美男=議 宮本秀憲=除 名取泰=× 菅野幹子=×"],
    ["20240321sannpikekka", "同第2号", "水岸富美男=議 渡辺淳也=除 名取泰=× 菅野幹子=×"],
    ["20240321sannpikekka", "議第2号", "水岸富美男=議 名取泰=× 菅野幹子=× 飯島修=×"],
    ["20240321sannpikekka", "第4号", "水岸富美男=議 名取泰=〇 菅野幹子=〇"],
    ["r6_06_giansanpi", "第77号", "卯月政人=議 名取泰=× 菅野幹子=× 飯島修=×"],
    ["0203_sanpiichiran", "第1号", "望月勝=欠 渡辺淳也=議 浅川力三=－ 白壁賢一=－ 久保田松幸=欠 名取泰=× 菅野幹子=× 飯島修=× 志村直毅=×"],
    ["sanpiichiran_0323", "第66号", "望月勝=欠 渡辺淳也=議 土橋亨=－ 清水喜美男=－ 古屋雅夫=－ 笠井辰生=－ 名取泰=× 菅野幹子=× 佐野弘仁=－ 飯島修=× 志村直毅=×"],
    ["sanpiichiran_0323", "同第2号", "望月勝=欠 渡辺淳也=議 大久保俊雄=－ 名取泰=× 菅野幹子=×"],
    ["sanpiichiran_1217", "第139号", "河西敏郎=欠 宮本秀憲=議 土橋亨=× 清水喜美男=× 古屋雅夫=× 笠井辰生=× 深澤健吾=× 名取泰=× 菅野幹子=× 佐野弘仁=× 志村直毅=× 福井太一=×"],
    ["sanpiichiran_1217", "同第8号", "河西敏郎=欠 渡辺淳也=除 宮本秀憲=議 名取泰=× 菅野幹子=×"],
    ["sanpiichiran_1217", "議第22号", "河西敏郎=欠 宮本秀憲=議 藤本好彦=×"],
  ];
  for (const [file, number, want] of cases) assert.equal(notYes(await read(file), number), want, `${file} ${number}`);
});

test("山梨: 行の左側（種別・番号・件名・議決月日・人数・結果）", async () => {
  const left = (p: VotePdf, n: string) => { const { cells: _, ...rest } = row(p, n); return rest; };
  assert.deepEqual(left(await read("sanpiichiran_0323"), "第6-4号"), {
    page: 2, kind: "請願", number: "第6-4号", title: "山梨県上空で行われている米海兵隊の空中給油訓練に関することについて", dateText: "3/23",
    counts: { present: "35", voting: "34", yes: "32", no: "2" }, result: "不採択",
  });
  // 回転したページ。件名の 3 行目が次の行に混ざらない
  assert.equal(row(await read("sanpiichiran_1217"), "第95号").title,
    "山梨県知事、副知事、公営企業の管理者、教育長及び常勤監査委員の通勤手当及び期末手当支給条例及び山梨県特別職の秘書の職の指定等に関する条例中改正の件");
  assert.deepEqual(left(await read("20240321sannpikekka"), "第4号").counts, { present: "37", voting: "36", yes: "36", no: "" }, "反対者数の空欄は空のまま");
  // 種別が 2 列に折り返した縦書き
  assert.equal((await read("0203_sanpiichiran")).rows[0].kind, "知事提出議案");
  for (const f of FILES) {
    const kinds = new Set((await read(f)).rows.map((r) => r.kind));
    assert.deepEqual([...kinds].filter((k) => !["知事提出議案", "議員提出議案", "請願"].includes(k)), [], f);
  }
});

test("山梨: 会派は略称を正式名称にし、隣り合う会派を 1 つにしない", async () => {
  const groupOf = (p: VotePdf, name: string) => p.members.find((m) => m.nameText === name)?.group;
  const dec = await read("sanpiichiran_1217");
  assert.equal(groupOf(dec, "佐野弘仁"), "公明党");
  assert.equal(groupOf(dec, "志村直毅"), "やまなし県民会議");
  assert.equal(groupOf(dec, "望月 勝"), "自由民主党 政風やまなし");
  assert.equal(groupOf(await read("sanpiichiranr050510"), "飯島 修"), "リベラル山梨");
  assert.deepEqual(dec.members.filter((m) => /議員|議長/.test(m.nameText)), [], "役職は氏名に入れない");
});

test("山梨: どの行も記号が議員名の真下（列の幅の半分未満）にある", async () => {
  const MARKS = new Set(["○", "〇", "×", "議", "欠", "除", "－"]);
  let checked = 0;
  for (const f of FILES) {
    const { members } = await read(f);
    for (const raw of await readPages(bytes(f), { maxRuleThickness: 6 })) {
      const lines = new Map<number, Item[]>();
      const page = unrotate(raw);
      for (const i of page.items.filter((x) => MARKS.has(x.str))) lines.set(Math.round(i.cy), [...(lines.get(Math.round(i.cy)) ?? []), i]);
      const rows = [...lines.values()].filter((l) => l.length === members.length).map((l) => l.sort((a, b) => a.cx - b.cx));
      const top = Math.max(...rows.map((l) => l[0].cy));
      const left = rows[0][0].cx - rows[0][0].w;
      // 見出しの「議員」「議長」「副議長」の `議` は 1 人に 1 つ
      const names = page.items.filter((i) => i.str === "議" && i.cy > top + i.h && i.cx > left).sort((a, b) => a.cx - b.cx);
      assert.equal(names.length, members.length, `${f}: 見出しの人数`);
      const half = (names[1].cx - names[0].cx) / 2;
      for (const l of rows) for (const [k, m] of l.entries()) {
        assert.ok(Math.abs(m.cx - names[k].cx) < half, `${f}: ${members[k].nameText} の記号が半セル以上ずれている`);
        checked++;
      }
    }
  }
  assert.ok(checked > 7_000, `母数（${checked}）`);
});

const line = (str: string): Item => ({ str, x: 0, y: 0, w: 1, h: 1, cx: 0, cy: 0 });

test("山梨: 凡例に書かれた意味だけを付け、書かれていない記号には付けない", () => {
  const legend = parseLegend([line("※「○」は賛成、「×」は反対、「議」は議長、「欠」は欠席、「除」は除斥、「ー」は議場に不在を表す。")]);
  assert.equal(legendOf("○", legend), "賛成");
  assert.equal(legendOf("〇", legend), "賛成", "漢数字のゼロ");
  assert.equal(legendOf("－", legend), "議場に不在", "セルは全角ハイフン、凡例は長音");
  assert.equal(legendOf("△", legend), UNKNOWN_LEGEND);
  assert.throws(() => parseLegend([line("賛否一覧")]), /凡例/);
  assert.throws(() => parseLegend([line("「欠」は欠席、「欠」は議場に不在を表す。")]), /2 通りの意味/);
});

test("山梨: 左の列の見出しが 1 つでも入れ替わったら止める", () => {
  // 種別と番号は見出し「議案等番号」を分け合うので、1 列目の幅は 2 つぶん
  const xs = [0, 5, 10, 20, 30, 40, 50, 60, 70, 80];
  const heading = (names: string[]): Item[] => names.map((str, i) => ({ str, x: i * 10, y: 4, w: 10, h: 2, cx: i * 10 + 5, cy: 5 }));
  const known = ["議案等番号", "件名", "議決月日", "出席者数", "表決者数", "賛成者数", "反対者数", "議決結果"];
  const check = (names: string[]) => () => checkHeaders(heading(names), { xs, top: 10, bodyTop: 0 }, "page 1");
  assert.doesNotThrow(check(known));
  assert.throws(check([...known.slice(0, 5), "反対者数", "賛成者数", "議決結果"]), /列の見出しが違う/);
});
