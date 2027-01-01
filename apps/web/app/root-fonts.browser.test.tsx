// @vitest-environment node
import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { type Browser, chromium, type Page } from "playwright";
import ts from "typescript";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { FONTS_CSS_HREF } from "./lib/web-fonts";
import Root from "./root";

const ORIGIN = "https://fonts-css.test";
const FONTS = new URL("../public/fonts/", import.meta.url);
/** 見出しの W、本文の M と空白、隠れた文の X が、別々のファイルに入っている。 */
const CSS = `
  @font-face { font-family: "Shippori Mincho"; font-weight: 800; src: url(/fonts/head.woff2); unicode-range: U+57; }
  @font-face { font-family: "BIZ UDPGothic"; font-weight: 400; src: url(/fonts/body.woff2); unicode-range: U+4D; }
  @font-face { font-family: "BIZ UDPGothic"; font-weight: 400; src: url(/fonts/space.woff2); unicode-range: U+20, U+2009; }
  @font-face { font-family: "BIZ UDPGothic"; font-weight: 400; src: url(/fonts/hidden.woff2); unicode-range: U+58; }`;
const PAGE_CSS = `h1 { font: 800 40px var(--font-head); } p { font: 400 40px var(--font-body); } span { display: inline-block; }`;
const FILES: Record<string, string> = { "/fonts/head.woff2": "shippori-mincho-800.latin.woff2", "/fonts/body.woff2": "biz-udpgothic-400.latin.woff2", "/fonts/space.woff2": "biz-udpgothic-400.latin.woff2" };
const NEEDED = [FONTS_CSS_HREF, ...Object.keys(FILES)].sort();

let browser: Browser;
let html: string;
let script: string;

beforeAll(async () => {
  // createRoutesStub には manifest が無く、<Scripts /> の空の href に React が警告する
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const Page = () => (
    <>
      <h1>
        <span>WWWW</span>
      </h1>
      <p>
        <span>MMMM</span>
      </p>
      <p hidden>X</p>
    </>
  );
  const Stub = createRoutesStub([{ path: "/", Component: Root, children: [{ index: true, Component: Page }] }]);
  const tokens = await readFile(new URL("./styles/tokens.css", import.meta.url), "utf8");
  html = `<!doctype html>${renderToStaticMarkup(<Stub initialEntries={["/"]} />)}`.replace("</head>", `<style>${tokens}${PAGE_CSS}</style></head>`);
  quiet.mockRestore();
  const source = await readFile(new URL("./lib/web-fonts.ts", import.meta.url), "utf8");
  script = ts.transpile(source, { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 });
  browser = await chromium.launch();
}, 60_000);
afterAll(() => browser.close());

/** 書体の一覧とファイルは、deliver に渡すまで届かない。 */
async function open({ javaScriptEnabled = true } = {}) {
  const page = await browser.newPage({ javaScriptEnabled });
  const requested: string[] = [];
  const waiting = new Map<string, (ok: boolean) => void>();
  await page.route("**/*", async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    if (!pathname.startsWith("/fonts/")) return route.abort();
    requested.push(pathname);
    if (!(await new Promise<boolean>((resolve) => waiting.set(pathname, resolve)))) return route.abort();
    if (pathname === FONTS_CSS_HREF) return route.fulfill({ contentType: "text/css", body: CSS });
    return route.fulfill({ contentType: "font/woff2", body: await readFile(new URL(FILES[pathname], FONTS)) });
  });
  await page.goto(`${ORIGIN}/`, { waitUntil: "commit" });
  const deliver = async (pathname: string, ok = true) => {
    await expect.poll(() => waiting.has(pathname), { timeout: 15_000 }).toBe(true);
    waiting.get(pathname)?.(ok);
  };
  return { page, requested, deliver };
}

const widths = (page: Page) => page.locator("span").evaluateAll((spans) => spans.map((s) => s.getBoundingClientRect().width));
/** 準備が終わったときに WebFonts が呼ぶ処理 */
const hydrated = (page: Page) => page.addScriptTag({ type: "module", content: `${script}\nvoid applyWebFonts(document.querySelector("link[media=print]"));` });

it("書体の一覧が届かなくても、本文を先に描く。準備が終わらなくても、届いた書体は使う", async () => {
  const { page, deliver } = await open();
  await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0, null, { timeout: 5_000 });
  await deliver(FONTS_CSS_HREF);
  const [device] = await widths(page);
  await deliver("/fonts/head.woff2");
  await expect.poll(async () => (await widths(page))[0]).not.toBe(device);
  await page.close();
}, 60_000);

it("書体は準備が終わってから読み、全部そろってから 1 度で替える", async () => {
  const { page, requested, deliver } = await open();
  await deliver(FONTS_CSS_HREF);
  await page.waitForLoadState("load");
  await page.evaluate(() => document.fonts.ready);
  expect(requested).toEqual([FONTS_CSS_HREF]);

  await hydrated(page);
  await expect.poll(() => [...requested].sort()).toEqual(NEEDED);
  const device = await widths(page);
  await deliver("/fonts/head.woff2");
  await page.waitForFunction(() => [...document.fonts].some((f) => f.status === "loaded"));
  expect(await widths(page)).toEqual(device);

  await deliver("/fonts/body.woff2");
  await deliver("/fonts/space.woff2");
  await expect.poll(async () => (await widths(page)).filter((w, i) => w !== device[i]).length).toBe(2);
  await page.close();
}, 60_000);

it("届かない書体があっても、届いた書体には替える", async () => {
  const { page, deliver } = await open();
  await deliver(FONTS_CSS_HREF);
  await page.waitForLoadState("load");
  await hydrated(page);
  await deliver("/fonts/body.woff2", false);
  await deliver("/fonts/space.woff2");
  const [device] = await widths(page);
  await deliver("/fonts/head.woff2");
  await expect.poll(async () => (await widths(page))[0]).not.toBe(device);
  await page.close();
}, 60_000);

it("JavaScript が無くても書体を読む", async () => {
  const { page, requested, deliver } = await open({ javaScriptEnabled: false });
  await deliver(FONTS_CSS_HREF);
  await expect.poll(() => [...requested].sort()).toEqual(NEEDED);
  await page.close();
}, 60_000);
