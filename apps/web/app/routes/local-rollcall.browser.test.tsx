import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { chromium } from "playwright";
import { expect, it } from "vitest";
import type { LocalRollCall } from "../lib/data-contract";
import rollCall from "../test-fixtures/assemblies/data/assemblies/pref-31/rollcalls/2026-06/pref-31-2026-06-20260629-知事提案-第10号.json";
import { reachableFrom } from "../test-tools/value-imports";
import { LocalRollCallPage } from "./local-rollcall";

/** ルートのファイルから import で届く CSS だけ。全部の CSS を当てると、よそのページの CSS に頼った書き方に気づけない。 */
function cssLoadedBy(route: string): string {
  const files = reachableFrom([join(__dirname, "../root.tsx"), join(__dirname, route)]).map((r) => r.file);
  return files.filter((f) => f.endsWith(".css")).map((f) => readFileSync(f, "utf8")).join("\n");
}

it("県議会の採決に直接着いても、判に枠と色が付き、記号の幅が違っても氏名の頭がそろう", async () => {
  const markup = renderToStaticMarkup(
    <MemoryRouter>
      <LocalRollCallPage rollCall={rollCall as unknown as LocalRollCall} assembly={undefined} meta={null} />
    </MemoryRouter>,
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 667 } });
    await page.setContent(`<!doctype html><style>${cssLoadedBy("local-rollcall.tsx")}</style>${markup}`);
    const stamps = await page.locator(".rollcall-vote [role=img]").evaluateAll((els) =>
      els.map((e) => ({ right: Math.round(e.getBoundingClientRect().right), border: getComputedStyle(e).borderTopStyle, bg: getComputedStyle(e).backgroundColor })),
    );
    expect(stamps.map((s) => s.border)).toEqual(["solid", "solid", "solid", "dashed"]);
    expect(new Set(stamps.map((s) => s.right)).size).toBe(1);
    expect(stamps[0]!.bg).not.toBe(stamps[1]!.bg);
  } finally {
    await browser.close();
  }
}, 120_000);
