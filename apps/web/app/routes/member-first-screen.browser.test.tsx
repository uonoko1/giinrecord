import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MemberDetail, RollCall } from "../lib/data-contract";
import localMember from "../test-fixtures/assemblies/member-local-tottori.json";
import sangiin from "../test-fixtures/member.json";
import shugiin from "../test-fixtures/member-shugiin.json";
import meta from "../test-fixtures/meta";
import rollcall from "../test-fixtures/rollcall.json";
import type { MemberNomination } from "../lib/nominations";
import { SEARCH_FROM } from "../lib/record-search";
import { MemberPage } from "./member";
import { RollCallPage } from "./rollcall";
import { markupInRouter } from "../test-tools/render-in-router";

/**
 * jsdom は `@media` も幅も解かないので、本番の markup と CSS を Chromium に当てて測る。
 * 本番の書体は `line-height: normal` が 1.0。ここには書体を当てないので、同じ値を根元に書く。
 */
const app = join(__dirname, "..");
const css = readdirSync(app, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".css"))
  .sort()
  .map((f) => readFileSync(join(app, f), "utf8"))
  .join("\n");

const member = (detail: unknown) => markupInRouter(<MemberPage detail={detail as MemberDetail} meta={meta} speechCount={19} />);
const pages = {
  衆院議員: member(shugiin),
  参院議員: member(sangiin),
  地方議員: member(localMember),
  採決: renderToStaticMarkup(
    <MemoryRouter>
      <RollCallPage rollCall={rollcall as unknown as RollCall} districts={[]} outcome={{}} meta={meta} />
    </MemoryRouter>,
  ),
};

/** 件名の検索欄が出る件数にした、3 種類の議員。国会議員は、ほぼ全員の「すべて」が指名の投票から始まる（参議院は 4 回分で畳む） */
const nomination: MemberNomination = { id: "221-0218-s001", house: "shugiin", session: 221, date: "2026-02-18", title: "内閣総理大臣の指名", ballot: "見本太郎", sourceUrl: "https://kokkai.ndl.go.jp/" };
const NOMINATIONS: Record<string, MemberNomination[]> = { 衆院議員: [nomination], 参院議員: [1, 2, 3, 4].map((n) => ({ ...nomination, id: `221-0218-v00${n}` })), 地方議員: [] };
const searchable = Object.fromEntries(
  Object.entries({ 衆院議員: shugiin, 参院議員: sangiin, 地方議員: localMember }).map(([name, detail]) => [
    name,
    markupInRouter(<MemberPage nominations={NOMINATIONS[name]} meta={meta} speechCount={19} detail={{ ...(detail as unknown as MemberDetail), ...(detail === shugiin && { terms: [{ ...shugiin.terms[0], district: "（比）北陸信越", group: "自由民主党・無所属の会" }] as MemberDetail["terms"] }), timeline: Array.from({ length: SEARCH_FROM + 1 }, () => detail.timeline.find((e) => "title" in e)) } as MemberDetail} />),
  ]),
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
    await page.setContent(`<!doctype html><style>html { line-height: 1; } ${css}</style>${markup}`);
    return await run(page);
  } finally {
    await page.close();
  }
}

/** 縦に並ぶ要素どうしの間隔（px） */
const gaps = (page: Page, selectors: string[]) =>
  page.evaluate((s) => {
    const boxes = s.map((q) => document.querySelector(q)!.getBoundingClientRect());
    return boxes.slice(1).map((b, i) => Math.round(b.top - boxes[i]!.bottom));
  }, selectors);

describe("表紙の文字が重ならない", () => {
  for (const width of [375, 1280]) {
    for (const name of ["衆院議員", "参院議員", "地方議員"] as const) {
      it(`${width}px: ${name}の戻るリンク・ふりがな・氏名・所属の間が空いている`, async () => {
        const [kana, , affil] = await open(pages[name], width, (page) => gaps(page, [".member-cover-top", ".member-kana", ".member-name", ".member-affil"]));
        expect(kana).toBeGreaterThanOrEqual(10);
        expect(affil).toBeGreaterThanOrEqual(8);
      });
    }

    it(`${width}px: 採決の戻るリンクと日付、件名と票数の間が空いている`, async () => {
      const [date, , tally] = await open(pages.採決, width, (page) => gaps(page, [".rollcall-cover-top", ".rollcall-date", ".rollcall-title", ".rollcall-tally"]));
      expect(date).toBeGreaterThanOrEqual(10);
      expect(tally).toBeGreaterThanOrEqual(10);
    });
  }
});

describe("スマホの最初の画面", () => {
  for (const width of [320, 375]) {
    for (const [name, markup] of Object.entries(pages)) {
      it(`${width}px: ${name}のページが横にはみ出さない`, async () => {
        expect(await open(markup, width, (page) => page.evaluate(() => document.documentElement.scrollWidth))).toBe(width);
      });
    }
  }

  for (const width of [320, 375]) {
    for (const name of ["衆院議員", "参院議員", "地方議員"] as const) {
      it(`${width}px: ${name}のタブが、横に隠れずに全部見える`, async () => {
        const hidden = await open(pages[name], width, (page) =>
          page.evaluate((w) => [...document.querySelectorAll(".member-tab")].filter((t) => t.getBoundingClientRect().left < 0 || t.getBoundingClientRect().right > w).map((t) => t.textContent), width),
        );
        expect(hidden).toEqual([]);
      });
    }
  }

  for (const width of [320, 360, 375]) {
    it(`${width}px: 件数に決議案の内訳が付いても、数は名前の上に横一列で並び、折り返すのは 320px の「質問主意書」だけ`, async () => {
      const bill = { kind: "bill", session: 221, date: "2026-03-12", title: "解任決議案", sourceUrl: "https://www.shugiin.go.jp/" };
      const vote = { kind: "vote", date: "2026-03-13", session: 221, rollCallId: "221-0313-h002", title: "予算", value: "反対", result: "可決", sourceUrl: "https://kokkai.ndl.go.jp/" };
      const markup = markupInRouter(<MemberPage meta={meta} speechCount={1234} detail={{ ...shugiin, timeline: [vote, { ...bill, billId: "221-決議-1", role: "提出者" }, { ...bill, billId: "221-衆法-2", role: "賛成者" }] } as unknown as MemberDetail} />);
      const cells = await open(markup, width, (page) =>
        page.evaluate(() => [...document.querySelectorAll(".member-count")].map((c) => {
          const [name, n, part] = [c.querySelector("dt")!, ...c.querySelectorAll("dd")].map((e) => e!.getBoundingClientRect());
          return { name: c.querySelector("dt")!.textContent, top: Math.round(n!.top), inOrder: n!.bottom <= name!.top && (!part || name!.bottom <= part.top), lines: Math.round(name!.height / 11), right: c.getBoundingClientRect().right };
        })),
      );
      expect(cells.map((c) => c.name)).toEqual(["記名採決", "提出法案", "賛同法案", "質問主意書", "発言"]);
      expect(new Set(cells.map((c) => c.top)).size).toBe(1);
      expect(cells.every((c) => c.inOrder)).toBe(true);
      expect(cells.filter((c) => c.lines > 1).map((c) => c.name)).toEqual(width === 320 ? ["質問主意書"] : []);
      expect(Math.max(...cells.map((c) => c.right))).toBeLessThanOrEqual(width - 20);
    });
  }

  it("衆院議員のページでも、最初の記録の件名が見える", async () => {
    const bottom = await open(pages.衆院議員, 375, (page) => page.locator(".member-row-title").first().evaluate((e) => e.getBoundingClientRect().bottom));
    expect(bottom).toBeLessThan(667);
  });

  it.each(Object.entries(searchable))("%sに件名の検索欄が出ても、最初に見える記録の件名が最初の画面に入り、横にはみ出さない", async (_, markup) => {
    const [field, bottom, width] = await open(markup, 375, (page) =>
      page.evaluate(() => [
        document.querySelectorAll("input[type=search]").length,
        [...document.querySelectorAll(".member-row-title")].find((e) => e.checkVisibility())!.getBoundingClientRect().bottom,
        document.documentElement.scrollWidth,
      ]),
    );
    expect(field).toBe(1);
    // 書体を当てないこの画面は、本番より 50px ほど上に出る（2027-01 に衆議院の全員で測った差）
    expect(bottom).toBeLessThan(667 - 50);
    expect(width).toBe(375);
  });

  it("参院議員は、何回分もの指名の下にある最新の採決が、件名まで最初の画面に入る。畳んだ行は国会ごとの行と同じ高さ", async () => {
    const [bottom, ...heads] = await open(searchable.参院議員!, 375, (page) =>
      page.evaluate(() => [document.querySelector(".member-timeline .member-row-title")!.getBoundingClientRect().bottom, ...[...document.querySelectorAll(".member-session-head")].map((h) => Math.round(h.getBoundingClientRect().height))]),
    );
    expect(bottom).toBeLessThan(667 - 50);
    expect(heads.length).toBeGreaterThan(1);
    expect(new Set(heads).size).toBe(1);
  });

  it("衆院議員は、会派の態度の下に沈む最新の採決が、賛否と件名まで最初の画面に入る", async () => {
    const stances = Array.from({ length: SEARCH_FROM + 1 }, () => shugiin.timeline.find((e) => e.kind === "stance"));
    const vote = { kind: "vote", date: "2026-03-13", session: 221, rollCallId: "221-0313-h002", title: "令和八年度一般会計予算外二案", value: "反対", result: "可決（賛成 350・反対 109）", sourceUrl: "https://kokkai.ndl.go.jp/" };
    const markup = markupInRouter(<MemberPage nominations={NOMINATIONS.衆院議員} meta={meta} speechCount={19} detail={{ ...shugiin, timeline: [...stances, vote] } as unknown as MemberDetail} />);
    const [row, bottom] = await open(markup, 375, (page) =>
      page.evaluate(() => { const r = [...document.querySelectorAll(".member-row")].find((e) => e.checkVisibility())!; return [r.textContent, r.querySelector(".member-row-title")!.getBoundingClientRect().bottom] as const; }),
    );
    expect(row).toMatch(/^反対令和八年度一般会計予算外二案/);
    expect(bottom).toBeLessThan(667 - 50);
  });

  it("JavaScript が無いと動かない検索欄を、その環境では出さない", async () => {
    const page = await browser.newPage({ javaScriptEnabled: false });
    await page.setContent(`<!doctype html><style>${css}</style>${searchable.参院議員}`);
    expect(await page.locator("input[type=search]").isVisible()).toBe(false);
    expect(await page.locator(".member-timeline .member-row-title").first().isVisible()).toBe(true);
    await page.close();
  });

  it("「すべて」を同じ段に置いても、本人の記録の見出しは本人のタブの上だけに付く", async () => {
    const [heading, all, own] = await open(pages.衆院議員, 375, (page) =>
      page.evaluate(() => ["#tabcat-self", "#tab-all", "#tab-bill"].map((q) => document.querySelector(q)!.getBoundingClientRect().toJSON() as DOMRect)),
    );
    expect(Math.abs(all!.top - own!.top)).toBeLessThanOrEqual(1);
    expect(heading!.bottom).toBeLessThanOrEqual(own!.top);
    expect(heading!.left).toBeGreaterThanOrEqual(all!.right);
  });
});
