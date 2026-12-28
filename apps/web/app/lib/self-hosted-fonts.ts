/**
 * Self-hosted web fonts (Issue #168). Pure functions; scripts/fonts.ts does the I/O.
 *
 * Google Fonts serves Japanese families as ~120 unicode-range slices per weight so a page only
 * downloads the slices it renders. We keep that split, but every slice is served from public/fonts/
 * so no request leaves the site (CSP: font-src 'self').
 * Both families are licensed under the SIL Open Font License 1.1 (public/fonts/OFL.txt).
 */

export interface FontFamilySpec {
  family: string;
  weights: number[];
}

/** Heading = Shippori Mincho, body = BIZ UDPGothic (tokens.css --font-head / --font-body). */
export const FONT_FAMILIES: readonly FontFamilySpec[] = [
  { family: "Shippori Mincho", weights: [700, 800] },
  { family: "BIZ UDPGothic", weights: [400, 700] },
];

export interface FontFace {
  family: string;
  weight: number;
  /**
   * Google's slice label: the `.N.woff2` index for the Japanese slices, or the subset name from the
   * preceding comment (`latin`, `cyrillic`, …) for the unnumbered ones. Same label = same range across weights.
   */
  slice: string;
  unicodeRange: string;
  sourceUrl: string;
}

/** One `@font-face` block as written; `url` and `unicodeRange` are checked by each parser. */
interface RawFace {
  subsetComment: string | undefined;
  family: string;
  weight: number;
  url: string | undefined;
  unicodeRange: string | undefined;
}

const FACE_RE = /(?:\/\*\s*([\w-]+)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/g;

function prop(block: string, name: string): string | undefined {
  return new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(block)?.[1]?.trim();
}

function* rawFaces(css: string, errorPrefix: string): Generator<RawFace> {
  for (const [, subsetComment, block = ""] of css.matchAll(FACE_RE)) {
    const family = prop(block, "font-family")?.replace(/^['"]|['"]$/g, "");
    const weight = Number(prop(block, "font-weight"));
    if (!family || !Number.isInteger(weight)) throw new Error(`${errorPrefix}: @font-face without font-family / font-weight:\n${block}`);
    const url = /url\(([^)]+)\)\s*format\(['"]woff2['"]\)/.exec(prop(block, "src") ?? "")?.[1];
    yield { subsetComment, family, weight, url, unicodeRange: prop(block, "unicode-range") };
  }
}

function familySlug(family: string): string {
  return family.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

/** Parses the CSS Google Fonts returns to a woff2-capable browser into one entry per slice. */
export function parseGoogleFontsCss(css: string): FontFace[] {
  const faces: FontFace[] = [];
  for (const { subsetComment, family, weight, url, unicodeRange } of rawFaces(css, "fonts")) {
    const spec = FONT_FAMILIES.find((f) => f.family === family);
    if (!spec) throw new Error(`fonts: unexpected family "${family}"`);
    if (!spec.weights.includes(weight)) throw new Error(`fonts: unexpected weight ${weight} for ${family}`);
    if (!url) throw new Error(`fonts: ${family} ${weight}: src is not a woff2 url (expected Google's sliced woff2 CSS)`);
    if (!unicodeRange) throw new Error(`fonts: ${family} ${weight}: no unicode-range (expected sliced CSS)`);
    const slice = /\.(\d+)\.woff2$/.exec(url)?.[1] ?? subsetComment;
    if (!slice) throw new Error(`fonts: cannot name the slice of ${url} (no .N.woff2 index and no /* subset */ comment)`);
    faces.push({ family, weight, slice, unicodeRange, sourceUrl: url });
  }
  return faces;
}

/**
 * `renderFontsCss` が書いた `public/fonts/fonts.css` を読み戻す（#477）。
 *
 * slice は Google の `.N.woff2` ではなく、family と weight も入ったローカル名
 * （`shippori-mincho-700.0.woff2`）から読む。
 *
 * 明朝 700 をサブセット 1 面に差し替えるときに、**残す 370 面を数え直さずに済ませる**ためにある。
 * 外部 URL が混ざっていたら投げる（自サイト配信の前提が崩れたことに気づくため、#168）。
 */
export function parseFontsCss(css: string): FontFace[] {
  const faces: FontFace[] = [];
  for (const { family, weight, url, unicodeRange } of rawFaces(css, "fonts.css")) {
    if (!url) throw new Error(`fonts.css: ${family} ${weight}: src is not a woff2 url`);
    if (/^[a-z]+:/i.test(url) || url.startsWith("//")) throw new Error(`fonts.css: ${url} is not a local file (self-hosted fonts, #168)`);
    if (!unicodeRange) throw new Error(`fonts.css: ${family} ${weight}: no unicode-range`);
    const slug = familySlug(family);
    const slice = new RegExp(`^${slug}-${weight}\\.(.+)\\.woff2$`).exec(url)?.[1];
    if (!slice) throw new Error(`fonts.css: ${url} does not name ${family} ${weight} (expected ${slug}-${weight}.<slice>.woff2)`);
    faces.push({ family, weight, slice, unicodeRange, sourceUrl: url });
  }
  return faces;
}

/** `Shippori Mincho` 700 slice 12 -> `shippori-mincho-700.12.woff2` */
export function sliceFileName(face: Pick<FontFace, "family" | "weight" | "slice">): string {
  return `${familySlug(face.family)}-${face.weight}.${face.slice}.woff2`;
}

/** Numbered slices first, then latin/cyrillic/… by name. */
function sliceKey(slice: string): string {
  return /^\d+$/.test(slice) ? slice.padStart(4, "0") : `~${slice}`;
}

/**
 * fonts.css for public/fonts/. Faces are ordered by slice first so the five faces that share a
 * unicode-range sit next to each other — gzip then stores each (long) range list roughly once.
 */
export function renderFontsCss(faces: FontFace[]): string {
  const familyIndex = (f: string) => FONT_FAMILIES.findIndex((s) => s.family === f);
  const sorted = [...faces].sort((a, b) => {
    const ka = sliceKey(a.slice);
    const kb = sliceKey(b.slice);
    return (ka < kb ? -1 : ka > kb ? 1 : 0) || familyIndex(a.family) - familyIndex(b.family) || a.weight - b.weight;
  });
  const blocks = sorted.map(
    (f) =>
      `@font-face {\n  font-family: "${f.family}";\n  font-style: normal;\n  font-weight: ${f.weight};\n  font-display: swap;\n  src: url(${sliceFileName(f)}) format("woff2");\n  unicode-range: ${f.unicodeRange};\n}`,
  );
  return `/* Generated by apps/web/scripts/fonts.ts (Issue #168) — do not edit by hand.\n   Shippori Mincho / BIZ UDPGothic, SIL Open Font License 1.1: see OFL.txt in this directory. */\n${blocks.join("\n")}\n`;
}
