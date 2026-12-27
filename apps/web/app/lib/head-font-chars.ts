/**
 * 見出し家族（Shippori Mincho）の指定ウェイトが実際に描く字を HTML から集める（#477）。
 * `scripts/font-subset.ts` がプリレンダー済みの全ページに回し、その字だけの woff2 を作る。
 *
 * 議員名のクラスではなく「700 が当たった要素のテキスト全部」を取る。明朝 700 は `.tag`
 * `.section__title` などにも使われ、人がクラスを数えると漏れる（#468 で実際に漏れた）。
 *
 * jsdom の `getComputedStyle` は `var()` を解かず font-family を継承もしないので、
 * font-family / font-weight の 2 つだけを自前でカスケードする。対応するのはクラス・要素・属性
 * セレクタとインライン style だけ。`@media` / `!important` はこのサイトの CSS に無い
 * （使い始めたら `font-subset-coverage.test.ts` が実物で落ちる）。
 *
 * DOM は呼ぶ側が作る（`@types/jsdom` を依存に足さないため）。
 */
export const HEAD_FONT_VAR = "--font-head";

const HEAD = `var(${HEAD_FONT_VAR})`;
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "TEMPLATE", "HEAD", "TITLE", "NOSCRIPT"]);

interface Rule {
  selector: string;
  family?: string;
  weight?: number;
}

/** `700` / `bold` / `normal` を数値に。解釈できなければ undefined（その規則はウェイトを決めない）。 */
export function parseWeight(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  if (v === "normal") return 400;
  if (v === "bold") return 700;
  const n = Number.parseInt(v, 10);
  return Number.isNaN(n) ? undefined : n;
}

function declaration(body: string, name: string): string | undefined {
  return new RegExp(`(?:^|[;{\\s])${name}\\s*:\\s*([^;]+)`).exec(body)?.[1]?.trim();
}

/** コメントを除いた CSS の各ブロックを、空でない・`@` で始まらないセレクタごとに出す。 */
function* selectorBodies(css: string): Generator<[selector: string, body: string]> {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const [, selectors = "", body = ""] of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const raw of selectors.split(",")) {
      const selector = raw.trim();
      if (selector && !selector.startsWith("@")) yield [selector, body];
    }
  }
}

/**
 * `font:` ショートハンドを書いたセレクタ。家族とウェイトを一度に決めるのにこの実装は読まないので、
 * 黙って字を取りこぼさないよう数えて `head-font-chars.test.ts` を落とす（#472）。
 * `font: inherit` は親と同じなので除く。
 */
export function headFontShorthandRules(css: string): string[] {
  const out: string[] = [];
  for (const [selector, body] of selectorBodies(css)) {
    const v = declaration(body, "font");
    if (v !== undefined && v !== "inherit") out.push(selector);
  }
  return out;
}

/** font-family か font-weight を決めている規則を、書かれた順に。 */
function parseRules(css: string): Rule[] {
  const out: Rule[] = [];
  for (const [selector, body] of selectorBodies(css)) {
    if (selector.startsWith(":root")) continue;
    const family = declaration(body, "font-family");
    const weight = parseWeight(declaration(body, "font-weight"));
    if (family !== undefined || weight !== undefined) out.push({ selector, family, weight });
  }
  return out;
}

/** `--font-head` と指定ウェイトを同じ規則に書いているセレクタ（#454 の検査と同じ見方）。 */
export function headFontWeightRules(css: string, weight: number): string[] {
  return parseRules(css)
    .filter((r) => r.family === HEAD && r.weight === weight)
    .map((r) => r.selector);
}

/** jsdom が解釈できないセレクタ（`:has()` など）は当たらない扱い。 */
function matches(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

function querySelectorAll(doc: Document, selector: string): Element[] {
  try {
    return [...doc.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

/** `doc` のうち見出し家族 + `weight` で描かれるテキストの異なり字。`css` はアプリの CSS 全文。 */
export function headFontChars(doc: Document, css: string, weight: number): Set<string> {
  const rules = parseRules(css);
  const found = new Set<string>();

  const walk = (el: Element, family: string | undefined, weightHere: number | undefined) => {
    if (SKIP_TAGS.has(el.tagName)) return;
    for (const rule of rules) {
      if (!matches(el, rule.selector)) continue;
      family = rule.family ?? family;
      weightHere = rule.weight ?? weightHere;
    }
    const inline = el.getAttribute("style");
    if (inline) {
      family = declaration(inline, "font-family") ?? family;
      weightHere = parseWeight(declaration(inline, "font-weight")) ?? weightHere;
    }
    if (family === HEAD && weightHere === weight) {
      for (const node of el.childNodes) {
        if (node.nodeType === node.TEXT_NODE) for (const ch of node.nodeValue ?? "") found.add(ch);
      }
    }
    for (const child of el.children) walk(child, family, weightHere);
  };

  // 全要素を歩くと 1 ページ 3.5 秒かかる（2026-09-05 実測）。家族もウェイトも継承なので、
  // 見出し家族を要求する要素を起点に部分木だけ歩けば同じ結果で 0.1 秒になる。
  // ただし見出し家族を書く規則がウェイトを書いていないと、ウェイトが起点より上から来るので全走査に落とす。
  if (rules.some((r) => r.family === HEAD && r.weight === undefined)) {
    const root = doc.body ?? doc.documentElement;
    if (root) walk(root, undefined, undefined);
    return found;
  }

  const starts = new Set<Element>();
  for (const rule of rules) {
    if (rule.family === HEAD) for (const el of querySelectorAll(doc, rule.selector)) starts.add(el);
  }
  for (const el of doc.querySelectorAll("[style]")) {
    if (declaration(el.getAttribute("style") ?? "", "font-family") === HEAD) starts.add(el);
  }

  for (const el of starts) {
    let covered = false;
    for (let p = el.parentElement; p && !covered; p = p.parentElement) covered = starts.has(p);
    // 起点の親は見出し家族ではないので、継承値は undefined で足りる
    if (!covered) walk(el, undefined, undefined);
  }
  return found;
}
