import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import "./pdf-once.ts";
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

/** 県の半分だけを流す。PDF を読む時間が長いので、2 つのファイルに分けて同時に走らせる */
export function testHalfOfPrefs(half: 0 | 1): void {
  for (const [pref, want] of Object.entries(FIXTURES).filter((_, i) => i % 2 === half)) testJitter(pref, want);
}

function testJitter(pref: string, want: (typeof FIXTURES)[string]): void {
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
