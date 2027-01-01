import type { Browser, Page } from "playwright";
import { READY, samplePages } from "./early-actions-check";

/**
 * iOS 15.8（iPhone 6s・7・SE 第 1 世代で入る最後の版）に無い書き方と API を取り除いても、画面の準備が終わるか。
 * ビルドは新しい正規表現を new RegExp(...) に変えるだけで、古い Safari はそこで止まり、そのページの操作が全部効かなくなる。
 */
const REMOVE_NEWER_FEATURES = String.raw`{
  const handler = {
    construct(target, [source, flags]) {
      if (/\(\?<[=!]|\(\?[a-z-]+:/.test(source instanceof target ? source.source : source) || /v/.test(flags)) throw new SyntaxError("iOS 15.8 に無い正規表現: " + source);
      return Reflect.construct(target, flags === undefined ? [source] : [source, flags]);
    },
    apply(target, self, args) {
      return handler.construct(target, args);
    },
  };
  window.RegExp = new Proxy(RegExp, handler);
  for (const [owner, names] of [
    [Array.prototype, "toSorted toReversed toSpliced with"],
    [Object, "groupBy"],
    [Map, "groupBy"],
    [Promise, "withResolvers"],
    [URL, "canParse parse"],
    [AbortSignal, "timeout any"],
    [Set.prototype, "union intersection difference symmetricDifference isSubsetOf isSupersetOf isDisjointFrom"],
    [Element.prototype, "checkVisibility"],
    [HTMLElement.prototype, "showPopover hidePopover togglePopover"],
    [window, "requestIdleCallback"],
  ]) for (const name of names.split(" ")) delete owner[name];
}`;

/** iPhone の Safari は、16px 未満の欄を押すと画面ごと拡大し、入力が終わっても戻さない。拡大は実機でしか起きないので、字の大きさを見る。 */
const smallFields = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("input:not([type=checkbox], [type=radio], [type=hidden]), textarea, select")]
      .map((el) => ({ name: `${el.tagName.toLowerCase()}#${el.id}.${el.className}`, size: parseFloat(getComputedStyle(el).fontSize) }))
      .filter(({ size }) => size < 16),
  );

/** 失敗の一覧と、開いたページの数を返す。 */
export async function checkOldSafari(browser: Browser, origin: string): Promise<{ failures: string[]; pages: number }> {
  const failures: string[] = [];
  const context = await browser.newContext();
  await context.addInitScript(REMOVE_NEWER_FEATURES);
  const targets = await samplePages(origin);
  for (const { path } of targets) {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin + path);
    const ready = await page.locator(READY).first().waitFor({ state: "attached", timeout: 10_000 }).then(() => true, () => false);
    if (!ready || errors.length > 0) failures.push(`${path}: ${ready ? "エラーが出る" : "画面の準備が終わらず、検索やボタンが効かない"}（${errors.join(" / ") || "エラーの表示なし"}）`);
    for (const { name, size } of await smallFields(page)) failures.push(`${path} ${name}: 字が ${size}px（16px 未満の欄は、iPhone で押すと画面が拡大する）`);
    await page.close();
  }
  await context.close();
  return { failures, pages: targets.length };
}
