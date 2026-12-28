import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WCAG 2.2 の 2.5.8（Target Size (Minimum)、AA）: 押せる範囲は **24×24 CSS px** 以上。Issue 413
 *
 * 本番（390px 幅）で測ったところ、8箇所が足りていなかった:
 *
 *     フッターのリンク5つ      高さ 12px（font-size 12px、padding 0）
 *     「元職も含める」のラベル  高さ 13px
 *     テーマ切替「昼」「夜」    高さ 20px（padding 4px + font-size 12px）
 *                              ※ 現在は padding 5px。**大きさ 22px のままで、間隔 36px で合格している**
 *
 * 指で押す操作では、小さい対象は隣を誤って押す。フッターは「利用規約」と
 * 「プライバシーポリシー」が縦に並ぶので、押し間違いが起きやすい配置だった。
 *
 * **axe はこれを検出しない**（`target-size` は既定のルールセットに入っていない）。
 * 本番10ページで違反0件のときに、手で測って見つけた。
 *
 * 検査は**ソース（CSS と inline style）に対して**行う。ブラウザでの実測は
 * フォント読み込みのタイミングで値が変わる（実際、途中の値を見て誤報を出しかけた）。
 *
 * ## 読む前に: この達成基準は「大きさ **または** 間隔」である
 *
 * **24×24 未満＝違反ではない。** 2.5.8 には例外があり、小さくても隣のターゲットの中心まで
 * 24px 以上離れていれば **Spacing 例外**で合格する（文の中のリンクは **Inline 例外**）。
 * 判断の記録は `docs/research/target-size-inline.md` と `docs/research/target-size-rows.md`。
 *
 * このファイルの検査は 2 種類あり、**混ぜないこと**:
 *
 *     `sizeOnlyHeight` を使うもの   大きさで合格しているもの（フッター・元職チェック）を、
 *                                  大きさが縮まないように守る
 *     `centerDistance` を使うもの   間隔で合格しているもの（.row / 表 / テーマ切替）を、
 *                                  間隔が詰まらないように守る
 *
 * **`sizeOnlyHeight` が 24 を割ることは、それ自体では違反の証明にならない**（テーマ切替がその例:
 * 大きさ 22px だが間隔 36px で合格）。ヘルパの doc コメントに「見えないもの」を列挙してある。
 */
const app = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(app, p), "utf8");

/**
 * **`app/` 配下の `.css` を全部**（パスと中身）。**手で並べない**——
 * #506「『全部』と言う前に、対象を機械で列挙する」。
 *
 * **手打ちの一覧は denylist で、列挙漏れがそのまま穴になる。** #518 のレビューが実測した:
 * 禁止検査は `pages.css` と `assemblies.css`（`行` 側は `pages.css` と `rollcall.css`）しか
 * 読んでおらず、**`member.css` に `.note a { padding: 4px; }` という本物の 2.5.8 違反を書いても
 * 33 passed（緑）**だった。`.css` は当時 **7 本**あり、**4 本を誰も見ていなかった。**
 */
function allCss(): { path: string; label: string; css: string }[] {
  const out: { path: string; label: string; css: string }[] = [];
  (function walk(dir: string) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (e.name.endsWith(".css")) out.push({ path: join(dir, e.name), label: "", css: "" });
    }
  })(app);
  out.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
  for (const f of out) {
    f.label = `${f.path.slice(app.length + 1)}: `;
    f.css = readFileSync(f.path, "utf8");
  }
  return out;
}

/**
 * **`allCss()` が拾うべき `.css` の一覧を、`readdirSync` とは別の経路（git）から取る。**
 *
 * ## なぜ件数の下限ではだめだったか（#544）
 *
 * ここは以前 `expect(files.length).toBeGreaterThan(5)` だった。
 * **`files.length` を `files` 自身から測っている**ので、
 * **列挙が痩せれば、その痩せた結果を数えるだけ**になる。実測（#544 の報告を再現した）:
 *
 *     `allCss()` の1行を `&& e.name !== "member.css"` に変える            **33 passed（緑）**
 *     上に加えて `member.css` に `.note a { padding: 4px }`（本物の違反）  **33 passed（緑）**
 *
 * **本番に本物の 2.5.8 違反が載ったまま、全部緑だった。**
 * 7 本が 6 本になっても下限 5 を割らないので、何も鳴らない。
 * 作業合意 #499「**期待値を検査対象から生成しない**——自己参照になり、
 * 対象が痩せれば期待値も一緒に痩せる」がそのまま当てはまる形だった。
 *
 * ## 何に変えたか
 *
 * **期待値の源を `readdirSync` の外に出す。** git のインデックス（＋未追跡ファイル）から
 * `.css` の一覧を取り、**件数ではなくパスの集合そのもの**を突き合わせる（#499「個数ではなく中身を固定する」）。
 * 1 本落ちれば集合が食い違うので、**何本目であっても落ちる。**
 *
 * ## なぜ `--others --exclude-standard` を付けるか（偽陽性を出さないため）
 *
 * `git ls-files` だけだと**追跡されているものしか見えない**ので、
 * **新しく `.css` を足した人が `git add` するまで赤くなる**（対象の落ち度ではないのに落ちる＝偽陽性）。
 * `--others --exclude-standard` を足すと未追跡のファイルも見える。実測:
 *
 *     新しい .css を1本置く    `--cached` のみ 7 本 / `--cached --others` 8 本 / readdirSync 8 本
 *
 * `--exclude-standard` があるので `.gitignore` されたものは両側とも入らない。
 *
 * ## ここが git に依存することの限界（**書いておく**——#451 の流儀）
 *
 * **git が無い環境では検査そのものが落ちる**（黙らない）。CI も開発機も git の作業ツリーなので
 * これで困らないが、**「git が使えないときは素通りさせる」ようには書いていない**——
 * それを書くと、その逃げ道が穴になる。
 */
function gitTrackedCss(): string[] {
  const out = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "*.css"],
    { cwd: app, encoding: "utf8" },
  );
  return out.split("\0").filter(Boolean).map((p) => p.split("/").join(sep)).sort();
}

/**
 * **`rules.length > 50` / `all.length > 100` が自己参照だった**（#564、#544/#562 と同じ形）。
 *
 * どちらも「CSSOM（jsdom）で読んだ結果」の件数を、その CSSOM の結果自身の下限で見ていた。
 * `pages.css` を 74 行（51 規則）に切り詰めても、`rules.length` の行は **緑のまま**だった
 * （実測: `前提: 本番の CSS から規則を実際に読めている` を含め 31 passed。落ちたのは無関係な
 * 2 件——フッターの高さ検証——で、`rules.length` 自身の検査は何も気づかなかった）。
 * `member.css` を丸ごと空にしても `all.length`（277 → 約200）は 100 を割らず、**33 passed（緑）**。
 *
 * ## なぜ「正規表現による自前の再実装」だけでは足りないか
 *
 * `allCss()` の下限（#544）は「読む**対象の一覧**」を git という別経路と突き合わせたが、
 * ここで見たいのは「1 ファイルの**中身**をどれだけ読めたか」なので、対象の一覧を
 * 突き合わせる形は使えない（対象は 1 本も減らずに、中の規則だけ削られうる）。
 *
 * 中身の読み取りが壊れていないかは、**CSSOM とは別の実装**（`countRuleBlocksByRegex` /
 * `countSelectorsByRegex`）で数え直し、一致することを見る（#520「fontTools を正解として
 * 突き合わせる」と同じ形）。jsdom の CSSOM パーサーが実装のバグや骨抜きで空振りしても、
 * コメントを除いて `{` を数えるだけの自前パーサーは影響を受けない。
 * 実測: `pages.css` は CSSOM で 64 規則・自前カウントでも 64 個で一致、
 * 本番 CSS 全ファイルのセレクタ数も CSSOM 277・自前カウント 277 で一致した。
 *
 * **ただし、これだけでは「ファイルの中身が本当に削られた」ケースを検出できない**
 * （実測: `pages.css` を 74 行に切り詰めても、両方の実装が同じ 51 を返すので一致し、
 * 依然 **緑のまま**）。**2 つの実装を同じ入力にかけている**以上、入力そのものが
 * 削られれば両方が同じだけ削られる。これは #544 の「両側を同じだけ痩せさせれば、
 * まだ黙る」と同じ限界。
 *
 * ## だから、ファイルサイズの絶対下限をハードコードする（#499）
 *
 * `.css` の**文字数**（`readFileSync(p, "utf8").length`。日本語コメントを含むので
 * バイト数とは一致しない——実測で気づいた: `pages.css` は 8,327 バイトだが 7,230 文字）は、
 * 規則の中身を読まなくても測れる、もっとも単純な指標である。
 * 実測（このコミット時点）: `pages.css` **7,230 文字**、`app/` 配下の `.css` 合計
 * **34,008 文字**。ここから十分な余裕を引いた固定値（`PAGES_CSS_MIN_CHARS` /
 * `ALL_CSS_MIN_CHARS`）を**ハードコード**し、CSSOM の読み取り件数とは独立に見る。
 * `74` 行への切り詰め（5,771 文字）・`member.css` の空文字化（合計 24,383 文字）は、
 * どちらもこの下限を割るので検出できる（後述の実測を見よ）。
 *
 * **この下限は「対象から計算した値」ではない。** 対象が正当な理由で縮む変更（コメントの
 * 整理・重複の削除など）をするときは、**このコミットの担当者が意識してこの定数を書き換える**
 * ——#499 が容認する形（自動追従ではなく、人が更新する）。
 */
const PAGES_CSS_MIN_CHARS = 6000;
const ALL_CSS_MIN_CHARS = 28000;
function countRuleBlocksByRegex(css: string): number {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let count = 0;
  let depth = 0;
  let prelude = "";
  for (const ch of noComments) {
    if (ch === "{") {
      if (depth === 0 && !prelude.trim().startsWith("@")) count++;
      depth++;
      prelude = "";
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) prelude = "";
    } else if (depth === 0) {
      prelude += ch;
    }
  }
  return count;
}

/** `countRuleBlocksByRegex` と同じ走査で、トップレベルの規則ごとにセレクタ（カンマ区切り）を数える。 */
function countSelectorsByRegex(css: string): number {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let count = 0;
  let depth = 0;
  let prelude = "";
  for (const ch of noComments) {
    if (ch === "{") {
      if (depth === 0) {
        const sel = prelude.trim();
        if (sel && !sel.startsWith("@")) count += sel.split(",").length;
      }
      depth++;
      prelude = "";
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) prelude = "";
    } else if (depth === 0) {
      prelude += ch;
    }
  }
  return count;
}

/**
 * `allCss()` が痩せていないこと。**呼ぶ側それぞれで確かめる**（別の `it` に置くと `it` ごと消せる）。
 *
 * **件数ではなく、git から取った一覧そのものと突き合わせる**（#544）。
 * `allCss()` が 1 本でも落とせば、その名前が食い違って落ちる。
 * 逆に git に無いものを拾っても落ちる（`.gitignore` されたビルド生成物を読んでいる等）。
 *
 * ## `filter` で差分を作ってから `toEqual([])` にしない（#500 の Z2 / #507）
 *
 * 最初はこう書いていた:
 *
 *     const missing = expected.filter((p) => !found.includes(p));
 *     expect({ 不足: missing, 余分: extra }).toEqual({ 不足: [], 余分: [] });
 *
 * **これは述語を 1 つ足すだけで黙る。** 自分で測った（#507 の基準そのもの）:
 *
 *     `missing` の filter に `&& !p.endsWith("member.css")` を足す + 列挙から member.css を落とす
 *         → **33 passed（緑）**
 *     `const missing: string[] = []` に潰す + 列挙から member.css を落とす
 *         → **33 passed（緑）**
 *
 * **差分を計算する側に手を入れられると、比べる材料のほうが痩せる。**
 * なので**差分を作らず、2 つの一覧を直接比べる**——
 * 減らせる中間の入れ物が無いので、**判定を狭めるには `expected` か `found` 自体を書き換えるしかない**。
 * `expected` は git から来るので、書き換えれば**目に見える改変**になる（#507「隠れて通れなくする」）。
 *
 * ## 塞ぎ切っていないもの（**測った結果を書く**——#451 の流儀。一般化しない）
 *
 * **両側を同じだけ痩せさせれば、まだ黙る。** 自分で測った:
 *
 *     `gitTrackedCss()` の結果に `.filter((p) => !p.endsWith("member.css"))` を足す
 *       + 列挙からも member.css を落とす                        → **33 passed（緑）**
 *     `expect(found).toEqual(expected)` を `toEqual(found)` に書き換える
 *       + 列挙から member.css を落とす                          → **33 passed（緑）**
 *
 * **これは「1 か所を痩せさせる」では済まない**——**独立経路の側と列挙の側の 2 か所**に、
 * **同じファイル名を名指しして**手を入れる必要がある。
 * 直す前は**列挙の 1 行だけ**で黙ったので、そこは変わっている。
 * ただし**「2 か所要る」は「不可能」ではない。**
 * ここを本当に閉じるには git 以外にもう 1 本経路が要るが、
 * **経路を増やすほど「全部を同じだけ痩せさせる」以外の道が無くなるだけ**で、原理的な底は同じである。
 *
 * **`expected.length` の下限は、独立経路が丸ごと空振りした場合には鳴る**（実測:
 * `gitTrackedCss()` を `[]` にする／git の `*.css` を `*.nomatch` にする、どちらも **3 failed**）。
 */
function expectAllCssFound(files: { path: string }[]): void {
  const found = files.map((f) => relative(app, f.path)).sort();
  const expected = gitTrackedCss();
  // 前提: 独立経路そのものが空振りしていないこと（git が 0 件を返したら、集合の一致は無意味になる）
  expect(expected.length, "git が app/ 配下の .css を 1 本も返していない（独立経路が空振り）").toBeGreaterThan(5);
  // 差分を作らず、一覧そのものを比べる（中間の入れ物を痩せさせる道を作らないため）
  expect(found, "allCss() が拾った .css が、git の一覧と食い違う（列挙器が痩せていませんか）").toEqual(expected);
}

/**
 * **入口を固定しても、出口は痩せる**（#544 のレビューが実測）。
 * `expectAllCssFound(files)` は `allCss()` の**戻り値**を固定するだけで、
 * **その次の行が全部を使ったかは誰も見ていなかった**:
 *
 *     const offenders = files.filter((f) => !f.path.includes("member")).flatMap(...)   // 1 行
 *       → 本番に `.note a { padding: 4px }` を載せたまま **33 passed（緑）**
 *
 * #500 の Z2（対象を数えたの保証は入口までしか届かない）そのもの。
 * **読みながら記録し、同じ `it` の中で突き合わせる**——記録を消すことが検出を消すことになる形にする。
 */
function readingAll<T>(files: { path: string; css: string; label: string }[],
                       fn: (f: { path: string; css: string; label: string }) => T[]): T[] {
  const seen: string[] = [];
  const out = files.flatMap((f) => {
    seen.push(relative(app, f.path));
    return fn(f);
  });
  expect(seen.sort(), "検査が読んだ .css が、git の一覧と食い違う（消費側で絞っていませんか）").toEqual(
    gitTrackedCss(),
  );
  return out;
}

/**
 * そのセレクタに当たる宣言を集める。**自前で CSS を解析しない**——
 * まとめ書き（`.a, .b { … }`）や後勝ちの打ち消しを正しく扱うのは難しく、
 * 実際に正規表現を2回書き直して2回とも取りこぼした。
 * ブラウザと同じ実装（jsdom の CSSOM）に解析させる。
 */
function declarationsFor(css: string, selector: string): string {
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
  const sheet = style.sheet!;
  const out: string[] = [];
  for (const r of [...sheet.cssRules]) {
    if (!(r instanceof CSSStyleRule)) continue;
    // 入れ子の中の宣言はここでは拾えない。黙って読み飛ばさない（jsdom 27 は入れ子を解析する）
    if (r.cssRules.length > 0) throw new Error(`CSS の入れ子は読めない: ${r.selectorText}`);
    // `.a, .b` の形も、その中に目的のセレクタがあれば拾う
    if (r.selectorText.split(",").map((t) => t.trim()).includes(selector)) out.push(r.style.cssText);
  }
  style.remove();
  // **`cssText` は末尾に `;` を含む**（jsdom 26 で確認: `"color: red;"`）。そのまま `";"` で
  // 繋ぐと `"color: red;;font-weight: 700;"` と**空の宣言**ができ、**CSSOM に食わせ直したとき
  // それ以降が丸ごと捨てられる**（実測で `font-weight` が `""` になる）。#456 では実際に
  // これで変異 M3・M4 が生き残った。**空白で繋ぐ**——`;` は各 `cssText` が既に持っている。
  return out.map((t) => t.trim()).filter(Boolean).join(" ");
}

/**
 * **このサイトのフォントでの `line-height: normal`。実測 1.0。**
 *
 * `--font-body` は自サイト配信の `BIZ UDPGothic`（`public/fonts/`, #168）で、CSS に
 * `line-height: 1` の指定は無い。にもかかわらず行の箱は**文字の大きさそのまま**になる。
 * Chromium で実測した値（`font-size` 11/12/13/14/15/16/17/18px、weight 400/700 の全てで比 1.0。
 * 14.5px だけ 15px に丸められる）:
 *
 *     font-family                                  13px での箱
 *     BIZ UDPGothic（実際に使われる）                    13px  ← 比 1.0
 *     フォント未読み込み時のフォールバック                  18px  ← 比 1.385
 *
 * 以前ここは 1.2 と見積もっていた。**実物を 20% 過大に見る**ので、足りていない箱を
 * 「足りている」と通してしまう（#431）。**小さく見積もるほうへ倒す**——見積もりが実物より
 * 甘くならないほうが安全なため。
 *
 * **フォントを変えるときは、この値を測り直すこと。** 大きくなるぶんには安全側だが、
 * フォールバックのほうが箱が大きいので「フォントが落ちると通る」向きの誤差は残る。
 */
const LINE_HEIGHT_NORMAL = 1;

/**
 * ## 実物を測るときの落とし穴（#431 で 2 つとも踏んだ。測る前に読むこと）
 *
 * `docs/research/target-size-inline.md` は「`document.fonts.ready` を待つ」までしか
 * 書いていない。**それだけでは足りない。**
 *
 * 1. **ページごとに新しいタブを開く。**
 *    1 つのタブで SPA 遷移しながら測ると、**フォント適用途中の値が混ざる**
 *    （テーマ切替で 22px と 27px が混在した）。新しいタブなら 8/8 で 22px に揃う。
 *    `document.fonts.ready` は**遷移後の再適用までは待ってくれない**。
 *
 * 2. **本番と同じフォントを全部読み込ませる。**
 *    再現用の小さな HTML に woff2 を数枚だけ読ませて測ると、
 *    **`unicode-range` に無い文字がフォールバックに落ちて別の数字が出る。**
 *    実際に「昼」「夜」（U+663C / U+591C）を含むスライスを読み忘れ、
 *    フォールバック（比 1.385）の 27px を「実測」と誤って報告した。
 *    **必ず `CSS.getPlatformFontsForNode` で「実際に描画に使われた face」を確認する。**
 *    face が `BIZ UDPGothic` 単独でなければ、その数字は本番の値ではない。
 */

/** `12px` のような長さを読む。px 以外の単位（rem/em/%）は**読めないものとして扱う**（0 とみなさない） */
function px(value: string): number | undefined {
  const m = /^(-?[\d.]+)px$/.exec(value.trim());
  if (m) return Number(m[1]);
  return /^0$/.test(value.trim()) ? 0 : undefined;
}

/**
 * 宣言列から、最後に効く宣言の値を取る（**後勝ち**。CSS の上書きと同じ）。
 * `padding: 8px 0; padding-bottom: 0` のような打ち消しを取りこぼさないため。
 */
function lastValue(decls: string, prop: string): string | undefined {
  let found: string | undefined;
  for (const d of decls.split(";")) {
    const m = new RegExp(`^\\s*${prop}\\s*:\\s*(.+)$`).exec(d);
    if (m) found = m[1].trim();
  }
  return found;
}

/**
 * **`line-height` は継承する。** だから「その要素に書いてあるか」だけを見てはいけない。
 *
 * ここが #470 の穴だった。`.row` の行の高さは `.row` と `.row a` からしか `line-height` を
 * 読んでおらず、しかも **`.row a` という規則は `pages.css` に 1 つも無い**。よって
 * `.rows { line-height: 0.5 }` を足して**実物の行が半分に潰れても、検査は緑のまま**だった。
 *
 * `.assembly-sessions td` 側が `line-height: 0.1` を捕まえていたのは継承を解いていたからではなく、
 * **たまたま変異を td 自身（= 読んでいる規則）に入れたから**である。親の
 * `.assembly-sessions { line-height: 0.1 }` は**そちらも同じく素通りしていた**（実際に確認した）。
 * つまり「`.row` だけの非対称」ではなく、**全ての呼び出しに共通の穴**だった。
 *
 * 引数は**内側から外側の順**にセレクタを並べたもの（`[".row a", ".row", ".rows"]`）。
 * CSS の継承と同じく、**最も内側で宣言されているものが勝つ**。どこにも無ければ `undefined` を
 * 返し、呼び出し側が `LINE_HEIGHT_NORMAL` に倒す。
 *
 * **セレクタが 1 つも当たらない場合も `undefined`** になる。存在しないセレクタ（`.row a`）を
 * 鎖に混ぜても壊れないが、**それに気づけないのが元の穴**なので、鎖には必ず
 * 「実際に font-size を継承している親」を含めること。
 *
 * 見えないままなのは**メディアクエリの中の上書き**（`declarationsFor` が `CSSStyleRule` しか
 * 見ないため）と、`line-height: inherit` のような明示的な継承値。
 *
 * ## **鎖の外は、ここでは見えない**（#481。番人は `target-size.browser.test.tsx`）
 *
 * **鎖は手で書いた範囲までしか遡らない。** 次の 4 つは**ここでは素通りする**（#481 で実測）:
 *
 *     .section { line-height: 0.1 }             ← `.rows` の**実際の DOM 上の親**（home.tsx:132）
 *     body { line-height: 0.1 }
 *     :root { line-height: 0.1 }
 *     @media (…) { .rows { line-height: 0.1 } }
 *
 * **鎖を手で伸ばしても `.section` は拾えない**——「どのクラスが DOM 上の親か」は
 * **CSS ファイルからは分からない**（`home.tsx` にしか書いていない）からである。
 * よって #481 は **`target-size.browser.test.tsx`（実 DOM ＋ 実ブラウザの computed style）**を
 * 別に足した。**上の 4 つはあちらで落ちる。**
 *
 * **このファイルは残してある**: 軽く（24 件・1 秒未満）、`sizeOnlyHeight` を使う「大きさ」の検査
 * （フッター・元職・`.links a`・テーマ切替）は**あちらが見ていない**。
 */
function inheritedLineHeight(css: string, chain: readonly string[]): string | undefined {
  for (const selector of chain) {
    const lh = lastValue(declarationsFor(css, selector), "line-height");
    if (lh !== undefined) return lh;
  }
  return undefined;
}

/**
 * 宣言列のうしろに 1 つ宣言を足す（**後勝ちさせる**ため）。
 *
 * **`;` で素朴に繋がない**——#465（PR #467）と**同じ穴**を自分で作ることになる。
 * `declarationsFor` が返す文字列は `cssText` 由来で**末尾に `;` が付いている**ので、
 * `decls + ";line-height: 0.5"` は `…tabular-nums;;line-height: 0.5` と**空の宣言**を挟む。
 * これを CSSOM に食わせ直すと**それ以降が丸ごと捨てられる**（実測: 再パースすると
 * `line-height` が `""` になり、足したはずの値が消える）。
 *
 * いまの `sizeOnlyHeight` は正規表現の `lastValue` で読むので**たまたま**動くが、
 * **読み手が CSSOM に替わった瞬間に静かに壊れる**類の書き方なので、ここで直しておく。
 */
function withDeclaration(decls: string, prop: string, value: string | undefined): string {
  if (value === undefined) return decls;
  const head = decls.trim().replace(/;$/, "");
  return head === "" ? `${prop}: ${value}` : `${head}; ${prop}: ${value}`;
}

/**
 * **上下の padding を両方**返す。jsdom の CSSOM はまとめ書きを**展開しない**
 * （`padding: 8px 8px 0 8px` はそのまま `padding: 8px 8px 0 8px` で入っている）ので、
 * ここで自分で解く。2値・4値記法で**片方だけ読んで倍にする**のが #431 の穴だった:
 *
 *     padding-block: 6px 0      上 6 下 0 → 6px。片方だけ見て 12px と誤る
 *     padding: 8px 8px 0 8px    上 8 下 0 → 8px。同上
 *
 * 読めない単位（`rem` など）が混じったら `undefined` を返す——**0 とみなして
 * 「足りている」側に倒すことをしない**。
 *
 * **宣言は出現順にたどる**（= カスケードの後勝ち）。プロパティ種別ごとの固定順で解決すると、
 * `.install-link__button` のように `padding-block: 6px` … `padding: 0` … `padding-block: 6px`
 * と 3 つのルールに分かれている場合に**後勝ちを取り違える**（最後の行を消しても緑のままだった。
 * 実測では 29px → 17px に落ちる）。
 */
function paddingBlockPair(decls: string): { top: number; bottom: number } | undefined {
  let top = 0;
  let bottom = 0;
  let unreadable = false;

  /** まとめ書きから上下を取る。padding: 上 右 下 左 / 上 左右 下 / 上下 左右 / 全部 */
  const topBottom = (parts: string[]): [string, string] =>
    parts.length === 1 ? [parts[0], parts[0]]
      : parts.length === 2 ? [parts[0], parts[0]]
      : [parts[0], parts[2]];

  // **宣言の出現順にたどる**（= カスケードの後勝ち）。プロパティ種別ごとの固定順で
  // 解決すると、`padding-block: 6px` … `padding: 0` … の並びで後ろの `padding: 0` を
  // 先に潰してしまい、**後勝ちを取り違える**（#431 のレビューで発覚）。
  for (const d of decls.split(";")) {
    const m = /^\s*(padding(?:-block(?:-start|-end)?|-top|-bottom)?)\s*:\s*(.+)$/.exec(d);
    if (m === null) continue;
    const [prop, value] = [m[1], m[2].trim()];
    // `var(...)` / `calc(...)` は解けない
    if (/[(),]/.test(value)) { unreadable = true; continue; }
    const parts = value.split(/\s+/).filter(Boolean);
    if (parts.length < 1 || parts.length > 4) { unreadable = true; continue; }

    if (prop === "padding" || prop === "padding-block") {
      const [t, b] = prop === "padding"
        ? topBottom(parts)
        : (parts.length === 1 ? [parts[0], parts[0]] : [parts[0], parts[1]]);
      const [pt, pb] = [px(t), px(b)];
      if (pt === undefined || pb === undefined) { unreadable = true; continue; }
      top = pt; bottom = pb;
    } else {
      const n = px(parts[0]);
      if (n === undefined || parts.length !== 1) { unreadable = true; continue; }
      if (prop === "padding-top" || prop === "padding-block-start") top = n;
      else bottom = n;
    }
  }

  return unreadable ? undefined : { top, bottom };
}

/**
 * 押せる範囲の**高さ**（px）。名前のとおり **「大きさ」しか見ない。**
 *
 * ## この検査で見えないもの（過信しないこと・#431）
 *
 * 1. **間隔を見ていない。** WCAG 2.5.8 は「大きさ **または** 間隔」で、
 *    小さくても隣のターゲットの中心まで 24px 以上あれば **Spacing 例外で合格**する。
 *    **ここが 24 を割ること＝違反、ではない。** 実際、テーマ切替のラベルは
 *    **大きさ 22px（足りない）・間隔 36px（合格）** で、間隔のほうで合格している。
 *    「大きさが足りない」と出たら、`docs/research/target-size-inline.md` の判断基準に沿って
 *    間隔を測ること。間隔まで自動で見たいなら (C) の実測しかない（下記）。
 * 2. **ソースの CSS を読んでいるだけで、描画された箱ではない。** よって:
 *    - **親の flex / grid による引き伸ばし**が見えない（`align-items: stretch` なら
 *      兄弟の高さに揃う）。**このサイトで現に起きてはいない**——テーマ切替の `fieldset` に
 *      `align-items` の指定は無く、computed も `normal`。見積もり 22px と実測 22px は一致する。
 *    - **継承が自動では解けない。** `font-size` は呼ぶ側が「どの親から継承するか」を選んで
 *      CSS から読んで渡している（数値の決め打ちはしない。#431）。継承元を取り違えても気づけない。
 *    - **折り返し**が見えない。2行になれば箱は倍近くなる（安全側なので許容している）。
 *    - **フォントが替われば比も替わる**のが見えない。`LINE_HEIGHT_NORMAL` は
 *      BIZ UDPGothic の 1.0 なので、配信スライスに無い文字でフォールバックが混ざると
 *      行の箱は**これより大きく**なる（比 1.385）。**安全側にずれる**ので通す側には倒れない。
 *      なお `OS に合わせる` の和欧混在は実際には face が替わらない（latin スライスも配信している）。
 *    - `border` / `box-sizing` / メディアクエリの中の上書きが見えない。
 * 3. **ここに書いたセレクタしか見ていない。** 新しく押せるものが増えても自動では気づかない。
 *
 * ## なぜソース検査のままにしたか（#431 の選択肢 A/B/C）
 *
 * - **(B) jsdom に計算させる**: jsdom はフォントを持たないので `line-height: normal` を
 *   1.0 で再現できず（そもそもレイアウトをしない）、**この検査の肝がまさに再現できない**。
 * - **(C) Playwright で実測**: 最も確実で、間隔も測れる。ただしフォント読み込み待ちが
 *   不安定（#400 で flaky に苦しみ、`docs/research/target-size-inline.md` でも
 *   「待たずに測ると 7 箇所を違反と誤って数えた」と記録がある）。
 * - **(A) ソースを正しく読む**（採用）: 安いが、上の「見えないもの」が残る。
 *   **残る穴を書いておくほうが、守れているつもりで漏らすより安全**という判断。
 */
function sizeOnlyHeight(decls: string, fontSize: number): number {
  const min = px(lastValue(decls, "min-height") ?? "") ?? 0;
  const pad = paddingBlockPair(decls);
  if (pad === undefined) return Number.NaN; // 読めない値は「通す」のではなく落とす
  // line-height: 数値なら font-size 倍、px ならそのまま、無指定なら normal（このフォントで 1.0）
  const lh = lastValue(decls, "line-height");
  let lineBox: number;
  if (lh === undefined || lh === "normal") lineBox = fontSize * LINE_HEIGHT_NORMAL;
  else if (px(lh) !== undefined) lineBox = px(lh)!;
  else if (/^[\d.]+$/.test(lh)) lineBox = fontSize * Number(lh);
  else return Number.NaN; // rem / % / calc は読めない
  return Math.max(min, pad.top + pad.bottom + lineBox);
}

const MINIMUM = 24;

/**
 * **「例外に当たるものを直そうとしていないか」の判定**（#424 / #425）。
 *
 * WCAG 2.5.8 の Spacing / Inline 例外に当たるリンクは、**大きさを 24px にしてはいけない**
 * （`docs/research/target-size-rows.md` / `target-size-inline.md` で「やらない」と決めた。
 * padding を足すと行が間延びし、負の margin で押し戻すと当たり判定が隣の行にかぶって
 * **今より押し間違えやすくなる**）。ここはその「直してしまった跡」を探す。
 *
 * ## なぜ関数に切り出したか（#506）
 *
 * 元は 2 つの `it` の中に、for ループ + インラインの正規表現として書かれていた。
 * **現に違反が 0 件なので、判定を殺しても全部緑になった**——実測:
 *
 *     `if (/padding|min-height|…/.test(...))` を `if (false)` に  → **24/24 全部緑**
 *     セレクタの絞り込み（`if (!/^\.(row|…)/.test(sel)) continue`）を `continue;` に → **24/24 全部緑**
 *
 * 「違反を書けば落ちる」は、**検査が生きている証明にならない**（#484）。
 * 関数にして、下の `describe` で**判定そのものに yes / no の見本を当てる**（#500 の `isTildeAlias` と同じ）。
 *
 * ## 判定は 2 つある。どちらも殺せた
 *
 *     どの規則を見るか   `selector` + `selectorLink` … 「行の中のリンク」「散文の中のリンク」を狙った規則か
 *     何を違反とするか   `declaration` … padding / min-height / 負の margin / inline-block
 *
 * **`selector` 側の除外は意図的**である。`.links a`（#423）と `.row`（行そのもの。#424）は
 * **padding を足すのが正しい**担当なので、ここで拾ってはいけない。
 * だから「セレクタを広げれば安全」ではなく、**広げると誤検出になる**。下の見本で両方向を固定する。
 */
const TARGET_LINK_RULES = {
  /** 一覧の行の中のリンク（#424）。`.row a` / `.rollcalls-item a` / `.list__item a` */
  行: {
    /** **先頭一致**にしてある。`.links a` を `.list__item a` と読み違えないため */
    selector: /^\.(row|rollcalls-item|list__item)\s+a\b/,
    /** 行側は `selector` 1 本でリンクまで見ている（`\s+a\b` を含む）ので、こちらは常に真 */
    selectorLink: /(?:)/,
    /** 負の `margin-block` だけを見る（正の margin は当たり判定を広げないので無害） */
    declaration: /padding|min-height|margin-block:\s*-/,
    reason: "行の中のリンクは WCAG 2.5.8 の Spacing 例外に当たる。docs/research/target-size-rows.md を読むこと",
  },
  /** 散文の中のリンク（#425）。`.note a` / `.card__body a` / `.body a` */
  散文: {
    /**
     * **2 本に分けたまま `&&` で見る。1 本の先読みにまとめてはいけない。**
     *
     * 一度 `/^(?=.*\.(note|…)\b)(?=.*(?:\ba\b|a$)).*$/` にまとめたが、**振る舞いが変わった**（#506 のレビュー）。
     * **`.` は `\n` にマッチせず、`.*` は改行をまたげない**のに、
     * **jsdom は `selectorText` の改行を保持する**（実測: `".note\n  a"`）。本番 CSS への実測:
     *
     *     `.note a { padding-block: 6px; }`（1 行）    → どちらも落ちる
     *     `.note\n  a { padding-block: 6px; }`（2 行）  → 2 本なら落ちる／まとめると **31/31 緑で見逃す**
     *
     * `pages.css` には**現に複数行セレクタが在る**（`.site-footer__links a,` の折り返し）ので、
     * **「まだ起きていない」だけ**で、いつ書かれてもおかしくない。
     *
     * **見本 20 通り・本番 CSS のセレクタで「差分 0 件」を確認したが、それは等価性の証明ではなかった**——
     * 見本に改行を含むセレクタが 1 つも無かったからである。
     * **「まだ誰もそう書いていない」の確認を、等価性の証明と取り違えない。**
     */
    selector: /\.(note|card__body|body)\b/,
    /**
     * **ブロッククラスの位置を先頭に固定しない**（先頭一致にすると入れ子の前置きが外れる）。
     * `.card .note a` / `main .note a` / `article .card__body a` は**どれも散文の中のリンク**である。
     * 実測: `selector` を `/^\.(note|…)\b.*(?:\ba\b|a$)/` に変えると **31/31 緑**で素通りした。
     * （この式は**当時の `selectorLink`** を写したもの。`a$` の枝は #518 で落とした。下を読むこと）
     */
    /**
     * **`a$` の枝は落とした**（#518）。`\ba\b` の 1 本だけで見る。
     *
     * ## 見つかった経緯
     *
     * `/\ba\b|a$/` から `a$` を落としても **32/32 緑**、逆に `\ba\b` を落とすと **1 件落ちる**。
     * **2 本のうち 1 本だけが死んでいた。** 起票（#518）は「**その枝だけが効く見本を足せ**」
     * （#506 の教訓）だったが、**足そうとして足せないことが分かった。**
     *
     * ## `a$` だけが効く形は、どれも「a 要素ではない」
     *
     * **`a` 要素を指す型セレクタは、必ず非単語文字の直後に来る**——
     * 先頭か、結合子（空白・`>`・`+`・`~`）か、`,`・`)`・`|` のいずれか。
     * だから **`\ba\b` の直前の `\b` は必ず成立する**。末尾なら後ろの `\b` も成立する。
     * → **`a$` が当たって `\ba\b` が当たらない「本物の `a` 要素」は存在しない**（12 通りで確認）。
     *
     * 逆に `a$` だけが当たるのは、**末尾が `a` の識別子**（`.note xa` / `.note .member-kana` /
     * `.card__body .furigana`）だけで、**これらは `a` 要素ではないので違反ではない**。
     * つまり `a$` は**真陽性を 1 つも増やさず、偽陽性だけを増やす枝**だった。
     *
     * ## 実害はあった（「まだ起きていない」だけ）
     *
     * 2026-09-06 の実測。**数え方**: `apps/web/app` 配下の `.css` を再帰的に集め、
     * **jsdom に食わせて `cssRules` の `selectorText` を `,` で割って trim** した
     * （＝この検査と同じ経路。**7 ファイル / 277 件**）:
     *
     *     ファイルごと  member 73 / pages 65 / assemblies 35 / rollcall 35 / members 33 / compare 31 / tokens 5
     *
     *     `\ba\b` だけが当たる   3 件   `.rollcalls-item a:hover` `.rollcall-vote a:hover`
     *                                  `.compare-table thead th a:hover`。**全部 `a` 要素**
     *     `a$` だけが当たる       8 件   `.members-item__kana` `.list__meta` `.member-kana`
     *                                  `.member-row-meta` `.rollcalls-meta` `.assembly-member__kana`
     *                                  `.assembly-member__meta` `.members-item__meta`。**`a` 要素は 0 件**
     *
     * **いまはどれも `.note` の中に無い**ので偽陽性は出ていないが、
     * そのどれかが `.note` の中に書かれた日に、**WCAG を満たしている実装を違反と呼ぶ**。
     * #413 で「110 箇所が違反」と誤って起票したのと同じ誤り方になる。
     *
     * **最初ここに 284 件と書いていた**（`/([^{}]+)\{/g` という**素朴な正規表現**で数えた値。
     * `@media` の `{` などを規則と数えてしまう）。**レビューが同じ方法で数え直して 277 だった。**
     * **数え方を書かずに数字を出したのが誤り**で、書いていれば食い違いはその場で解けた
     * （#506 で「277 / 104」の食い違いが解けなくなったのと同じ形を、**同じファイルで繰り返した**）。
     *
     * **この 277 / 3 / 8 は測った時点の値で、CSS が変われば動く。**
     * 動いても検査が効き続けることは、下の `it` が**毎回数え直して**担保する。
     *
     * ## だから「見本を足す」ではなく「枝を落とす」
     *
     * **落ちない枝は、まず見本を疑う**（#506）。**疑った結果、見本ではなく枝が誤りだった。**
     * 見本を足して `a$` を生かすと、**偽陽性を仕様として固定してしまう。**
     * 代わりに `散文の非違反` に**末尾が `a` のクラス名を 3 通り**置いて、
     * **`a$` を戻すと落ちる**ようにした（KILL A'・#498）。
     *
     * `行` 側が `\s+a\b` の 1 本だけで足りているのと同じ形になった。
     */
    selectorLink: /\ba\b/,
    /** `display: inline-block` も見る——inline の箱を block にすると padding が効いて行間が崩れる */
    declaration: /padding|min-height|display:\s*inline-block/,
    reason: "散文の中のリンクは WCAG 2.5.8 の Inline 例外に当たる。docs/research/target-size-inline.md を読むこと",
  },
} as const;

/**
 * `css` の中から、その種類の「例外に当たるリンクを直してしまった規則」を挙げる。
 * 返すのは `セレクタ { 宣言 }` の文字列——**何件かではなく、どれか**を言えるようにする（#485）。
 */
function forbiddenTargetFixes(css: string, kind: keyof typeof TARGET_LINK_RULES, label = ""): string[] {
  const { selector, selectorLink, declaration } = TARGET_LINK_RULES[kind];
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);
  const offenders: string[] = [];
  for (const r of [...style.sheet!.cssRules]) {
    if (!(r instanceof CSSStyleRule)) continue;
    for (const sel of r.selectorText.split(",").map((t) => t.trim())) {
      // **2 本を `&&` で見る。`.*` でまとめない**——改行を含むセレクタで振る舞いが変わる（上の docblock）
      if (!selector.test(sel) || !selectorLink.test(sel)) continue;
      if (declaration.test(r.style.cssText)) offenders.push(`${label}${sel} { ${r.style.cssText} }`);
    }
  }
  style.remove();
  return offenders;
}


describe("押せる範囲の**大きさ**が 24px 以上（WCAG 2.5.8・Issue 413）", () => {
  const pages = read("styles/pages.css");

  /**
   * 継承元の `font-size` を CSS から読む。**数値を直接書かない**——
   * かつて `12` `13` と決め打ちしていたので、CSS 側で `font-size` を小さくされても
   * テストの計算は元の値のままで、**実物が 24px を割っても気づかなかった**（#431。
   * 例: `.members-check` を 13px → 11px にすると実物 23px だがテストは緑）。
   */
  const fontSizeOf = (css: string, selector: string): number => {
    const decls = declarationsFor(css, selector);
    const value = lastValue(decls, "font-size");
    expect(value, `${selector} の font-size が読めない`).toBeTruthy();
    const n = px(value!);
    expect(n, `${selector} の font-size（${value}）が px で読めない`).not.toBeUndefined();
    return n!;
  };

  /**
   * **`fontSizeOf` が最初の一致で読んでいた**（Issue 515）。
   *
   * `declarationsFor` は同じセレクタに当たる規則を**出現順**（＝カスケードの後勝ちの順）で
   * 連結して返す（doc コメントを参照）。にもかかわらず、かつての `fontSizeOf` は
   * `.match()` で**最初に出てきた `font-size` を採用しており、後から書かれた上書きを無視していた**。
   *
   * 実測（このテストを書く前に確認した。#515 の受け入れ条件どおり）:
   *
   *     `.members-check { font-size: 9px }` をファイル末尾に追記   → 直す前は 33/33 緑のまま
   *     （実 UI では後勝ちで 9px になるのに、旧 `fontSizeOf` は 13px を読んでいた）
   *
   * ここでは本番 CSS を汚さず、**同じ形の後勝ち上書きを文字列として組み立てて**確かめる。
   * `lastValue`（`target-size.test.ts` に既にある、`declarationsFor` と組で使うヘルパー）と
   * 同じ流儀に揃える。
   *
   * ## ここで見ている範囲（**同一セレクタの複数規則、出現順**）
   *
   * `declarationsFor` は「そのセレクタ**そのもの**に当たる規則」だけを、CSS の中の**出現順**で
   * 拾う。これは `sizeOnlyHeight` / `paddingBlockPair` と同じ前提で、詳細度の異なるセレクタ
   * （子孫セレクタや `!important`）や、メディアクエリの中の上書きは見ない
   * （`declarationsFor` の doc コメント、`inheritedLineHeight` の doc コメントに既出）。
   * ここまでを解くと CSS カスケードの再実装になるため、**同一セレクタ・同一詳細度・
   * トップレベルの規則が複数回書かれた場合の後勝ちだけ**を対象にする。
   */
  it("fontSizeOf は同じセレクタへの後勝ちの font-size 上書きを読む（Issue 515）", () => {
    const css = ".members-check { font-size: 13px; } .members-check { font-size: 9px; }";
    expect(fontSizeOf(css, ".members-check")).toBe(9);
  });

  it("フッターのリンクが 24px を満たす", () => {
    // 文字の大きさは `.site-footer` から継承する
    const fontSize = fontSizeOf(pages, ".site-footer");
    expect(sizeOnlyHeight(declarationsFor(pages, ".site-footer__links a"), fontSize)).toBeGreaterThanOrEqual(MINIMUM);
  });

  it("「ホーム画面に追加」のボタンも満たす（リンクと同じ見た目だが button）", () => {
    // `font: inherit` なので同じくフッターの文字の大きさ
    const fontSize = fontSizeOf(pages, ".site-footer");
    expect(sizeOnlyHeight(declarationsFor(pages, ".install-link__button"), fontSize)).toBeGreaterThanOrEqual(MINIMUM);
  });

  it("議員一覧の「元職も含める」が満たす", () => {
    const members = read("routes/members.css");
    expect(sizeOnlyHeight(declarationsFor(members, ".members-check"), fontSizeOf(members, ".members-check")))
      .toBeGreaterThanOrEqual(MINIMUM);
  });

  /**
   * **テーマ切替は「大きさ」では通らない。「間隔」で通っている。**
   *
   * ここが 2.5.8 の「大きさ **または** 間隔」を一番はっきり示す例なので、判断ごと残す。
   * `ThemeToggle.tsx` は CSS ファイルを持たず inline style で書かれている。
   *
   *     大きさ（このソースから見積もれる値）  5px × 2 + 12px = 22px  ← 24 に**足りない**
   *     大きさ（本番・390px で実測）          32 × 22px            ← 見積もりと一致
   *     隣のラベルの中心までの距離（実測）      36px                 ← Spacing 例外に**合格**
   *
   * かつてここは `padding × 2 + fontSize × 1.2` = 24.4 で「24 を満たす」と通していた。
   * **1.2 が実物より 20% 大きいだけで、満たしているように見えていた**（#431）。
   * 実測 1.0 に直すと 22px になる。**だからといって違反ではない**——間隔 36px で合格する。
   *
   * よってここで守るのは「22px を 24px にすること」ではなく、
   * **合格の根拠である間隔（横に並ぶラベルの中心間 24px 以上）を壊さないこと**。
   * 間隔は「ラベルの幅 + `gap`」で決まるので、幅を痩せさせる padding と gap を見る。
   */
  it("テーマ切替は大きさでは 24px に足りないが、間隔で Spacing 例外に当たる", () => {
    const src = read("components/ThemeToggle.tsx");
    const padding = src.match(/padding:\s*"(\d+)px (\d+)px"/);
    expect(padding, "label の padding が読めない").toBeTruthy();
    const [vertical, horizontal] = [Number(padding![1]), Number(padding![2])];
    const fontSize = Number(src.match(/fontSize:\s*(\d+)/)?.[1] ?? 12);

    // 1. 大きさは足りていない。**この事実をそのまま書いておく**（「満たす」と偽らない）
    expect(vertical * 2 + fontSize * LINE_HEIGHT_NORMAL).toBeLessThan(MINIMUM);

    // 2. 合格の根拠は間隔。最も詰まっているのは「昼」「夜」（1文字 = fontSize 幅）が隣り合うところ。
    //    中心間 = ラベルの幅（左右 padding + 文字1つ）+ fieldset の gap。実測 36px と一致する。
    const gap = Number(src.match(/gap:\s*(\d+)/)?.[1] ?? 0);
    const centerDistance = horizontal * 2 + fontSize + gap;
    expect(centerDistance, "隣のラベルとの中心間が 24px を割ると Spacing 例外を外れて本当の違反になる")
      .toBeGreaterThanOrEqual(MINIMUM);
  });
});

/**
 * 会派名が長い議員だと、`.members-item__meta` が 328px になり、
 * 350px の行の中で**名前のリンクが 17px まで潰れて縦一列**になっていた（229名中2名で実測）。
 *
 * 原因は `.members-item__meta` の `flex-shrink: 0`——「絶対に縮まない」ので、
 * 隣のリンクが全部の圧縮を引き受けていた。**折り返しを許す**ことで、情報を削らずに直る。
 *
 * これは #412（320px で横スクロール）と**同じ原因**で、`/members` の 377px はみ出しも消えた。
 */
describe("議員一覧の行は、会派名が長くても名前のリンクを潰さない（Issue 413 / 412）", () => {
  const members = read("routes/members.css");

  it("行は折り返す（潰さずに次の行へ回す）", () => {
    expect(declarationsFor(members, ".members-item")).toMatch(/flex-wrap:\s*wrap/);
  });

  it("meta に flex-shrink: 0 を付けない（隣を潰す原因だった）", () => {
    expect(declarationsFor(members, ".members-item__meta")).not.toMatch(/flex-shrink:\s*0/);
  });

  it("名前のリンクは縮んでよいが、潰れない（min-width: 0 と flex 指定）", () => {
    const d = declarationsFor(members, ".members-item__link");
    expect(d).toMatch(/min-width:\s*0/);
    expect(d).toMatch(/flex:/);
  });
});

/**
 * WCAG 1.4.10（Reflow、AA）: 320px 相当の幅で**2方向のスクロールを要求しない**。Issue 412
 *
 * 320px は実機幅であると同時に、**400% 拡大時の 1280px と等価**（弱視の利用者の設定）。
 * 横スクロールが要ると、1行読むたびに左右に振らされる。
 *
 * `/coverage` は 8px はみ出していた。原因は `.figures` の `repeat(3, 1fr)` で、
 * **`1fr` は min-content を下限に持つ**ため、数字が長い（1,469 など）と
 * 3列の合計が親を超える。`minmax(0, 1fr)` で下限を外す。
 *
 * `.assemblies-table` は `overflow-x: auto` の箱に入っているので**対象外**
 * （ページ全体が横に動くのが問題で、表の中だけが動くのは許容される）。
 */
describe("320px 幅で横スクロールしない（WCAG 1.4.10・Issue 412）", () => {
  const pages = read("styles/pages.css");

  it(".figures の列は min-content を下限に持たない", () => {
    const d = declarationsFor(pages, ".figures");
    expect(d).toMatch(/grid-template-columns:[^;]*minmax\(/);
    // `repeat(3, 1fr)` のように下限が min-content のままだと、長い数字で溢れる
    expect(d).not.toMatch(/grid-template-columns:\s*repeat\(\s*\d+\s*,\s*1fr\s*\)/);
  });

  it("表は横スクロールできる箱に入っている（表の中だけが動くのは許容）", () => {
    expect(declarationsFor(read("routes/assemblies.css"), ".assemblies-table-wrap")).toMatch(/overflow-x:\s*auto/);
  });
});

/**
 * Issue 423（#413 の第2段階）: ページ下部の移動リンク（`.links` の中）。
 *
 * ビルドした本体を 390px で測ると **15箇所すべてが高さ 13px** だった
 * （`font-size: 13px`、padding 0。このフォントは line-height normal が 1.0 で、文字の高さがそのまま箱になる）。
 *
 * `.links a` に `padding-block: 6px` を足して 25px にする。**押せる範囲だけ**を広げ、行間は変えないため、
 * `.links` の縦の gap を padding の分（6px × 2）だけ減らす——フッター（#416）と同じやり方。
 *
 * line-height は **1.0**（実測どおり。`LINE_HEIGHT_NORMAL`）。1.2 で見積もると padding 5px でも
 * 通ってしまうが、実物は 23px で足りない。
 */
describe("ページ下部の移動リンク（.links）が 24px を満たす（Issue 423）", () => {
  const pages = read("styles/pages.css");
  const FONT_SIZE = 13;
  const ORIGINAL_GAP = 16; // 直す前の `.links { gap: 16px }`。見た目の間隔はこれを保つ

  /**
   * 上下の padding の合計。**上下を別々に読む**——ここはかつて片方だけ読んで 2 倍しており、
   * `padding-block: 6px 0`（実物 19px）を 25px と誤って通していた（#431）。
   */
  const paddingSum = (decls: string): number => {
    const pad = paddingBlockPair(decls);
    expect(pad, ".links a の上下 padding が読めない").toBeDefined();
    return pad!.top + pad!.bottom;
  };

  it("リンクの高さが 24px 以上（文字 13px + 上下の padding）", () => {
    expect(sizeOnlyHeight(declarationsFor(pages, ".links a"), FONT_SIZE)).toBeGreaterThanOrEqual(MINIMUM);
  });

  it("縦の gap を padding の分だけ減らしてあり、行と行の見た目の間隔は 16px のまま", () => {
    const pb = paddingSum(declarationsFor(pages, ".links a"));
    const gap = declarationsFor(pages, ".links").match(/gap:\s*(\d+)px(?:\s+(\d+)px)?/);
    expect(gap, ".links の gap が読めない").toBeTruthy();
    const rowGap = Number(gap![1]);
    expect(rowGap + pb).toBe(ORIGINAL_GAP);
  });
});

/**
 * 一覧の行の中のリンク 49 箇所の判断（Issue 424・#413 第3段階）。判断の記録は `docs/research/target-size-rows.md`。
 *
 * **49 箇所は 1 箇所も直していない。全部が WCAG 2.5.8 の Spacing 例外に当たる。**
 *
 * 2.5.8 は「24×24 未満を全部大きくしろ」ではない。**小さくても隣と離れていれば合格する**
 * （Spacing 例外: 24px 直径の円を各ターゲットの中心に置いて重ならなければよい ＝ 隣の中心まで 24px 以上）。
 * ビルドした本体を 390px で実測した結果:
 *
 *     /            .row a           27箇所  134〜191×13px    最も近いターゲットの中心まで 30px
 *     /rollcalls   .rollcalls-item a 13箇所  350×21.75px      〃 62.75px
 *     /assemblies  .list__item a      9箇所  350×21px         〃 58px
 *
 * **Spacing 例外を満たさないものは 0 箇所。** よって行の高さを変える必要は無い。
 *
 * ここで守るのは**大きさではなく間隔**である。一度は `padding-block` + 負の `margin-block` で
 * 49 箇所を 25px 以上にする実装を入れたが、revert した——隣の行の文字の上に不可視の当たり判定が
 * かぶさり（`.rows` の箱のすき間が 17px → 5px に縮んだ）、**今より押し間違えやすくなる**ため。
 */
describe("一覧の行の中のリンクは Spacing 例外に当たるので直さない（WCAG 2.5.8・Issue 424）", () => {
  const pages = read("styles/pages.css");
  const rollcall = read("routes/rollcall.css");

  /** 宣言から px の値を読む */
  const px = (decls: string, prop: string): number | undefined => {
    const m = decls.match(new RegExp(`(?:^|;)\\s*${prop}:\\s*(-?[\\d.]+)px`));
    return m ? Number(m[1]) : undefined;
  };
  /**
   * 上下の padding の合計。**まとめ書きの上下を別々に読む**（ファイル冒頭の共通の解析器を使う）。
   * かつてここは 1 値目だけを読んで 2 倍しており、`padding: 8px 0 0 0`（下を消す 4値記法）で
   * 実物が 30px → 22px に縮んでも素通りしていた（#431）。
   */
  const paddingBlock = (decls: string): number | undefined => {
    const pad = paddingBlockPair(decls);
    return pad === undefined ? undefined : pad.top + pad.bottom;
  };

  /**
   * 行の高さ ＝ 上下の padding + 文字の箱。縦に並ぶリンクの中心間距離はこれと等しい。
   *
   * **`line-height` は呼び出し側の決め打ちではなく CSS から読む**（#431）。
   * 以前は引数の既定値 1 を使っていたので、CSS に `line-height: 0.1` を足されても
   * テストの計算は 1 のままで、**実物が縮んでも気づかなかった**。
   *
   * さらに **`line-height` は継承する**（#470）。以前はリンク側の宣言 1 つしか見ておらず、
   * しかも `.row a` という規則は存在しないので、`.rows { line-height: 0.5 }` が素通りしていた。
   * いまは `lineHeightChain`（**内側から外側の順**）を渡し、`inheritedLineHeight` に
   * CSS の継承と同じ順で解かせる。どこにも宣言が無いときだけ `LINE_HEIGHT_NORMAL`
   * （このフォントの実測 1.0）に倒れる。
   *
   * padding は**行の箱のもの**を使う（リンクではなく行が中心間距離を決めるため）ので、
   * 継承で解いた `line-height` を行の宣言のうしろに足して**後勝ち**させる。
   */
  const centerDistance = (
    css: string,
    rowSelector: string,
    fontSize: number,
    lineHeightChain: readonly string[],
  ) => {
    const lh = inheritedLineHeight(css, lineHeightChain);
    const decls = withDeclaration(declarationsFor(css, rowSelector), "line-height", lh);
    return sizeOnlyHeight(decls, fontSize);
  };

  /**
   * **一番余裕が無いのがここ**。`/` の「出典と更新」は `.row` が縦に密に並び、
   * 中心間が **30px**（必要な 24px に対して余裕 6px）。
   * `padding: 8px 0` を上下あわせて 6px 以上詰めると Spacing 例外を外れて**本当に違反になる**。
   */
  it(".row の行間が 24px を割らない（Spacing 例外の根拠・余裕は 6px しかない）", () => {
    const pad = paddingBlock(declarationsFor(pages, ".row"));
    expect(pad, ".row の上下 padding が読めない").toBeDefined();
    // `.rows { font-size: 13px }` を継承する。line-height も**同じ鎖から**読む（#470）——
    // `.row a` は規則が存在しないので、ここを `.row a` だけにすると親の指定が届かない。
    const fontSize = px(declarationsFor(pages, ".rows"), "font-size");
    expect(fontSize, ".rows の font-size が読めない").toBe(13);
    expect(centerDistance(pages, ".row", fontSize!, [".row a", ".row", ".rows"])).toBeGreaterThanOrEqual(MINIMUM);
  });

  it(".rollcalls-item の行間が 24px を割らない", () => {
    const link = declarationsFor(rollcall, ".rollcalls-item a");
    const fontSize = px(link, "font-size");
    expect(fontSize, ".rollcalls-item a の font-size が読めない").toBe(14.5);
    expect(centerDistance(rollcall, ".rollcalls-item", fontSize!, [".rollcalls-item a", ".rollcalls-item", ".rollcalls-list"]))
      .toBeGreaterThanOrEqual(MINIMUM);
  });

  it(".list__item の行間が 24px を割らない", () => {
    const link = declarationsFor(pages, ".list__item a");
    const fontSize = px(link, "font-size");
    expect(fontSize, ".list__item a の font-size が読めない").toBe(14);
    expect(centerDistance(pages, ".list__item", fontSize!, [".list__item a", ".list__item", ".list"]))
      .toBeGreaterThanOrEqual(MINIMUM);
  });

  /**
   * **例外に当たるものを「直す」と受け入れない**（Issue 424）。
   * 行の中のリンクに `padding-block` を足すと、行が伸びて一覧が間延びするか、
   * 負の `margin-block` で押し戻して当たり判定が隣の行にかぶるかのどちらかになる。
   * どちらも `docs/research/target-size-rows.md` で「やらない」と決めた。
   */
  it("行の中のリンクに padding / min-height / 負の margin を足していない", () => {
    // **`app/` 配下の `.css` を全部見る。**手で 2 本並べていたので、残り 5 本が素通りしていた（#518）
    const files = allCss();
    expectAllCssFound(files);
    const offenders = readingAll(files, (f) => forbiddenTargetFixes(f.css, "行", f.label));
    expect(offenders, TARGET_LINK_RULES.行.reason).toEqual([]);
  });
});

/**
 * 散文の中のリンク 46 箇所の判断（Issue 425・#413 第4段階）。判断の記録は `docs/research/target-size-inline.md`。
 *
 * **46 箇所は 1 箇所も直していない。全部が WCAG 2.5.8 の例外に当たる。**
 *
 * 2.5.8 は「24×24 未満を全部大きくしろ」ではない。**小さくても隣と離れていれば合格する**（Spacing 例外:
 * 24px 直径の円を各ターゲットの中心に置いて重ならなければよい ＝ 隣の中心まで 24px 以上）。
 * 実測した 46 箇所の**最小の間隔は 52px**（必要な 24px の 2 倍以上）。うち 14 箇所は文の中にあるので
 * Inline 例外（"inline targets in sentences"）にも当たる。
 *
 * ここで守るのは**大きさではなく間隔**である。行間を変えずに満たしているので、
 * 「24 にするための padding」を足す必要はない——足すと当たり判定が隣の行にかぶって**今より悪くなる**。
 */
describe("散文の中のリンクは例外に当たるので直さない（WCAG 2.5.8・Issue 425）", () => {
  const assemblies = read("routes/assemblies.css");

  /**
   * 一番余裕が無いのが `/coverage` と `/assemblies/pref-31` の「表決結果（公式）」で、
   * 縦に並ぶ間隔が **52px**。これは `.assembly-sessions` の td の padding と行の高さで決まる。
   * ここを詰めると Spacing 例外を外れて**本当に違反になる**ので、詰めさせない。
   *
   * **`padding` だけでなく `line-height` も見る**（#431）。かつてここは `padding` の 1 値目しか
   * 読んでおらず、次の 2 つを**どちらも素通り**させていた:
   *
   *     padding: 8px 8px 0 8px   4値記法。下 padding が消えても 1 値目 8px しか見ない
   *     line-height: 0.1         padding は 8px のままなので気づかない。実測 20.5px = 違反 14 件
   *
   * 行の高さ = 上下 padding + 文字の箱（`line-height` 無指定ならこのフォントの実測 1.0）。
   */
  it("表の行の間隔が 24px を割らない（Spacing 例外の根拠・padding と line-height の両方）", () => {
    const decls = declarationsFor(assemblies, ".assembly-sessions td");
    const pad = paddingBlockPair(decls);
    expect(pad, ".assembly-sessions td の上下 padding が読めない").toBeDefined();
    expect(pad!.top + pad!.bottom, ".assembly-sessions td の上下 padding が消えている").toBeGreaterThan(0);
    // `.assembly-sessions { font-size: 13px }` を継承する
    const fontSize = Number(declarationsFor(assemblies, ".assembly-sessions").match(/font-size:\s*([\d.]+)px/)?.[1]);
    expect(fontSize, ".assembly-sessions の font-size が読めない").toBe(13);
    // **`line-height` も同じ鎖から読む**（#470）。ここは td 自身の宣言だけを見ていたので、
    // `.assembly-sessions td { line-height: 0.1 }` は捕まえられても、
    // **親の `.assembly-sessions { line-height: 0.1 }` は素通りしていた**（実際に確認した）。
    const lh = inheritedLineHeight(assemblies, [".assembly-sessions td", ".assembly-sessions"]);
    // 1 行だけの行でも中心間が 24px 以上あること
    expect(sizeOnlyHeight(withDeclaration(decls, "line-height", lh), fontSize))
      .toBeGreaterThanOrEqual(MINIMUM);
  });

  /**
   * **例外に当たるものを「直す」と受け入れない**（Issue 425）。散文のリンクに padding や min-height を
   * 足すと行間が崩れて読みにくくなる。Understanding 文書も "It is more important to set the
   * line height to a value that improves readability" と書いている。
   * ここは CSSOM に全ルールを見せて、文章の中のリンクを狙った指定が増えていないかを見る。
   */
  it("文の中のリンク（.note / .card__body / .body）に padding や min-height を足していない", () => {
    // **`app/` 配下の `.css` を全部見る。**手で 2 本並べていたので、残り 5 本が素通りしていた（#518）
    const files = allCss();
    expectAllCssFound(files);
    const offenders = readingAll(files, (f) => forbiddenTargetFixes(f.css, "散文", f.label));
    expect(offenders, TARGET_LINK_RULES.散文.reason).toEqual([]);
  });
});

/**
 * `declarationsFor` そのものの検査（Issue 465）。
 *
 * **ここが静かに壊れると、上の検査すべてが素通りする。**
 * `r.style.cssText` は**末尾に `;` を含む**（jsdom 26 で確認: `"color: red;"`）。
 * それを `";"` で繋ぐと `"color: red;;font-weight: 700;"` になり、**空の宣言**ができる。
 * 空宣言に当たると **jsdom の CSSOM はそれ以降を丸ごと捨てる**
 * （実測: `font-weight` が `""` になる）。
 *
 * 現状の呼ばれ方では 1 つの規則しか当たらないので露見していないが、
 * **まとめ書きや後勝ちの打ち消しが増えた瞬間に**、2 つ目以降の宣言が消える。
 * #456 では実際にこれで変異 M3・M4 が生き残り、**原因は実装ではなくこのヘルパ**だった。
 */
describe("declarationsFor が複数の規則の宣言を落とさない（Issue 465）", () => {
  const CSS = `
    .two { font-size: 12px; }
    .two { padding-block: 6px; }
    .other { color: blue; }
  `;

  it("2 つの規則が当たったとき、両方の宣言が読める", () => {
    const decls = declarationsFor(CSS, ".two");
    expect(lastValue(decls, "font-size"), `1 つ目の規則が読めない: ${decls}`).toBe("12px");
    expect(lastValue(decls, "padding-block"), `2 つ目の規則が読めない: ${decls}`).toBe("6px");
  });

  it("結果に空の宣言が無い（あると CSSOM に食わせたとき以降が捨てられる）", () => {
    const decls = declarationsFor(CSS, ".two");
    const empties = decls.split(";").filter((d, i, a) => d.trim() === "" && i < a.length - 1);
    expect(empties, `空の宣言がある: ${JSON.stringify(decls)}`).toEqual([]);
  });

  /**
   * **CSSOM に往復させても両方残る。** #461 のレビュアーはこの形で穴を見つけた。
   * `split(";")` で読む現在の呼び出し側は空宣言に耐えるが、
   * ブラウザと同じ解析に戻した瞬間に**黙って落ちる**ので、ここで固定しておく。
   */
  it("CSSOM に食わせ直しても両方の宣言が生き残る", () => {
    const probe = document.createElement("div");
    probe.style.cssText = declarationsFor(CSS, ".two");
    expect(probe.style.getPropertyValue("font-size")).toBe("12px");
    expect(probe.style.getPropertyValue("padding-block"), "空宣言の後ろが捨てられている").toBe("6px");
  });

  /** 宣言どうしが**くっつかない**こと。`join("")` だと `…12px;padding-block` と繋がって読めなくなる */
  it("宣言どうしが区切られている（隣り合う値が繋がらない）", () => {
    const decls = declarationsFor(".s { color: red } .s { font-size: 12px }", ".s");
    expect(decls).toMatch(/;\s+font-size/);
  });

  /**
   * **中身が空の規則**（`.x { }` や、コメントだけの規則）が混ざっても空の宣言を作らない。
   * jsdom はこれを `cssText === ""` で返す（実測: `.e { } .e { color: red }` → `["", "color: red;"]`）ので、
   * 落としておかないと繋いだ結果の先頭に空宣言が残る。
   */
  it("中身が空の規則が混ざっても空の宣言を作らない", () => {
    const decls = declarationsFor(".e { } .e { color: red } .e { /* だけ */ }", ".e");
    expect(decls).toBe("color: red;");
    const probe = document.createElement("div");
    probe.style.cssText = decls;
    expect(probe.style.getPropertyValue("color")).toBe("red");
  });

  it("後勝ちの打ち消しが 2 つの規則にまたがっても正しく解ける", () => {
    const decls = declarationsFor(".p { padding-block: 6px; } .p { padding: 0; }", ".p");
    expect(paddingBlockPair(decls)).toEqual({ top: 0, bottom: 0 });
  });

  it("当たらないセレクタでは空文字を返す", () => {
    expect(declarationsFor(CSS, ".nope")).toBe("");
  });
});

/**
 * **`forbiddenTargetFixes` そのものの検査**（#506）。
 *
 * 上の 2 つの `it` は「違反 0 件」を主張するテストなので、**判定が何を返しても緑になる**。
 * 実測（この describe を足す前）:
 *
 *     宣言側の判定 `if (/padding|min-height|…/.test(...))` を `if (false)` に  → **24/24 全部緑**
 *     セレクタ側の絞り込み `if (!/^\.(row|…)/.test(sel)) continue` を `continue;` に → **24/24 全部緑**
 *
 * だから**判定に直接 yes / no の見本を当てる**（#500 の `isTildeAlias` と同じ処置）。
 *
 * **「拾わない」側も同じ重さで書く。** ここを広げると、
 * `padding` を足すのが**正しい** `.links a`（#423）や `.row` 自身（#424）を違反と呼び、
 * **WCAG を満たす実装を落とす**。#413 で「110 箇所が違反」と誤って起票したのと同じ誤り方になる。
 */
describe("forbiddenTargetFixes: 例外に当たるリンクを「直した跡」の判定（#506）", () => {
  /** **拾わなければならない**（例外に当たるリンクの大きさを広げてしまった書き方） */
  const 行の違反: Record<string, string> = {
    "padding-block を足す": ".row a { padding-block: 6px; }",
    "padding をまとめ書きで足す": ".row a { padding: 6px 0; }",
    "padding-top だけ足す": ".row a { padding-top: 6px; }",
    "min-height を足す": ".row a { min-height: 24px; }",
    "負の margin-block で押し戻す": ".row a { padding-block: 6px; margin-block: -6px; }",
    /**
     * **負の margin だけ**（`padding` を伴わない形）。
     *
     * 上の見本は `padding` と負の margin を**両方**書いているので、**`padding` の枝だけで拾えてしまい、
     * `margin-block:\s*-` の枝が一度も効かない**。実測: `declaration` から `margin-block:\s*-` を
     * 落とす変異が **32/32 緑で生き残った**（#506 のレビュー）。
     *
     * **枝ごとに「その枝だけが効く形」を置く。** これを置かないと、
     * 3 本の `|` のうち 1 本が死んでいても気づけない。
     */
    "負の margin だけ（padding を伴わない）": ".row a { margin-block: -6px; }",
    "負の margin-top だけ": ".row a { margin-block: -6px 0; }",
    "rollcalls-item のリンク": ".rollcalls-item a { padding-block: 6px; }",
    "list__item のリンク": ".list__item a { min-height: 24px; }",
    "まとめ書きのセレクタ（片方だけが対象）": ".foo, .row a { padding-block: 6px; }",
    "子孫が深いセレクタ": ".row a span { padding: 4px; }",
    "疑似クラス付き": ".row a:hover { padding: 4px; }",
    /** まとめ書きが**改行で折り返している**形（`pages.css` に現に在る書き方）。`.*` でまとめると見逃す */
    "まとめ書きが改行で折り返している": ".foo,\n  .row a { padding-block: 6px; }",
  };

  it("行の中のリンクを広げる 13 通りを、どれも見落とさない", () => {
    const missed = Object.entries(行の違反)
      .filter(([, css]) => forbiddenTargetFixes(css, "行").length === 0)
      .map(([name]) => name);
    expect(missed, "行の中のリンクを広げる書き方を見落としている（判定が死んでいる可能性）").toEqual([]);
    expect(Object.keys(行の違反)).toHaveLength(13);
  });

  /**
   * **拾ってはいけない**もの。ここが落ちたら**正しい実装を違反と呼んでいる**。
   * とくに `.links a` と `.row` 自身は、**padding を足すのが仕様**（#423 / #424）。
   */
  const 行の非違反: Record<string, string> = {
    "`.links a` は padding を足すのが正しい（#423）": ".links a { padding-block: 6px; }",
    "`.row` 自身の padding は行の高さそのもの（#424）": ".row { padding: 8px 0; }",
    "`.rollcalls-item` 自身": ".rollcalls-item { padding: 12px 0; }",
    "リンクだが padding 以外しか書いていない": ".row a { color: var(--ink); text-decoration: none; }",
    "正の margin-block（当たり判定を広げない）": ".row a { margin-block: 6px; }",
    "対象外のセレクタ": ".card a { padding: 6px; }",
    "リンクでない子": ".row span { padding: 6px; }",
    "空の規則": ".row a { }",
  };

  it("padding を足すのが正しい場所（.links a / 行そのもの）を違反と呼ばない", () => {
    const wrong = Object.entries(行の非違反)
      .filter(([, css]) => forbiddenTargetFixes(css, "行").length > 0)
      .map(([name, css]) => `${name}: ${forbiddenTargetFixes(css, "行").join(" / ")}`);
    expect(wrong, "WCAG を満たしている実装を違反として拾っている（誤検出）").toEqual([]);
    expect(Object.keys(行の非違反)).toHaveLength(8);
  });

  const 散文の違反: Record<string, string> = {
    "note の中のリンクに padding": ".note a { padding: 4px; }",
    "card__body の中のリンク": ".card__body a { padding-block: 6px; }",
    "body の中のリンク": ".body a { min-height: 24px; }",
    "inline-block にする（padding が効くようになる）": ".note a { display: inline-block; }",
    "まとめ書きのセレクタ": ".x, .note a { padding: 4px; }",
    "疑似クラス付き": ".note a:focus { padding: 4px; }",
    // **ブロッククラスが先頭でない形**。これが無いと「先頭一致にする」変異が 31/31 緑で生き残る（実測）
    "入れ子の前置きがある（.card .note a）": ".card .note a { padding: 4px; }",
    "要素セレクタの前置き（main .note a）": "main .note a { padding: 4px; }",
    "article の中の card__body": "article .card__body a { padding-block: 6px; }",
    // **改行を含むセレクタ**。jsdom は `selectorText` の改行を保持する（実測 `".note\n  a"`）ので、
    // `.*` でまとめた正規表現だと**改行をまたげずに見逃す**。これが無いと気づけない
    "セレクタが改行で折り返している": ".note\n  a { padding: 4px; }",
    "まとめ書きが改行で折り返している": ".card__body,\n  .note a { padding: 4px; }",
  };

  it("散文の中のリンクを広げる 11 通りを、どれも見落とさない", () => {
    const missed = Object.entries(散文の違反)
      .filter(([, css]) => forbiddenTargetFixes(css, "散文").length === 0)
      .map(([name]) => name);
    expect(missed, "散文の中のリンクを広げる書き方を見落としている").toEqual([]);
    expect(Object.keys(散文の違反)).toHaveLength(11);
  });

  const 散文の非違反: Record<string, string> = {
    "note 自身の padding（箱の余白。リンクの大きさではない）": ".note { padding: 12px; }",
    "card__body 自身": ".card__body { padding: 16px; }",
    "note の中のリンクだが padding 以外": ".note a { text-decoration: underline; }",
    "note の中の a でない子": ".note strong { padding: 2px; }",
    "`.links a`（#423 の担当）": ".links a { padding-block: 6px; }",
    "`display: inline`（block にしていない）": ".note a { display: inline; }",
    /**
     * **末尾が `a` の「クラス名」**（#518）。`a` 要素ではないので違反ではない。
     *
     * `selectorLink` に `a$` の枝があると、この 3 つを**リンクだと誤って呼ぶ**（実測: `a$` を戻すと落ちる）。
     * 綴りは本番にある形から採った（`__kana` / `-kana` / `__meta` のような**末尾が `a` のクラス**）。
     * **本番 CSS に同じ形が現にあること**は、下の
     * 「selectorLink が当たるのは a 要素を指すセレクタだけ」が**毎回数え直して**確かめる——
     * ここに件数を書くと、CSS が変わったときに**この行だけが古くなる**。
     */
    "末尾が a のクラス名（__kana）": ".note .member-kana { padding: 2px; }",
    "末尾が a のクラス名（区切りが空白のみ）": ".card__body .furigana { padding: 2px; }",
    "末尾が a のクラス名（BEM の element）": ".body .list__hiragana { min-height: 24px; }",
  };

  it("箱そのものの padding や、リンク以外を違反と呼ばない", () => {
    const wrong = Object.entries(散文の非違反)
      .filter(([, css]) => forbiddenTargetFixes(css, "散文").length > 0)
      .map(([name, css]) => `${name}: ${forbiddenTargetFixes(css, "散文").join(" / ")}`);
    expect(wrong, "散文側で誤検出している").toEqual([]);
    expect(Object.keys(散文の非違反)).toHaveLength(9);
  });

  /**
   * **2 件目以降を落とさない**（#485: 「落ちた」だけ見ると格下げに気づけない）。
   *
   * **同じ変異を、自分が切り出した関数にも当て直す**（#506 のレビュー指摘）。
   * `no-raw-colors` で `break` が 20/20 緑で生き残るのを見つけたのに、
   * **ここには当てていなかった**。実測でどちらも **31/31 緑**で生き残った:
   *
   *     `offenders.push(...)` の直後に `break`（同じ規則の 2 セレクタ目が出ない）
   *     1 件見つけたら外側の rules ループを `break`（2 つ目の規則が出ない）
   *
   * だから**「1 つの CSS に違反規則が 2 つ」「1 つのまとめ書きに違反セレクタが 2 つ」**を両方置く。
   */
  it("同じ CSS の 2 件目以降も落とさない（規則が 2 つ・まとめ書きが 2 つ）", () => {
    // 規則が 2 つ（外側のループを止めると 2 つ目が出ない）
    expect(
      forbiddenTargetFixes(".row a { padding: 4px; } .list__item a { min-height: 24px; }", "行"),
      "2 つ目の規則を落としている（rules のループを止めていませんか）",
    ).toEqual([".row a { padding: 4px; }", ".list__item a { min-height: 24px; }"]);
    // まとめ書きの中に対象が 2 つ（内側のループを止めると 2 つ目が出ない）
    expect(
      forbiddenTargetFixes(".row a, .list__item a { padding: 4px; }", "行"),
      "まとめ書きの 2 つ目のセレクタを落としている（push の直後で止めていませんか）",
    ).toEqual([".row a { padding: 4px; }", ".list__item a { padding: 4px; }"]);
    // 散文側も同じ
    expect(forbiddenTargetFixes(".note a { padding: 4px; } .card__body a { min-height: 24px; }", "散文"))
      .toHaveLength(2);
    expect(forbiddenTargetFixes(".note a, .card__body a { padding: 4px; }", "散文")).toHaveLength(2);
  });

  /**
   * **落ちた理由が狙ったものであること**（#485: 「落ちた」だけ見ると格下げに気づけない）。
   * セレクタと宣言をそのまま返しているので、**どこを直せばよいか**が失敗メッセージから読める。
   */
  it("挙げる内容がセレクタと宣言を名指しする（件数だけでない）", () => {
    expect(forbiddenTargetFixes(".row a { padding-block: 6px; }", "行", "pages.css: "))
      .toEqual(["pages.css: .row a { padding-block: 6px; }"]);
    // まとめ書きは**当たったセレクタだけ**を挙げる（`.foo` は挙げない）
    expect(forbiddenTargetFixes(".foo, .row a { min-height: 24px; }", "行"))
      .toEqual([".row a { min-height: 24px; }"]);
  });

  /**
   * **種類が入れ替わっていないこと**（#499: allowlist は「痩せたら落とす」だけでなく
   * 「中身が入れ替わったら落とす」まで）。`行` と `散文` は見るセレクタも宣言も違う。
   */
  it("行と散文は別の判定である（取り違えると片方が素通りする）", () => {
    expect(forbiddenTargetFixes(".row a { padding: 6px; }", "散文"), "行のリンクを散文の判定で拾っている").toEqual([]);
    expect(forbiddenTargetFixes(".note a { display: inline-block; }", "行"), "散文だけの禁止（inline-block）を行で拾っている").toEqual([]);
    expect(Object.keys(TARGET_LINK_RULES)).toEqual(["行", "散文"]);
  });

  /**
   * **走査が空振りしていないこと。** CSS を渡しても 1 つも規則を見ていないなら、判定は永久に緑。
   *
   * **`rules.length > 50` は自己参照だった**（#564）——`rules` は CSSOM で読んだ結果で、
   * その下限も `rules` 自身の大きさに対する固定の余裕にすぎない。`pages.css` を 74 行
   * （51 規則）に切り詰めても実測 **緑のまま**だった（`rules.length` 単体はここでは何も見ていない）。
   *
   * **2 段構え**（詳細は `PAGES_CSS_MIN_CHARS` の docblock）:
   *   1. CSSOM とは別の実装（`countRuleBlocksByRegex`）で同じ CSS を数え直し、一致することを見る
   *      （実装のバグ・骨抜きを検出。ただし両方を同じだけ痩せさせると黙る）
   *   2. `pages.css` の文字数がハードコードした下限を割っていないことを見る
   *      （中身が本当に削られたケースを検出。74 行への切り詰めで実測 5,771 文字）
   */
  it("前提: 本番の CSS から規則を実際に読めている", () => {
    const pages = read("styles/pages.css");
    const style = document.createElement("style");
    style.textContent = pages;
    document.head.appendChild(style);
    const rules = [...style.sheet!.cssRules].filter((r) => r instanceof CSSStyleRule);
    style.remove();
    // 独立実装との突き合わせ（片方だけ骨抜きにされていないこと）
    expect(rules.length, "CSSOM と自前カウントの規則数が食い違う（どちらかが空振りしていませんか）")
      .toBe(countRuleBlocksByRegex(pages));
    // 中身が実際に削られていないこと（ハードコードした絶対下限。#499）
    expect(pages.length, `pages.css が ${PAGES_CSS_MIN_CHARS} 文字を割っている（中身が削られていませんか）`)
      .toBeGreaterThanOrEqual(PAGES_CSS_MIN_CHARS);
    expect(rules.length, "pages.css から規則を 1 つも読めていない（判定以前に空振り）").toBeGreaterThan(50);
    // 「行の中のリンク」を狙った規則が現に存在する（セレクタの綴りが本番と合っている）
    const rowLinks = rules.filter((r) =>
      (r as CSSStyleRule).selectorText.split(",").some((t) => TARGET_LINK_RULES.行.selector.test(t.trim())),
    );
    expect(rowLinks.length, ".row a / .list__item a を狙った規則が pages.css に 1 つも無い（綴りが本番とずれている）")
      .toBeGreaterThan(0);
  });

  /**
   * **`selectorLink` が「`a` 要素を指すセレクタ」だけに当たること**（#518）。
   *
   * 見本だけで固定すると、**見本に無い形**（本番にしか無い綴り）で偽陽性が出ても気づけない。
   * だから**本番の CSS 全ファイルのセレクタ**を実際に流して、
   * **`selectorLink` が当たったセレクタが、本当に `a` 要素を指しているか**を 1 件ずつ検算する。
   *
   * 「`a` 要素を指す」の判定は**正規表現ではなく CSSOM に聞く**（#472 / #481 / #483 の教訓。
   * `matches()` は実際の要素で試すので、綴りの変種に左右されない）。
   * `<a>` に当たらず `<span>` にだけ当たるなら、それは `a` 要素ではない。
   *
   * **`a$` を戻すとここが落ちる**——本番に `__kana` / `__meta` で終わるクラスが現に在るため。
   */
  it("selectorLink が当たるのは a 要素を指すセレクタだけ（本番 CSS 全件で検算）", () => {
    /**
     * **対象は手で並べない**（#506「『全部』と言う前に、対象を機械で列挙する」）。
     *
     * **最初は 3 本を手打ちしていた。**`apps/web/app` の `.css` は **7 本**あるので、
     * **`routes/member.css` `routes/rollcall.css` `routes/compare.css` `styles/tokens.css`
     * の 4 本を見ていなかった。** レビューが実測した穴（直す前は **33 passed** で緑）:
     * `a$` を戻し、見本 3 件を消し、見ていた 3 本から `__kana`/`__meta` を消すと素通りする
     * （**`member.css` の `.member-kana` / `rollcall.css` の `.rollcalls-meta` が現に残る**ので、
     * 偽陽性の材料は本番に在る）。
     *
     * **一覧を手で書くのは denylist で、列挙漏れがそのまま穴になる。**
     */
    const files = allCss();
    expectAllCssFound(files);
    const { selectorLink } = TARGET_LINK_RULES.散文;

    /**
     * **そのセレクタが `a` 要素を狙っているか**を、正規表現で綴りを見るのではなく
     * **CSSOM の `matches()` に聞く**（#472 / #481 / #483 の教訓）。
     *
     * ## 見るのは「一番右の複合セレクタの、要素の型」だけ
     *
     * 狙う要素の**種類**を決めるのは一番右である（`.cover__brand a` の `a`）。
     * 祖先の条件は種類を決めないので落とす。
     * 切り出しは**括弧の深さを数えて**行う——素朴に `>` で割ると
     * `.note :is(p > a)` が **`a)` に壊れる**（実測で踏んだ）。
     *
     * ## 疑似クラス・疑似要素は落とす（型を変えないため）
     *
     * `:hover` `::after` は**要素の型を変えない**。
     * 落とさないと `matches()` が決して真にならず、
     * **本物のリンク（`.note a:hover` / `.note a::after`）を「`a` 要素でない」と誤判定する**
     * （実測で 2 形踏んだ。**検算のほうが壊れていた**）。
     *
     * ## ここで見ていない形（塞がない判断。**書いておく**——#451 の流儀）
     *
     * **`:is()` / `:where()` の中に結合子が入る形**（`.note :is(p > a)`）は、
     * 括弧ごと落とすので **`*` になり、`<a>` にも当たるので `targetsAnchor` が `false`** になる。
     *
     * **黙るのではない。落ちて、しかも「偽陽性」と嘘を言う。** 実測（`pages.css` に
     * `.note :is(p > a) { padding: 4px; }` を入れる。**これは本物の 2.5.8 違反**）:
     *
     *     × 文の中のリンクに padding や min-height を足していない        ← **正しい検出**
     *     × selectorLink が当たるのは a 要素を指すセレクタだけ
     *         → selectorLink が a 要素でないセレクタに当たっている（**偽陽性**）
     *
     * **害は「素通り」ではなく「失敗メッセージが嘘をつく」こと。**
     * このメッセージを信じた人は **`selectorLink` を痩せさせる方向に直しにいく**——
     * **本物の違反検出を殺す向き**である。
     * （最初この注記に「**取りこぼし側に倒れるので黙る**」と書いたが、
     * **測ったら逆だった**。#518 のレビューが実測して指摘した。
     * **「たぶんこちら側に倒れる」を測らずに書いた**のが誤り。）
     *
     * **本番 CSS に現在この形は 0 件。** 書かれたら、**この検算を直すこと**——
     * 直す先は `selectorLink` ではない。
     *
     * ## この検算が「まだ残っている緩さ」を鳴らすこと（#518 では直さない）
     *
     * `\ba\b` は **`-` が非単語文字**なので、**`.note .link-a` にも当たる**（`a` 要素ではない）。
     * これは **`a$` とは別の枝の別の緩さで、`origin/main` から変わっていない**
     * （実測: `.note .link-a` は main も このブランチも `selectorLink` が真）。
     * #515 が同じファイルを触る予定なので、**変更を最小限にする指示に従って直していない。**
     *
     * ただし**この検算は鳴る**——`.note .link-a { padding: 4px }` を `pages.css` に入れると
     * **2 failed**（本体の検査＋この検算）。**塞いでいないが、黙ってもいない。**
     * 直すなら `\ba\b` を `(?:^|[\s>+~,()|])a(?:$|[\s>+~,()|:\[.#])` のような形にする話で、
     * **別の PBI**。
     */
    const rightmostCompound = (sel: string): string => {
      let depth = 0;
      let start = 0;
      for (let i = 0; i < sel.length; i++) {
        const c = sel[i];
        if (c === "(" || c === "[") depth++;
        else if (c === ")" || c === "]") depth--;
        else if (depth === 0 && /[\s>+~]/.test(c)) start = i + 1;
      }
      return sel.slice(start);
    };
    const targetsAnchor = (sel: string): boolean => {
      // 疑似クラス・疑似要素を、括弧の中身ごと落とす（型を変えないため）
      const bare = rightmostCompound(sel).replace(/::?[\w-]+(\([^)]*\))?/g, "") || "*";
      const a = document.createElement("a");
      a.setAttribute("href", "https://example.com/"); // `a[href]` の形も見られるように
      const span = document.createElement("span");
      try {
        return a.matches(bare) && !span.matches(bare);
      } catch {
        return false; // 読めないセレクタは「a 要素と言い切れない」側に倒す
      }
    };

    // 前提: 走査が空振りしていない
    const all: string[] = [];
    for (const f of files) {
      const style = document.createElement("style");
      style.textContent = f.css;
      document.head.appendChild(style);
      for (const r of [...style.sheet!.cssRules]) {
        if (r instanceof CSSStyleRule) all.push(...r.selectorText.split(",").map((t) => t.trim()));
      }
      style.remove();
    }
    /**
     * **`all.length > 100` も自己参照だった**（#564）。`all` は CSSOM で読んだ結果自身で、
     * `member.css` を丸ごと空にしても `all.length`（277 → 約200）は 100 を割らず実測 **33 passed（緑）**。
     *
     * `rules.length` と同じ 2 段構え（詳細は `PAGES_CSS_MIN_CHARS` の docblock）:
     *   1. CSSOM とは別の実装（`countSelectorsByRegex`）でファイルごとに数え直し、合計が一致すること
     *   2. `app/` 配下の `.css` 合計文字数がハードコードした下限を割っていないこと
     *      （実測: `member.css` を空にすると合計 24,383 文字で `ALL_CSS_MIN_CHARS` を割る）
     */
    const bySelectorRegex = files.reduce((sum, f) => sum + countSelectorsByRegex(f.css), 0);
    expect(all.length, "CSSOM と自前カウントのセレクタ数が食い違う（どちらかが空振りしていませんか）")
      .toBe(bySelectorRegex);
    const totalChars = files.reduce((sum, f) => sum + f.css.length, 0);
    expect(totalChars, `app/ 配下の .css 合計が ${ALL_CSS_MIN_CHARS} 文字を割っている（中身が削られていませんか）`)
      .toBeGreaterThanOrEqual(ALL_CSS_MIN_CHARS);
    expect(all.length, "本番 CSS からセレクタを 1 つも読めていない（検算が空振り）").toBeGreaterThan(100);

    /**
     * **`filter` で「違反だけ」を集めない**（#500 の Z2 / #507）。
     * `all.filter((sel) => selectorLink.test(sel) && !targetsAnchor(sel))` の形にすると、
     * **判定側に述語を 1 つ足すだけ**（`!sel.includes("kana") &&`）で **33/33 緑**になる（実測）。
     * 通った件数は判決の中身を何も語らないので、**入口の `all.length` も無傷のまま**通る。
     *
     * 代わりに**全件について判決を 1 つずつ表に積み**、
     * **表の鍵が対象集合と完全に一致すること**を同じ `it` の中で突き合わせる。
     *
     * ## この照合が効く範囲（**実測。一般化しない**）
     *
     * 最初ここに「述語を足せばその件が表から落ちるので、集合の照合で落ちる」と書いたが、
     * **実態より強い主張だった**（#518 のレビューが 3 形を測って指摘）。**効くのは 1 形だけ**:
     *
     *     `verdict.set` を `continue` で飛ばす        **落ちる**（鍵が痩せるので照合で捕まる）
     *     `falsePositives` / `missed` の `filter` に述語  **落ちない**（表は無傷。判決の読み方だけ変わる）
     *     `all.push` の時点で述語                     **落ちない**（`all` と比べているので**自己参照**）
     *
     * **`all.push` の形が落ちないのは、期待値（`all`）と検査対象が同じ源だから**
     * （#499「期待値を検査対象から生成しない」）。**ここはその処方を満たしていない。**
     * `all` の外に独立した期待値が無いので、**入口が痩せたことは
     * `expectAllCssFound` と `all.length` の下限でしか見ていない。**
     *
     * **塞ぎ切ってはいない。** 落ちない 2 形も、**見本側の釘**
     * （`散文の非違反` の「末尾が `a` のクラス名」3 件）が別に効くので、
     * **単独の変異では検査全体は死なない**——が、**この `it` は黙る。**
     */
    const verdict = new Map<string, "リンク" | "リンクでない">();
    for (const sel of all) {
      // `selectorLink` が当たったものだけを「リンク」と呼ぶ。**当たらなかったものも表に載せる**
      verdict.set(sel, selectorLink.test(sel) ? "リンク" : "リンクでない");
    }
    // 出口の固定: 判決を下した集合が、入口の集合と 1 件も違わないこと
    expect([...verdict.keys()].sort(), "判決を下していないセレクタがある（判定側に述語を足していませんか）")
      .toEqual([...new Set(all)].sort());

    // 本題: 「リンク」と判決したのに `a` 要素でないもの＝偽陽性の芽
    const falsePositives = [...verdict].filter(([sel, v]) => v === "リンク" && !targetsAnchor(sel)).map(([sel]) => sel);
    expect(falsePositives, "selectorLink が a 要素でないセレクタに当たっている（偽陽性）").toEqual([]);

    // 対照: 「リンクでない」と判決したのに `a` 要素なもの＝取りこぼし（枝を痩せさせすぎていない）
    const missed = [...verdict].filter(([sel, v]) => v === "リンクでない" && targetsAnchor(sel)).map(([sel]) => sel);
    expect(missed, "a 要素を指すセレクタを selectorLink が取りこぼしている").toEqual([]);

    // 対照が空でないこと（両方の判決が現に出ている＝表が片側に潰れていない）
    const counts = [...verdict.values()];
    expect(counts.filter((v) => v === "リンク").length, "本番 CSS に a 要素を指すセレクタが 1 つも無い（対照が空）")
      .toBeGreaterThan(0);
    expect(counts.filter((v) => v === "リンクでない").length, "全件を「リンク」と判決している（判定が常に真）")
      .toBeGreaterThan(0);
  });
});
