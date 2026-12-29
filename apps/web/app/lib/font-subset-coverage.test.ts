/**
 * **コミット済みのサブセットが、いまの `data/` を覆っているか**（#477）。
 *
 * PO の判断1により、サブセットは**リポジトリにコミットする**（ビルド時に Google から取らない）。
 * その代わり「議員が入れ替わって字が増えたとき、**サブセットが古くなる**」ことが起こる。
 *
 * **それ自体は許容されている。** #468 の実測どおり、サブセットに無い字は
 * **表示されなくなるのではなく、書体がシステムの明朝に落ちるだけ**である
 * （`getPlatformFontsForNode` で確認済み。箱の幅も変わらない）。
 * 「記録が出ない」ではないので、このプロジェクトの原則には抵触しない。
 *
 * **許容されていないのは「気づけないこと」。** 転送量も箱も変わらないので、
 * **この検査が無ければ誰も気づかない。** だからここで落とす。
 *
 * 落ちたときにやること:
 *
 *     pnpm --filter web build
 *     PYFTSUBSET=.venv/bin/pyftsubset pnpm --filter web font-subset
 *
 * （手順は `docs/ops/fonts.md`。`pyftsubset` は手元にだけ入れればよい。CI では走らない）
 *
 * **この検査が見るのは `data/` 側だけ**である。
 * **静的な語（`.tag` の「事実」、`/terms` の見出しなど）は、何も守っていない。**
 * ソースに新しい語を書いても `pnpm test` は緑のまま
 * （実測 #520: `terms.tsx` の「準拠法と変更」を「準據法と變更」に変えて **1,164 件すべて緑**）。
 * `head-font-chars.test.ts` が守るのは**関数の振る舞い**であって、収録字ではない。
 * **「`scripts/font-subset.ts` の再実行が守る」とは書けない——再実行を忘れたら何も守らない。**
 * **実態より強い主張をしない**ためにここに書いておく。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defaultDataDir } from "./data-files";
import { dataHeadChars } from "./head-font-data-chars";
import { readHeadFontDataSource } from "./head-font-data-source";
import { parseSubsetChars, SUBSET_CHARS_FILE, SUBSET_FILE } from "./font-subset";
import { woff2Chars } from "./woff2-cmap";

const fontsDir = path.resolve(import.meta.dirname, "../../public/fonts");
const dataDir = defaultDataDir();

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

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

describe("明朝700 のサブセットが data/ を覆っている（#477）", () => {
  const committed = parseSubsetChars(readFileSync(path.join(fontsDir, SUBSET_CHARS_FILE), "utf8"));
  /** **実物の woff2 が持つ字**（`.txt` の主張ではなく、cmap を読んだ結果） */
  const fontChars = woff2Chars(readFileSync(path.join(fontsDir, SUBSET_FILE)));

  it("サブセットの woff2 と、収録した字の一覧がコミットされている", () => {
    expect(statSync(path.join(fontsDir, SUBSET_FILE)).size).toBeGreaterThan(1024);
    expect(committed.size).toBeGreaterThan(700);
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

  it.runIf(hasData)("いまの data/ に出る字が、1 字残らずサブセットに入っている", () => {
    const missing = [...needed].filter((c) => !committed.has(c)).sort();
    // 落ちたら: pnpm --filter web build && PYFTSUBSET=.venv/bin/pyftsubset pnpm --filter web font-subset
    expect(missing, `明朝700 のサブセットに ${missing.length} 字足りない: ${missing.join("")}（docs/ops/fonts.md の手順で作り直す）`).toEqual([]);
  });

  /**
   * #468 の失敗2: 氏名の間の空白を対象から外して、229 名中 **218 名が 1 グリフだけ**
   * フォールバックした。**箱の比較では検出できなかった**（997 件すべて 0 差）。
   *
   * **ただし、いまの `data/` の氏名の区切りは U+3000 ではなく U+0020 だった**（実測 2026-09-05、
   * `index.json` の 1,013 件すべて U+20。U+3000 は 1 件も無い）。
   * 調査は「全角空白」と書いているので、**字を名指しで固定すると、実態と違うものを守ることになる**。
   * だから名指しではなく「**目に見えない字が 1 つも欠けていない**」を検査する。
   */
  /**
   * **`data/` を見ずにビルド済み HTML だけで作ると、1,057 名中 204 名の氏名に欠けが出る**（実測 2026-09-05）。
   *
   *     HTML のみ  644 字 -> 欠けの出る議員 204 / 1057（衛藤 晟一・小沼 巧・片山 さつき …）
   *     data のみ  877 字 -> 0 / 1057
   *     和集合     943 字 -> 0 / 1057
   *
   * `/members` は 200 件で折りたたまれ（#340）、議員ページのタブも折りたたまれるので、
   * **HTML には 229 名ぶんしか入っていない**。#468 の調査は「20 件のサンプル + ページ走査」で
   * 字を集めており、**その方法では原理的に集まらない字がある**。
   *
   * 逆に **HTML にしか無い字も 66 字ある**（`.tag` の「事実」「推定」など、`data/` に無い静的な語）。
   * これが調査の「失敗1」（議員名の字だけで作って `/` `/coverage` `/assemblies` が
   * システムフォントに落ちた）の正体である。**どちらか片方では必ず足りない。**
   *
   * ここでは `data/` 側だけを検査する（HTML はビルドが要る）。この検査が守るのは
   * 「**新しい議員が入って字が増えたら落ちる**」ことであって、静的な語が増える経路ではない。
   * そちらは `scripts/font-subset.ts` の再実行が見る。**強い主張をしない。**
   */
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
  /**
   * **異体字セレクタ（SVS U+FE00–FE0F / IVS U+E0100–E01EF）は「描ける／描けない」の対象ではない。**
   * **幅 0 で、それ自体は 1 つも描かれない**——直前の字の字形を選ぶだけの符号である。
   * **フォントにその符号のグリフは無く、あってはならない。**
   *
   * **2026-09-13、青森県議会（#750）を足して実際に引っ掛かった**——
   * 名簿の `櫛󠄁引 ユキ子` の `櫛` は `U+6ADB U+E0101` で、**`櫛` U+6ADB は woff2 に入っている。**
   * **この氏名は明朝で描ける。** それを「描けない」と報告するのは偽陽性である。
   *
   * **「セレクタを無視すれば全部通る」ようにはなっていない**——`櫛` 本体が抜ければ落ちる。
   * **除外が空回りしていないこと**は、上の test が「セレクタを持つ氏名が実在する」ことで固定する。
   */
  const isVariationSelector = (c: string): boolean => /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u.test(c);
  const nameGlyphs = (name: string | undefined): string[] => [...(name ?? "")].filter((c) => !isVariationSelector(c));

  it("`.txt` が主張する字は、実物の woff2 にも入っている（U+2715 と U+2FA7 だけが既知の例外）", () => {
    const claimedButMissing = [...committed].filter((c) => !fontChars.has(c));
    expect(claimedButMissing, "`.txt` にあるのに woff2 に無い字（U+2715 と U+2FA7 以外は退行）").toEqual(["\u2715", "\u2FA7"]);
    const inFontButUnclaimed = [...fontChars].filter((c) => !committed.has(c));
    expect(inFontButUnclaimed, "woff2 にあるのに `.txt` に無い字（一覧が古い）").toEqual([]);
  });

  it.runIf(hasData)("議員 1,057 名全員の氏名が、**実物の woff2 で**描ける", () => {
    const index = readJson<{ name?: string }[]>(path.join(dataDir, "members", "index.json")) ?? [];
    expect(index.length).toBeGreaterThan(1000);
    // `.txt` ではなく **font の cmap** で引く。1 字でも欠ければ、その氏名は書体が混ざる
    const broken = index.filter((m) => nameGlyphs(m.name).some((c) => !fontChars.has(c))).map((m) => m.name);
    expect(broken, `${broken.length} 名の氏名に、実物の woff2 に無い字がある`).toEqual([]);
    // **異体字セレクタを持つ氏名が実在すること**を固定する（下の `nameGlyphs` の除外が空回りしないように）
    const withVs = index.filter((m) => [...(m.name ?? "")].some(isVariationSelector)).map((m) => m.name);
    expect(withVs, "異体字セレクタを持つ氏名（青森 #750 の `櫛󠄁引 ユキ子`）").toEqual(["櫛\u{E0101}引 ユキ子"]);
  });

  it.runIf(hasData)("議員 1,057 名全員の氏名が、1 字残らずサブセットに入っている", () => {
    const index = readJson<{ name?: string }[]>(path.join(dataDir, "members", "index.json")) ?? [];
    expect(index.length).toBeGreaterThan(1000);
    const incomplete = index.filter((m) => nameGlyphs(m.name).some((c) => !committed.has(c))).map((m) => m.name);
    expect(incomplete, `${incomplete.length} 名の氏名に、サブセットに無い字がある`).toEqual([]);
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

  it.runIf(hasData)("目に見えない字（空白の類）が 1 つも落ちていない", () => {
    const invisible = [...needed].filter((c) => /\s/u.test(c) || c === "　");
    expect(invisible.length, "data/ の明朝700 の欄に空白が 1 つも無い（区切りの取り方が変わった可能性）").toBeGreaterThan(0);
    expect(invisible.filter((c) => !committed.has(c))).toEqual([]);
  });
});
