import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import { parseFontsCss } from "../lib/self-hosted-fonts";
import { woff2Chars } from "../lib/woff2-cmap";

/**
 * 配信するフォントが持つ字は、本文の大きさで必ず 1 画素は描かれること。
 * 字形があっても、画素に合わせる命令（ヒント）が細い横線を高さ 0 に潰すと、幅だけ残って空白に見える
 * （BIZ UDPGothic の「—」が 13px で消えていた）。落ちたら docs/ops/fonts.md の手順 A-2。
 */
const publicDir = join(import.meta.dirname, "../../public");
/** Shippori Mincho はヒントを持たず、大きさで結果が変わらない */
const sizesOf = (font: string) => (font.includes("BIZ") ? [10, 11, 12, 13, 13.5, 14, 14.5, 15, 16, 17, 18] : [13]);

const charsByFont = new Map<string, Set<string>>();
for (const { family, weight, sourceUrl } of parseFontsCss(readFileSync(join(publicDir, "fonts/fonts.css"), "utf8"))) {
  const font = `${weight} "${family}"`;
  const chars = charsByFont.get(font) ?? new Set();
  for (const c of woff2Chars(readFileSync(join(publicDir, "fonts", sourceUrl)))) if (!/[\p{C}\p{Z}]/u.test(c)) chars.add(c);
  charsByFont.set(font, chars);
}

it("フォントが持つ字は、空白と制御文字を除いて 1 字も空白に描かれない", { timeout: 180_000 }, async () => {
  const browser = await chromium.launch({ args: ["--font-render-hinting=full"] });
  try {
    const page = await browser.newPage();
    await page.route("http://site.test/**", (route) => {
      const { pathname } = new URL(route.request().url());
      return pathname === "/"
        ? route.fulfill({ contentType: "text/html", body: `<!doctype html><link rel="stylesheet" href="/fonts/fonts.css">` })
        : route.fulfill({ path: join(publicDir, pathname) });
    });
    await page.goto("http://site.test/");
    const blank = await page.evaluate(
      async (fonts) => {
        const found: string[] = [];
        for (const { font, chars, sizes } of fonts) {
          const [weight, family] = [font.slice(0, 3), font.slice(4)];
          await document.fonts.load(`${weight} 16px ${family}`, chars.join(""));
          for (const size of sizes) {
            const cell = Math.ceil(size * 2.4);
            const columns = 120;
            const canvas = new OffscreenCanvas(cell * columns, cell * Math.ceil(chars.length / columns));
            const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
            ctx.font = `${weight} ${size}px ${family}`;
            const at = (i: number) => [(i % columns) * cell, Math.floor(i / columns) * cell] as const;
            chars.forEach((c, i) => ctx.fillText(c, at(i)[0] + Math.ceil(size * 1.1), at(i)[1] + Math.ceil(size * 1.6)));
            const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const hasInk = (i: number) => {
              const [left, top] = at(i);
              for (let y = top; y < top + cell; y++)
                for (let x = left; x < left + cell; x++) if (data[(y * canvas.width + x) * 4 + 3]) return true;
              return false;
            };
            chars.forEach((c, i) => {
              if (!hasInk(i)) found.push(`${c} U+${c.codePointAt(0)!.toString(16).toUpperCase()} ${font} ${size}px`);
            });
          }
        }
        return found;
      },
      [...charsByFont].map(([font, chars]) => ({ font, chars: [...chars], sizes: sizesOf(font) })),
    );
    expect([...charsByFont.values()].every((c) => c.size > 1000)).toBe(true);
    expect(blank).toEqual([]);
  } finally {
    await browser.close();
  }
});
