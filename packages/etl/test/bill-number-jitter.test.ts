import { test } from "node:test";
import assert from "node:assert/strict";
import { joinText, textColumns, textLines } from "../src/sources/local/cell-text.ts";
import { readGlyphPages } from "../src/sources/local/kochi/glyphs.ts";
import { readPages, type Item } from "../src/sources/local/pdf-table.ts";
import { testHalfOfPrefs } from "./bill-number-jitter.ts";
import { byPoints, byUlp, withJitter, type Nudge } from "./pdf-jitter.ts";
import "./pdf-once.ts";

testHalfOfPrefs(0);

test("#1024 ずれは文字の座標に実際に入っている（入らなければ上は必ず緑になる）", async () => {
  const cases = [["tottori/R8.2giketsukekka0325.pdf", readPages], ["kochi/0712.pdf", readGlyphPages]] as const;
  for (const [name, read] of cases) {
    const file = new URL(`fixtures/${name}`, import.meta.url);
    const ys = async (by?: Nudge) => (await withJitter(file, by, read)).flatMap((p) => p.items.map((i) => i.y));
    const before = await ys();
    for (const [by, limit] of [[byUlp(1), 1e-9], [byPoints(1e-5, 1), 1e-3]] as const) {
      const after = await ys(by);
      const moved = after.filter((y, i) => y !== before[i]).length;
      assert.ok(moved > before.length / 4, `${name}: 動いた文字 ${moved} / ${before.length}`);
      assert.ok(after.every((y, i) => Math.abs(y - before[i]) < limit), `${name}: ずれが大きすぎる`);
    }
  }
});

const char = (str: string, x: number, y: number, h = 10): Item => ({ str, x, y, w: 10, h, cx: x + 5, cy: y + h / 2 });

test("#1024 joinText: 同じ行は x の順、行は上から。行の境は文字の高さの半分", () => {
  const eps = 1e-5;
  const cell = [char("第", 0, 100), char("4", 10, 100 - eps), char("号", 20, 100 + eps)];
  assert.equal(joinText(cell), "第4号");
  assert.equal(joinText([...cell].reverse()), "第4号", "入力の順によらない");
  assert.equal(joinText([char("改正", 0, 88), char("条例の", 0, 100), char(" 一部", 30, 100)]), "条例の一部改正");
  // 半分ちょうどは別の行、わずかに下回れば同じ行
  assert.equal(textLines([char("a", 10, 100), char("b", 0, 95)]).length, 2);
  assert.equal(textLines([char("a", 10, 100), char("b", 0, 95.1)]).length, 1);
});

test("#1024 textColumns: 縦書きの見出しは、x がわずかにずれても上から読む", () => {
  const label = [char("事", 50, 90), char("知", 50 + 1e-5, 100), char("出", 50, 70), char("提", 50 - 1e-5, 80)];
  assert.equal(textColumns([char("認定第２号", 70, 85), ...label]).flat().map((i) => i.str).join(""), "知事提出認定第２号");
});
