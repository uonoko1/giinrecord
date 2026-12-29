/**
 * sitemap.xml / robots.txt 生成の仕様（純粋関数）。
 */
import { describe, expect, it } from "vitest";
import { buildRobots, buildSitemap, pageLastmod, sitemapLocs } from "./sitemap";

describe("buildSitemap", () => {
  it("全パスを <url> にし、lastmod はページごとの日付", () => {
    const xml = buildSitemap(["/", "/members/m_1"], { origin: "https://example.test", lastmod: (p) => (p === "/" ? "2026-08-22T13:49:50.028Z" : "2026-08-20T01:00:00.000Z") });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain("<url><loc>https://example.test/</loc><lastmod>2026-08-22</lastmod></url>");
    expect(xml).toContain("<url><loc>https://example.test/members/m_1</loc><lastmod>2026-08-20</lastmod></url>");
    expect(xml.trimEnd().endsWith("</urlset>")).toBe(true);
  });
  it("origin が無ければ相対パス、lastmod が無ければ省略", () => {
    const xml = buildSitemap(["/about"], { origin: "", lastmod: () => null });
    expect(xml).toContain("<url><loc>/about</loc></url>");
    expect(xml).not.toContain("<lastmod>");
  });
  it("XML の特殊文字はエスケープする", () => {
    expect(buildSitemap(["/a&b"], { origin: "", lastmod: () => null })).toContain("<loc>/a&amp;b</loc>");
  });
});

describe("採決の URL の綴り", () => {
  it("日本語の id は canonical と同じ綴り（パーセント表記）で書く", () => {
    const id = "pref-05-2026-05-14-20260514-知事提出議案（１１月）第98号";
    const [loc] = sitemapLocs(buildSitemap([`/assemblies/pref-05/rollcalls/${id}`], { origin: "https://example.test", lastmod: () => null }));
    expect(loc).toBe(`https://example.test/assemblies/pref-05/rollcalls/${encodeURIComponent(id)}`);
  });
});

describe("pageLastmod", () => {
  const lastmod = pageLastmod("2026-12-29T21:00:00Z", new Map([["pref-05", "2026-12-28T01:00:00Z"]]));
  it.each([
    ["/", "2026-12-29T21:00:00Z"],
    ["/members/m_013036", "2026-12-29T21:00:00Z"],
    ["/rollcalls/221/221-0724-v007", "2026-12-29T21:00:00Z"],
    ["/assemblies/pref-05", "2026-12-28T01:00:00Z"],
    ["/assemblies/pref-05/rollcalls/pref-05-x-第1号", "2026-12-28T01:00:00Z"],
    ["/members/p_05_123", "2026-12-28T01:00:00Z"],
  ])("%s は、その記録を取得した日時", (path, expected) => {
    expect(lastmod(path)).toBe(expected);
  });
  it.each(["/about", "/terms", "/privacy", "/assemblies/pref-99"])("%s は取得日時が無いので書かない", (path) => {
    expect(lastmod(path)).toBeNull();
  });
});

describe("buildRobots", () => {
  // /compare（#104）はクエリ依存で SPA fallback から描くので、meta noindex に加えて robots でも除外する

  it("origin があれば Sitemap 行を付ける", () => {
    expect(buildRobots("https://example.test")).toBe("User-agent: *\nAllow: /\nDisallow: /compare\n\nSitemap: https://example.test/sitemap.xml\n");
  });
  it("origin が無ければ Sitemap 行は出さない（相対 URL は仕様違反）", () => {
    expect(buildRobots("")).toBe("User-agent: *\nAllow: /\nDisallow: /compare\n");
  });
  it("staging origin では全面 Disallow で、Sitemap 行も出さない（#939）", () => {
    expect(buildRobots("https://staging.giinrecord.jp")).toBe("User-agent: *\nDisallow: /\n");
  });
});

describe("sitemapLocs", () => {
  it("<loc> を順に取り出し、エスケープを戻す", () => {
    const xml = buildSitemap(["/", "/a&b"], { origin: "https://example.test", lastmod: () => null });
    expect(sitemapLocs(xml)).toEqual(["https://example.test/", "https://example.test/a&b"]);
  });
  it("sitemap で無ければ空", () => {
    expect(sitemapLocs("")).toEqual([]);
  });
});
