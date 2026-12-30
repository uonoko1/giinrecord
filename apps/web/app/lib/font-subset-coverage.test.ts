/**
 * コミット済みの明朝700 のサブセットが、壊れても痩せてもいないか（#477）。
 *
 * サブセットに無い字は、消えるのではなく端末の書体で出る（#468 の実測。箱の幅も変わらない）。
 * 新しい議員の氏名の字は毎月増えうるので、足りないことはここでは赤にしない。赤にすると、データの PR も、
 * そのあとのコードの PR も全部止まる。足りない字は日次の ETL の最後に `scripts/font-subset-check.ts` が知らせる。
 * ここで赤にするのは、どの端末でも読めない字が `data/` に入ったときと、サブセットそのものが壊れたとき。
 *
 * 静的な語（`.tag` の「事実」、`/terms` の見出しなど）は、ここも日次も見ていない。足したら docs/ops/fonts.md の手順 B で作り直す。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultDataDir } from "./data-files";
import { dataHeadChars } from "./head-font-data-chars";
import { readHeadFontDataSource } from "./head-font-data-source";
import { missingFromSubset, parseSubsetChars, SUBSET_CHARS_FILE, SUBSET_FILE } from "./font-subset";
import { woff2Chars } from "./woff2-cmap";

const fontsDir = path.resolve(import.meta.dirname, "../../public/fonts");
const dataDir = defaultDataDir();

const hasData = (() => {
  try {
    return statSync(path.join(dataDir, "members", "index.json")).isFile();
  } catch {
    return false;
  }
})();

/**
 * **`data/` を舐めるのは 1 回だけ。**（#520 のレビュー指摘 → #501 の flaky に直結していた）
 *
 * 以前は 2 つの `it` がそれぞれ `readHeadFontDataSource()` を呼んでいた。
 * `data/` 全体（members 1,057 / speakerPositions 17,416 / rollCallGroups 4,209 /
 * localVoteMarks 44,527）を**2 回読む**ので、`pnpm test` の並行実行で
 * **20,000ms の `testTimeout` に触れて落ちた**（レビュアーの手元で実際に flake）。
 *
 * **`testTimeout` を上げるのではなく、2 回読むのをやめる。**
 * `vitest.config.ts` の 20,000ms は「折りたたみ系 7.6 秒の倍以上の余裕」として置かれたもので、
 * **この PR がその余裕を食い潰していた**（実測: 単独でも 13.2s + 5.5s = 18.7s）。
 */
const needed = hasData ? dataHeadChars(readHeadFontDataSource(dataDir)) : new Set<string>();

describe("明朝700 のサブセットが壊れていない（#477）", () => {
  const committed = parseSubsetChars(readFileSync(path.join(fontsDir, SUBSET_CHARS_FILE), "utf8"));
  /** **実物の woff2 が持つ字**（`.txt` の主張ではなく、cmap を読んだ結果） */
  const fontChars = woff2Chars(readFileSync(path.join(fontsDir, SUBSET_FILE)));

  it("サブセットの woff2 と、収録した字の一覧がコミットされている", () => {
    expect(statSync(path.join(fontsDir, SUBSET_FILE)).size).toBeGreaterThan(1024);
    // 2026-12-29 の字数。作り直して減ったら、どこかの字を落としている（docs/ops/fonts.md）
    expect(committed.size).toBeGreaterThanOrEqual(1090);
  });

  it("差し替えた 122 面が public/fonts/ に残っていない（消し忘れは転送量ではなくリポジトリの重さ）", () => {
    const leftovers = readdirSync(fontsDir).filter((n) => /^shippori-mincho-700\..*\.woff2$/.test(n) && n !== SUBSET_FILE);
    expect(leftovers).toEqual([]);
  });

  it("fonts.css の Shippori Mincho 700 はサブセットの 1 面だけ", () => {
    const css = readFileSync(path.join(fontsDir, "fonts.css"), "utf8");
    const faces = [...css.matchAll(/url\((shippori-mincho-700\.[^)]+)\)/g)].map((m) => m[1]);
    expect(faces).toEqual([SUBSET_FILE]);
  });

  it.runIf(hasData)("いまの data/ に、どの端末でも読めない字が無い", () => {
    const { unreadable } = missingFromSubset(needed, committed);
    expect(unreadable.map((c) => `U+${c.codePointAt(0)!.toString(16).toUpperCase()}`), "外字や文字化けが data/ に入っている。取り込みを直す").toEqual([]);
  });

  /**
   * #468 の失敗2: 氏名の間の空白を対象から外して、229 名中 **218 名が 1 グリフだけ**
   * フォールバックした。**箱の比較では検出できなかった**（997 件すべて 0 差）。
   *
   * **ただし、いまの `data/` の氏名の区切りは U+3000 ではなく U+0020 だった**（実測 2026-09-05、
   * `index.json` の 1,013 件すべて U+20。U+3000 は 1 件も無い）。
   */
  it.runIf(hasData)("氏名の区切りの空白を、集める側もサブセットも落としていない", () => {
    expect([needed.has(" "), committed.has(" ")]).toEqual([true, true]);
  });

  /**
   * **`.txt` は「入っている」という*主張*であって、証拠ではない**（PR #520 の再レビューで発覚）。
   *
   * レビュアーが **woff2 から「準」(U+6E96) だけ抜き、`.txt` はそのまま**にした実測:
   *
   *     woff2: 179,912 バイト（`> 100_000` の閾値は超えたまま）
   *     → 472 件すべて緑
   *     ブラウザ: 「石井 準一」が
   *       Shippori Mincho:3 / Liberation Serif(SYSTEM):1 / WenQuanYi Zen Hei(SYSTEM):1
   *       ＝**氏名 1 つの中で書体が混ざる**
   *
   * サイズ検査は**痩せた woff2 は捕まえる**が、**サイズを保ったまま中身が欠ける**のは通す
   * （#504「名前を固定した は 値を固定した ではない」と同型）。
   * だから**実物の cmap を読んで突き合わせる**。逆向き（`.txt` にだけ足す）も同時に捕まる。
   */
  it("`.txt` が主張する字は、実物の woff2 にも入っている（U+2715 と U+2FA7 だけが既知の例外）", () => {
    const claimedButMissing = [...committed].filter((c) => !fontChars.has(c));
    expect(claimedButMissing, "`.txt` にあるのに woff2 に無い字。Shippori Mincho が持たない字ならここに足す。持つ字なら作り直しの失敗").toEqual(["\u2715", "\u2FA7"]);
    const inFontButUnclaimed = [...fontChars].filter((c) => !committed.has(c));
    expect(inFontButUnclaimed, "woff2 にあるのに `.txt` に無い字（一覧が古い）").toEqual([]);
  });

  /**
   * **サブセットに「入れたのに収録されない字」が 2 つある。1 つは U+2FA7（⾧、康熙部首の『長』）。**
   *
   * 島根県議会の表決の判（`.member-stamp`、明朝700）に `議⾧` として入っている。
   * 通常の「長」U+9577 ではなく**部首の異体**で、一次資料の表記がそうなっている（丸めない）。
   *
   * **これはサブセットの不具合ではない。Shippori Mincho がこの字を持っていない**
   * （実測: 既存の 122 スライスのどれにも無く、上流 TTF にも無い。BIZ UDPGothic にも無い）。
   * **つまり差し替える前から、この 1 字はシステム書体で描かれていた。**
   *
   * **熊本県議会の反対の記号 `✕`（U+2715）も同じ**（#781）。凡例は `×`（U+00D7）だが、本文に `✕` を使う本がある。
   *
   * ここで固定しておくのは、**将来これを見た人が「サブセットが壊れている」と誤解しないため**である。
   * 収録字数（`.txt`）と実際に font が持つ字数が 2 つずれるのは、この 2 字のせい。
   */
  it("フォント自身が持たない字は、要求しても収録されない（U+2FA7 は差し替え前から明朝で描けていない。U+2715 も同じ）", () => {
    expect(committed.has("\u2FA7")).toBe(true); // 要求はしている（明朝700 の要素に出る字なので）
    expect(fontChars.has("\u2FA7")).toBe(false); // Shippori Mincho がこの字を持っていない
    expect([committed.has("\u2715"), fontChars.has("\u2715")]).toEqual([true, false]);
  });
});
