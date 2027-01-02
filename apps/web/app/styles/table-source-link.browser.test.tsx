import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { markupInRouter } from "../test-tools/render-in-router";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { billReferralView } from "../lib/bill-referral";
import type { BillEntry, LocalVoteEntry, MemberDetail, VoteEntry } from "../lib/data-contract";
import { BillTable, LocalVoteTable, VoteTable } from "../routes/member";
import localMember from "../test-fixtures/assemblies/member-local-tottori.json";
import member from "../test-fixtures/member.json";

/**
 * 表の「出典」のリンクが、長い件名に押されて 1 文字ずつ縦に折れないこと。
 * jsdom は幅を解かないので、Chromium に本番の部品と CSS の全部を当てて行数を数える。
 * 横スクロールするかは字の幅で決まるので、フォントも本番と同じもの（public/fonts）を読ませる。
 */
const app = join(__dirname, "..");
const css = (readdirSync(app, { recursive: true }) as string[])
  .filter((f) => f.endsWith(".css"))
  .sort((a, b) => Number(b.endsWith("tokens.css")) - Number(a.endsWith("tokens.css")) || a.localeCompare(b)) // root.tsx が最初に読む
  .map((f) => readFileSync(join(app, f), "utf8"))
  .join("\n");

const LONG = "地域の公共交通の維持及び活性化に関する法律及び租税特別措置法の一部を改正する等の法律案";
const bill: BillEntry = {
  kind: "bill", session: 221, date: "2026-07-16", billId: "221-衆法-1", title: LONG, role: "提出者",
  submitterText: "古川 元久君外五名", status: "衆議院で閉会中審査",
  referral: { shugiin: { committee: "地域活性化・こども政策・デジタル社会形成に関する特別", date: "2026-07-17" } },
  sourceUrl: "https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/1DE1582.htm",
};
const votes = (member as MemberDetail).timeline.filter((e): e is VoteEntry => e.kind === "vote").map((v) => ({ ...v, title: LONG }));
const localVotes = (localMember as unknown as MemberDetail).timeline
  .filter((e): e is LocalVoteEntry => e.kind === "localVote")
  // 折り返せない「2027年度」と、いちばん広い判（鳥取の「趣旨採択」）。375px で余白を詰めないと、この表が横スクロールする
  .map((v) => ({ ...v, title: "教職員定数改善を図るための、2027年度政府予算に係る意見書採択について", vote: { raw: "趣旨採択", legend: "趣旨採択" } }));

const markup = markupInRouter(
  <main className="member">
    <BillTable bills={[bill]} view={billReferralView([bill])} />
    <VoteTable votes={votes} />
    <LocalVoteTable votes={localVotes} />
  </main>,
);

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

async function measure(width: number) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    await page.route("http://site.test/**", (route) => {
      const { pathname } = new URL(route.request().url());
      return pathname === "/"
        ? route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><link rel="stylesheet" href="/fonts/fonts.css"><style>\n${css}\n</style>\n${markup}` })
        : route.fulfill({ path: join(app, "..", "public", pathname) });
    });
    await page.goto("http://site.test/", { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    return await page.evaluate(() => ({
      lines: [...document.querySelectorAll('table a[href^="http"]')].filter((a) => a.checkVisibility()).map((a) => a.getClientRects().length),
      font: document.fonts.check('13px "BIZ UDPGothic"', "議案情報"),
      scrolling: [...document.querySelectorAll(".member-table-wrap")].filter((w) => w.scrollWidth > w.clientWidth).length,
    }));
  } finally {
    await page.close();
  }
}

describe("表の出典のリンクは 1 行で出る", () => {
  for (const width of [1280, 1024, 768, 375]) {
    it(`${width}px: どのリンクも 1 行で、横スクロールする表が無い`, async () => {
      const { lines, font, scrolling } = await measure(width);
      expect(font).toBe(true);
      expect(lines).toHaveLength(1 + votes.length + localVotes.length);
      expect(votes.length * localVotes.length).toBeGreaterThan(0);
      expect(lines.filter((n) => n !== 1)).toEqual([]);
      expect(scrolling).toBe(0);
    }, 60_000);
  }
});
