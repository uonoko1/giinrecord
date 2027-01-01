import path from "node:path";
import type { Browser } from "playwright";

/**
 * 書体のファイルを、画面の準備（ハイドレーション）が終わってから、画面に出ている字の分だけ読み、1 度で替えているか。
 * 時間は機械の混み具合で揺れるので、読む順序だけを見る。
 */
const READY = ".site-footer__theme input";

const MARKS = `new MutationObserver((_, o) => {
  if (!document.querySelector(${JSON.stringify(READY)})) return;
  performance.mark("ready");
  o.disconnect();
}).observe(document, { childList: true, subtree: true });
new MutationObserver((records) => {
  if (records.some((r) => r.oldValue === "loading")) performance.mark("applied");
}).observe(document, { attributes: true, attributeFilter: ["data-fonts"], attributeOldValue: true, subtree: true });`;

const list = (files: { name: string }[]) => `${files.length} 個（${files.slice(0, 3).map((f) => path.basename(f.name)).join("、")}）`;

/** 失敗の一覧と、読んだ書体のファイルの数を返す。 */
export async function checkWebFonts(browser: Browser, origin: string, paths: readonly string[]): Promise<{ failures: string[]; files: number }> {
  const failures: string[] = [];
  let files = 0;
  for (const pathname of paths) {
    const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
    await page.addInitScript(MARKS);
    const response = await page.goto(origin + pathname, { waitUntil: "commit" });
    if (!response?.ok()) failures.push(`${pathname}: ${response?.status()}`);
    const applied = await page.waitForFunction(() => performance.getEntriesByName("applied").length > 0, null, { timeout: 30_000 }).catch(() => null);
    await page.waitForLoadState("networkidle");
    const { entries, marks } = await page.evaluate(() => ({
      entries: performance.getEntriesByType("resource").map(({ name, startTime }) => ({ name, startTime })),
      marks: performance.getEntriesByType("mark").map(({ name, startTime }) => ({ name, startTime })),
    }));
    const at = (mark: string) => marks.find((m) => m.name === mark)?.startTime ?? Infinity;
    const fonts = entries.filter((e) => e.name.endsWith(".woff2"));
    const early = fonts.filter((e) => e.startTime < at("ready"));
    const late = fonts.filter((e) => e.startTime > at("applied"));
    files += fonts.length;
    if (!applied) failures.push(`${pathname}: 書体に替わらない`);
    if (early.length > 0) failures.push(`${pathname}: 準備が終わる前に書体を読んでいる ${list(early)}`);
    if (late.length > 0) failures.push(`${pathname}: 書体を替えたあとに、足りない書体を読んでいる ${list(late)}`);
    await page.close();
  }
  return { failures, files };
}
