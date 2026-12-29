/**
 * sitemap.xml / robots.txt text generation. Pure; scripts/sitemap.ts does the I/O.
 * With no origin the <loc> values are site-relative paths: not spec-compliant, but the
 * build keeps working and the smoke test can still verify every entry exists.
 */
import { canonicalUrl, isStagingOrigin } from "./seo";

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function unescapeXml(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

export interface SitemapOptions {
  /** normalized origin ("" → relative) */
  origin: string;
  /** ISO datetime per path; null → no <lastmod> */
  lastmod: (path: string) => string | null;
}

/** Hand-written pages: no record on them changes when data is fetched. */
const UNDATED_PATHS: ReadonlySet<string> = new Set(["/about", "/terms", "/privacy"]);

/**
 * When the records on a page were fetched. The Diet is refetched daily and each local assembly on its own
 * schedule, so one shared date would claim daily changes on about 11,000 local pages that did not change.
 */
export function pageLastmod(dietFetchedAt: string | null, localFetchedAt: ReadonlyMap<string, string>): (path: string) => string | null {
  return (path) => {
    if (UNDATED_PATHS.has(path)) return null;
    const prefecture = path.match(/^\/(?:assemblies\/pref-|members\/p_)(\d{2})/)?.[1];
    return prefecture ? (localFetchedAt.get(`pref-${prefecture}`) ?? null) : dietFetchedAt;
  };
}

export function buildSitemap(paths: string[], { origin, lastmod }: SitemapOptions): string {
  const urls = paths.map((p) => {
    const day = lastmod(p)?.slice(0, 10);
    const loc = `<loc>${escapeXml(encodeURI(canonicalUrl(origin, p)))}</loc>`;
    return `  <url>${loc}${day ? `<lastmod>${day}</lastmod>` : ""}</url>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

export function buildRobots(origin: string): string {
  // staging.giinrecord.jp (#939): nothing is crawlable, and no sitemap is advertised.
  if (isStagingOrigin(origin)) return "User-agent: *\nDisallow: /\n";
  // /compare (#104) is query-driven, served from the SPA fallback and meta noindex; keep crawlers off it here too.
  const base = "User-agent: *\nAllow: /\nDisallow: /compare\n";
  return origin ? `${base}\nSitemap: ${origin}/sitemap.xml\n` : base;
}

/** Every <loc> in document order (used by the smoke test). */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => unescapeXml(m[1] ?? ""));
}
