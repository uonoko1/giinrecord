import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { RollCallSummary } from "../lib/data-contract";
import index from "../test-fixtures/data/rollcalls/index.json";
import meta from "../test-fixtures/meta";
import { RollCallsPage } from "./rollcalls";

const app = join(__dirname, "..");
const css = ["styles/tokens.css", "styles/pages.css", "routes/rollcall.css"].map((f) => readFileSync(join(app, f), "utf8")).join("\n");
const latin = readFileSync(join(app, "../public/fonts/biz-udpgothic-400.latin.woff2")).toString("base64");

/** 行の高さと字幅だけが違う 2 つの書体。端末の書体と配信する書体の代わり。 */
const FONTS = { narrow: "ascent-override: 80%; descent-override: 10%; size-adjust: 50%", wide: "ascent-override: 120%; descent-override: 40%; size-adjust: 150%" };

const row = { ...(index[0] as RollCallSummary), session: 221 };
const markup = renderToStaticMarkup(
  <MemoryRouter>
    <RollCallsPage rollcalls={[row, { ...row, id: "221-0313-h001", house: "shugiin" }]} session={undefined} onSessionChange={() => {}} meta={meta} sessionYears={{ 221: "2026" }} />
  </MemoryRouter>,
);

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(() => browser?.close());

/** 選ぶ欄の段の上端からの、各欄と一覧の縦の位置。 */
async function tops(width: number, face: string): Promise<Record<string, number>> {
  const page = await browser.newPage({ viewport: { width, height: 667 } });
  try {
    await page.setContent(`<style>@font-face { font-family: Probe; src: url(data:font/woff2;base64,${latin}); ${face} } ${css} :root { --font-body: Probe }</style>${markup}`);
    await page.evaluate(() => document.fonts.load("16px Probe"));
    expect(await page.evaluate(() => [...document.fonts].map((f) => f.status))).toEqual(["loaded"]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), "横にはみ出す").toBeLessThanOrEqual(width);
    return await page.evaluate(() => {
      const top = (el: Element) => Math.round(el.getBoundingClientRect().top);
      const [session, house] = document.querySelectorAll(".rollcalls-filter select");
      const marks = { session, house, search: document.querySelector("input[type=search]"), list: document.querySelector(".rollcalls-list") };
      const base = top(document.querySelector(".rollcalls-filter")!);
      return Object.fromEntries(Object.entries(marks).map(([name, el]) => [name, top(el!) - base]));
    });
  } finally {
    await page.close();
  }
}

it.each([320, 375, 1280])("幅 %i で、書体が替わっても、回次・院・検索の欄と一覧の頭が縦に動かない", async (width) => {
  const before = await tops(width, FONTS.narrow);
  expect(before.list).toBeGreaterThan(before.search!);
  expect(await tops(width, FONTS.wide)).toEqual(before);
}, 120_000);

it("JavaScript が無くても、発言のさがし方は読めて、動かない検索欄は出ない", async () => {
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    await page.setContent(`<style>${css}</style>${markup}`);
    await page.locator(".speech-guide summary").click();
    expect(await page.getByRole("link", { name: "国会会議録検索システム" }).isVisible()).toBe(true);
    expect(await page.locator("input[type=search]").isVisible()).toBe(false);
  } finally {
    await page.close();
  }
}, 120_000);
