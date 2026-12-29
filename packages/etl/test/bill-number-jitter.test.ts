import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { joinText, textColumns, textLines } from "../src/sources/local/cell-text.ts";
import { readGlyphPages } from "../src/sources/local/kochi/glyphs.ts";
import { readPages, type Item } from "../src/sources/local/pdf-table.ts";
import { byPoints, byUlp, withJitter, type Nudge } from "./pdf-jitter.ts";

/**
 * 座標が丸め誤差ほどずれても、議案の番号と件名が変わらない（#1024）。
 *
 * 数えるのは保存してある PDF だけ。公開している 237 本のうち 210 本（秋田の 27 本は県のサイトが 503 で取れない）は、
 * 2026-12-29 に手元で同じずれを入れて、変わった行 0 / 6,249 行を確かめた。
 */
interface Row { number: string; title: string }
type Parse = (bytes: Buffer) => Promise<{ rows: Row[] } | { sections: { rows: Row[] }[] } | { tables: { rows: Row[] }[] }>;

/** 県ごとの母数。`unreadable` は、ずらさなくても例外になる PDF（様式が違う・文字が無い） */
const FIXTURES: Record<string, { dirs: string[]; read: number; rows: number; unreadable: number }> = {
  akita: { dirs: ["akita", "akita-half-dash"], read: 10, rows: 270, unreadable: 0 },
  aomori: { dirs: ["aomori"], read: 7, rows: 243, unreadable: 0 },
  gunma: { dirs: ["gunma"], read: 9, rows: 137, unreadable: 0 },
  kochi: { dirs: ["kochi"], read: 7, rows: 327, unreadable: 0 },
  kumamoto: { dirs: ["kumamoto"], read: 4, rows: 181, unreadable: 0 },
  mie: { dirs: ["mie", "mie-horizontal-heading"], read: 27, rows: 502, unreadable: 4 },
  miyagi: { dirs: ["miyagi"], read: 13, rows: 649, unreadable: 0 },
  nara: { dirs: ["nara", "nara-term"], read: 15, rows: 465, unreadable: 8 },
  oita: { dirs: ["oita"], read: 7, rows: 166, unreadable: 0 },
  okinawa: { dirs: ["okinawa"], read: 7, rows: 185, unreadable: 0 },
  saga: { dirs: ["saga"], read: 11, rows: 333, unreadable: 1 },
  shiga: { dirs: ["shiga"], read: 8, rows: 56, unreadable: 1 },
  shimane: { dirs: ["shimane"], read: 13, rows: 558, unreadable: 13 },
  tokushima: { dirs: ["tokushima", "tokushima-term"], read: 24, rows: 674, unreadable: 1 },
  tottori: { dirs: ["tottori", "tottori-term"], read: 14, rows: 466, unreadable: 1 },
  yamanashi: { dirs: ["yamanashi"], read: 6, rows: 209, unreadable: 0 },
};

/** 公開している期間の外の PDF で、まだずれに弱いもの。公開の対象に入れるときは先に直す */
const NOT_PUBLISHED: Record<string, string> = {
  "000073636.pdf": "三重 2013 年。もともと 1e-5 pt の誤差がある本で、足すと列見出しが読めず例外になる",
  "Kg274_250628-sanpi.pdf": "滋賀。回転した PDF で、ずらすと例外になる",
};

const fixtureUrls = (dirs: readonly string[]): URL[] =>
  dirs.flatMap((dir) => readdirSync(new URL(`fixtures/${dir}/`, import.meta.url))
    .filter((f) => f.endsWith(".pdf") && !(f in NOT_PUBLISHED))
    .map((f) => new URL(`fixtures/${dir}/${f}`, import.meta.url)));

for (const [pref, want] of Object.entries(FIXTURES)) {
  test(`#1024 ${pref}: 座標を 1 ulp / 1e-5 pt ずらしても番号と件名が変わらない`, async () => {
    const { parseVotePdf } = (await import(`../src/sources/local/${pref}/votes-pdf.ts`)) as { parseVotePdf: Parse };
    const bills = (file: URL, by?: Nudge) => withJitter(file, by, async (bytes) => {
      const pdf = await parseVotePdf(bytes);
      return ("rows" in pdf ? pdf.rows : ("sections" in pdf ? pdf.sections : pdf.tables).flatMap((t) => t.rows)).map((r) => `${r.number}｜${r.title}`);
    });
    const seen = { read: 0, rows: 0, unreadable: 0 };
    for (const [k, file] of fixtureUrls(want.dirs).entries()) {
      const before = await bills(file).catch(() => undefined);
      if (!before) { seen.unreadable++; continue; }
      seen.read++;
      seen.rows += before.length;
      assert.deepEqual(await bills(file, byUlp(k + 1)), before, `${file.pathname}: 1 ulp`);
      assert.deepEqual(await bills(file, byPoints(1e-5, k + 1)), before, `${file.pathname}: 1e-5 pt`);
    }
    assert.deepEqual(seen, { read: want.read, rows: want.rows, unreadable: want.unreadable }, "母数");
  });
}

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
