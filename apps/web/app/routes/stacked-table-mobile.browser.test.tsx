import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Assembly } from "@seiji-kiroku/shared";
import { VOTE_DISCLOSURE } from "../lib/assemblies";
import type { LocalRollCallSummary } from "../lib/data-contract";
import localMembers from "../test-fixtures/assemblies/members-index.json";
import type { MemberSummary } from "../lib/dataset";
import { dataset } from "../test-fixtures/dataset";
import Assemblies from "./assemblies";
import { AssemblyPage } from "./assembly";
import { LocalRollCallsPage } from "./local-rollcalls";

/** jsdom は `@media` も幅も解かないので、本番の markup と CSS を Chromium に当てて測る。 */
const app = join(__dirname, "..");
const css = readdirSync(app, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".css"))
  .sort()
  .map((f) => readFileSync(join(app, f), "utf8"))
  .join("\n");

const assembly: Assembly = { id: "pref-31", kind: "prefectural", name: "鳥取県議会", prefCode: "31", sourceUrl: "https://www.pref.tottori.lg.jp/gikai/" };
const rollCall = (n: number, title: string): LocalRollCallSummary => ({
  id: `pref-31-${n}`,
  assemblyId: "pref-31",
  sessionId: "2026-09",
  sessionLabel: "令和8年9月定例会（第401回）",
  date: "2026-10-02",
  title,
  kind: "知事提出議案",
  number: `第${n}号`,
  result: "原案可決",
  sourceUrl: "https://www.pref.tottori.lg.jp/a.pdf",
  page: 1,
});
const TITLES = ["公共施設における木材の利用の促進に関する条例の一部を改正する条例", "損害賠償に係る和解について"];
const LONG_DISTRICT = "奈半利町・田野町・安田町・北川村・馬路村";

const inRouter = (page: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{page}</MemoryRouter>);
const rollCalls = inRouter(<LocalRollCallsPage assembly={assembly} rollCalls={TITLES.map((t, i) => rollCall(i + 1, t))} />);
const disclosure = inRouter(<Assemblies data={dataset} />);
const members = inRouter(
  <AssemblyPage id="pref-31" allMembers={(localMembers as MemberSummary[]).map((m) => ({ ...m, assemblyId: assembly.id, district: LONG_DISTRICT }))} data={{ ...dataset, assemblies: [assembly] }} sessions={new Map()} />,
);

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

async function open<T>(markup: string, width: number, run: (page: Page) => Promise<T>): Promise<T> {
  const page = await browser.newPage({ viewport: { width, height: 667 } });
  try {
    await page.setContent(`<!doctype html><style>${css}</style>${markup}`);
    return await run(page);
  } finally {
    await page.close();
  }
}

/** セルの幅が文字の何字ぶんか */
const cellEms = (page: Page, selector: string) =>
  page.locator(selector).evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().width / Number.parseFloat(getComputedStyle(c).fontSize)));

describe("スマホ幅では、列の多い表の 1 行を 1 かたまりに積む", () => {
  for (const width of [320, 375, 390]) {
    it(`${width}px: 表決の一覧の議案名は幅いっぱい、会期は 1 行に出る`, async () => {
      const { title, sessionLines, over } = await open(rollCalls, width, async (page) => ({
        title: await cellEms(page, "tbody td:nth-child(2)"),
        sessionLines: await page.locator("tbody td:nth-child(3)").evaluateAll((cells) => cells.map((c) => Math.round(c.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(c).lineHeight)))),
        over: await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      }));
      expect(Math.min(...title)).toBeGreaterThan(20);
      expect(sessionLines).toEqual([1, 1]);
      expect(over).toBe(0);
    });

    it(`${width}px: 公開状況の表は備考まで横スクロールなしで出る`, async () => {
      const { note, scroll } = await open(disclosure, width, async (page) => ({
        note: await cellEms(page, ".assemblies-note"),
        scroll: await page.locator(".assemblies-table-wrap").evaluateAll((w) => w.map((e) => e.scrollWidth - e.clientWidth)),
      }));
      expect(note).toHaveLength(VOTE_DISCLOSURE.rows.length);
      expect(Math.min(...note)).toBeGreaterThan(20);
      expect(scroll).toEqual([0, 0]);
    });

    it(`${width}px: 会派と選挙区が長くても、議員の氏名は 1 行に出る`, async () => {
      const lines = await open(members, width, (page) =>
        page.locator(".assembly-member__name").evaluateAll((names) => names.map((n) => Math.round(n.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(n).fontSize)))),
      );
      expect(lines).toEqual([1, 1, 1]);
    });
  }

  it("積んでも、絞り込みで隠した行は出ない", async () => {
    const visible = await open(rollCalls, 375, async (page) => {
      await page.locator("tbody tr").first().evaluate((tr) => tr.setAttribute("hidden", ""));
      return page.locator("tbody tr").evaluateAll((rows) => rows.map((r) => r.checkVisibility()));
    });
    expect(visible).toEqual([false, true]);
  });

  it("積んでも、表・行・見出しとセルの対応が読み上げに残る", async () => {
    const tree = await open(rollCalls, 375, (page) => page.locator("table").ariaSnapshot());
    for (const header of ["議決日", "議案", "会期", "結果", "出典"]) expect(tree).toContain(`columnheader "${header}"`);
    expect(tree).toContain('cell "令和8年9月定例会（第401回）"');
    expect((await open(disclosure, 375, (page) => page.locator("table").first().ariaSnapshot())).match(/rowheader/g)).toHaveLength(47);
  });

  /** Chromium は display を変えても表の役割を残すので、上の検査では role の書き忘れに気づけない */
  it("display を変える表の部品は、すべて role を自分で持つ", async () => {
    for (const markup of [rollCalls, disclosure]) {
      const missing = await open(markup, 375, (page) => page.locator(".table-stack, .table-stack :is(thead, tbody, tr, th, td)").evaluateAll((parts) => parts.filter((e) => !e.hasAttribute("role")).map((e) => e.tagName)));
      expect(missing).toEqual([]);
    }
  });

  it("PC 幅では今までどおりの表", async () => {
    const display = await open(rollCalls, 1280, (page) => page.locator("tbody tr").first().evaluate((tr) => [getComputedStyle(tr).display, getComputedStyle(tr.children[0]!).display]));
    expect(display).toEqual(["table-row", "table-cell"]);
  });
});
