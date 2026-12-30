import { renderToStaticMarkup } from "react-dom/server";
import { createRoutesStub } from "react-router";
import { chromium } from "playwright";
import { expect, it, vi } from "vitest";
import Root, { FONTS_CSS_HREF } from "./root";

const ORIGIN = "https://fonts-css.test";

it("書体の一覧が届かなくても、本文を先に描く。届けば読み込む", async () => {
  // createRoutesStub には manifest が無く、<Scripts /> の空の href に React が警告する
  const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
  const Stub = createRoutesStub([{ path: "/", Component: Root, children: [{ index: true, Component: () => <h1>議員の氏名</h1> }] }]);
  const html = `<!doctype html>${renderToStaticMarkup(<Stub initialEntries={["/"]} />)}`;
  quiet.mockRestore();

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    let deliver = () => {};
    const held = new Promise<void>((resolve) => (deliver = resolve));
    await page.route("**/*", async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/") return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
      if (pathname !== FONTS_CSS_HREF) return route.abort();
      await held;
      return route.fulfill({ contentType: "text/css", body: "h1 { color: rgb(1, 2, 3); }" });
    });
    await page.goto(`${ORIGIN}/`, { waitUntil: "commit" });
    await page.waitForFunction(() => performance.getEntriesByName("first-contentful-paint").length > 0, null, { timeout: 5_000 });
    deliver();
    await page.waitForFunction(() => getComputedStyle(document.querySelector("h1")!).color === "rgb(1, 2, 3)", null, { timeout: 5_000 });
    expect(await page.locator("h1").textContent()).toBe("議員の氏名");
  } finally {
    await browser.close();
  }
}, 120_000);
