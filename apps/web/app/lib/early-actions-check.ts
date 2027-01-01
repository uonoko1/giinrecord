import type { Browser, Page } from "playwright";

/**
 * 画面の準備（ハイドレーション）が終わる前の操作が、終わったあとの同じ操作と同じ結果になるか。
 * ページも欄も手で並べない。sitemap から URL の形ごとに 1 ページを選び、そこに在る欄とボタンを全部試すので、
 * 新しく足した欄も何も書かずに対象へ入る。
 */
const CONTROLS = "input:not([type=hidden]), textarea, select, button";
const SAMPLES_PER_SHAPE = 5;
const READY = ".site-footer__theme input";

const shapeOf = (pathname: string) => pathname.replace(/[^/]*[\d_-][^/]*/g, ":");

/** 同じ形の中から、欄とボタンの種類がいちばん多いページを選ぶ。 */
async function pagesWithControls(origin: string): Promise<string[]> {
  const xml = await (await fetch(`${origin}/sitemap.xml`)).text();
  const shapes = new Map<string, string[]>();
  for (const [, loc] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const { pathname } = new URL(loc, origin);
    const shape = shapeOf(pathname);
    if (!shapes.has(shape)) shapes.set(shape, []);
    shapes.get(shape)?.push(pathname);
  }
  const picked: string[] = [];
  for (const paths of shapes.values()) {
    const step = Math.max(1, Math.floor(paths.length / SAMPLES_PER_SHAPE));
    const samples = paths.filter((_, i) => i % step === 0).slice(0, SAMPLES_PER_SHAPE);
    const kinds = await Promise.all(samples.map(async (p) => new Set((await (await fetch(origin + p)).text()).match(/<(?:input|textarea|select|button)\b[^>]*?(?:class="[^"]*"|>)/g)).size));
    const most = Math.max(...kinds);
    if (most > 0) picked.push(samples[kinds.indexOf(most)]);
  }
  return picked;
}

/** 欄は全部、ボタンは種類（class）ごとに最後の 1 つ（タブは先頭が選択済みで、押しても変わらない）。 */
const listControls = (page: Page) =>
  page.evaluate((selector) => {
    const all = [...document.querySelectorAll(selector)];
    return all.flatMap((el, index) => {
      if (el instanceof HTMLButtonElement && all.slice(index + 1).some((o) => o instanceof HTMLButtonElement && o.className === el.className)) return [];
      return [{ index, name: `${el.tagName.toLowerCase()}.${el.className}「${(el.closest("label") ?? el).textContent?.trim().slice(0, 12)}」` }];
    });
  }, CONTROLS);

/** iPhone の Safari は、16px 未満の欄を押すと画面ごと拡大し、入力が終わっても戻さない。拡大は実機でしか起きないので、字の大きさを見る。 */
const smallFields = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("input:not([type=checkbox], [type=radio], [type=hidden]), textarea, select")]
      .map((el) => ({ name: `${el.tagName.toLowerCase()}「${(el.closest("label") ?? el).textContent?.trim().slice(0, 12)}」`, size: parseFloat(getComputedStyle(el).fontSize) }))
      .filter(({ size }) => size < 16),
  );

const stateOf = (page: Page) =>
  page.evaluate(
    (selector) =>
      JSON.stringify([
        location.pathname.replace(/\/$/, "") + location.search,
        [...document.querySelectorAll(selector)].map((el) => (el instanceof HTMLInputElement ? [el.value, el.checked, el.selectionStart] : el instanceof HTMLSelectElement ? el.value : el.getAttribute("aria-pressed"))),
        document.querySelector("main")?.innerText,
      ]),
    CONTROLS,
  );

async function settledState(page: Page): Promise<string> {
  let last = await stateOf(page);
  for (let same = 0; same < 5; ) {
    await page.waitForTimeout(200);
    const now = await stateOf(page);
    same = now === last ? same + 1 : 0;
    last = now;
  }
  return last;
}

/** 文字の欄は、日本語入力の変換中のまま準備の終わりを迎えさせる。 */
async function operate(page: Page, index: number): Promise<void> {
  const el = page.locator(CONTROLS).nth(index);
  const kind = await el.evaluate((e) => (e instanceof HTMLSelectElement ? "select" : e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !/checkbox|radio/.test(e.type)) ? "text" : "press"));
  if (kind === "select") return void (await el.selectOption({ index: 1 }));
  await el.click();
  if (kind === "press") return;
  await page.keyboard.type("あ");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "あ", selectionStart: 1, selectionEnd: 1 });
}

async function openHeld(browser: Browser, url: string): Promise<{ page: Page; release: () => Promise<void> }> {
  const page = await (await browser.newContext()).newPage();
  let open = () => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  await page.route(/\/assets\/[^/]+\.js$/, async (route) => {
    await opened;
    await route.continue();
  });
  await page.goto(url, { waitUntil: "commit" });
  await page.locator("footer").first().waitFor();
  const release = async () => {
    open();
    await page.locator(READY).first().waitFor({ state: "attached" });
  };
  return { page, release };
}

/** 失敗の一覧と、試した欄の数を返す。 */
export async function checkEarlyActions(browser: Browser, origin: string): Promise<{ failures: string[]; checked: number }> {
  const failures: string[] = [];
  let checked = 0;
  for (const path of await pagesWithControls(origin)) {
    const url = origin + path;
    const untouched = await openHeld(browser, url);
    const controls = await listControls(untouched.page);
    for (const { name, size } of await smallFields(untouched.page)) failures.push(`${path} ${name}: 字が ${size}px（16px 未満の欄は、iPhone で押すと画面が拡大する）`);
    await untouched.release();
    const before = await settledState(untouched.page);
    await untouched.page.context().close();
    for (const { index, name } of controls) {
      const late = await openHeld(browser, url);
      await late.release();
      await operate(late.page, index);
      const expected = await settledState(late.page);
      const early = await openHeld(browser, url);
      await operate(early.page, index);
      await early.release();
      const got = await settledState(early.page);
      checked += 1;
      if (expected === before) failures.push(`${path} ${name}: 準備が終わったあとに操作しても何も変わらない（検査になっていない）`);
      else if (got !== expected) failures.push(`${path} ${name}: 準備が終わる前の操作が反映されない（${got === before ? "操作が失われた" : "結果が違う"}）`);
      await Promise.all([late, early].map(({ page }) => page.context().close()));
    }
  }
  return { failures, checked };
}
