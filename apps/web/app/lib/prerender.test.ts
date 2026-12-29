// @vitest-environment node
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildPrerenderPaths, NOT_FOUND_PRERENDER_PATH, prerenderPaths } from "./prerender";

const fixtures = fileURLToPath(new URL("../test-fixtures/data", import.meta.url));
const missing = fileURLToPath(new URL("../test-fixtures/does-not-exist", import.meta.url));
const assemblyFixtures = fileURLToPath(new URL("../test-fixtures/assemblies/data", import.meta.url));

describe("prerenderPaths", () => {
  it("静的ページ・全議員・全採決を列挙する", async () => {
    const paths = await prerenderPaths(fixtures);
    expect(paths.slice(0, 5)).toEqual(["/", "/about", "/coverage", "/terms", "/privacy"]);
    expect(paths).toContain("/members/m_000123");
    expect(paths).toContain("/rollcalls");
    expect(paths).toContain("/rollcalls/221");
    expect(paths).toContain("/rollcalls/221/221-0724-v007");
    expect(paths).toContain("/assemblies");
    expect(paths).toContain("/assemblies/diet-sangiin");
    expect(new Set(paths).size).toBe(paths.length);
  });
  it("data/ が無ければ静的ページだけ返して落ちない", async () => {
    // /members は #7 以降、データが無くても常に生成する（空の一覧を表示）
    // /assemblies と国会の2議会は #158 以降、assemblies/index.json が無くても生成する（ページ側の fallback と同じ）
    expect(await prerenderPaths(missing)).toEqual(["/", "/about", "/coverage", "/terms", "/privacy", "/members", "/assemblies", "/assemblies/diet-sangiin", "/assemblies/diet-shugiin"]);
  });

  // #791: 地方議会の採決。国会の /rollcalls/{回次}/{id} とは別の URL 空間に置く。
  it("地方議会の採決一覧と採決1件も列挙する（国会側の列挙は変えない）", async () => {
    const paths = await prerenderPaths(assemblyFixtures);
    expect(paths).toContain("/assemblies/pref-31/rollcalls");
    expect(paths).toContain("/assemblies/pref-31/rollcalls/pref-31-2026-06-20260629-知事提案-第10号");
    expect(paths.filter((p) => p.startsWith("/assemblies/pref-31/rollcalls/"))).toHaveLength(3);
    // rollcalls/index.json の無い議会（宮城）には一覧を作らない（0 件の一覧を出さない。#757）
    expect(paths.some((p) => p.startsWith("/assemblies/pref-04/rollcalls"))).toBe(false);
    expect(new Set(paths).size).toBe(paths.length);
  });
  it("地方の採決が 1 件も無いデータでは、地方の採決パスを 1 つも足さない", async () => {
    expect((await prerenderPaths(fixtures)).some((p) => /^\/assemblies\/[^/]+\/rollcalls/.test(p))).toBe(false);
  });

  // #610: sitemap.ts / robots.ts はこの関数（prerenderPaths）をそのまま使う。not-found（noindex）が
  // ここに混ざると sitemap に載ってしまい、#325 の「存在しない URL を検索結果に出さない」を破る。
  it("NOT_FOUND_PRERENDER_PATH は含まない（sitemap に出さないため）", async () => {
    expect(await prerenderPaths(fixtures)).not.toContain(NOT_FOUND_PRERENDER_PATH);
    expect(await prerenderPaths(missing)).not.toContain(NOT_FOUND_PRERENDER_PATH);
  });
});

describe("buildPrerenderPaths — react-router.config.ts が実際に prerender する一覧（#610）", () => {
  // 値そのものを固定する（#504「名前を固定した は 値を固定した ではない」）。
  // deploy/nginx/site.conf の error_page は `/__not-found/index.html` を直接パスとして参照するので、
  // ここが別の文字列に変わると nginx 側と食い違い、404 の本文が壊れる。
  it("実際のパスは /__not-found（routes.ts の catch-all にマッチし、他の実在ルートと衝突しない）", () => {
    expect(NOT_FOUND_PRERENDER_PATH).toBe("/__not-found");
  });

  it("prerenderPaths に加えて NOT_FOUND_PRERENDER_PATH を足す", async () => {
    const paths = await buildPrerenderPaths(fixtures);
    expect(paths).toContain("/__not-found");
    expect(paths.filter((p) => p === NOT_FOUND_PRERENDER_PATH)).toHaveLength(1);
    // 中身は prerenderPaths と同じ（末尾に 1 件足すだけ）
    expect(paths.slice(0, -1)).toEqual(await prerenderPaths(fixtures));
  });

  it("id が変わった採決は前の URL も prerender するが、sitemap の列挙（prerenderPaths）には入れない（#1024）", async () => {
    const data = fileURLToPath(new URL("../../../../data", import.meta.url));
    const former = "/assemblies/pref-02/rollcalls/pref-02-2025-09-20251006-員派";
    expect(await buildPrerenderPaths(data)).toContain(former);
    expect(await prerenderPaths(data)).not.toContain(former);
  });
});
