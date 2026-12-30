/**
 * <title>, description, canonical and OGP for every route's `meta()`.
 *
 * Vite inlines `import.meta.env.SITE_ORIGIN` at build time (vite.config.ts `envPrefix`).
 * Unset, every URL is site-relative, so a build without a domain still works.
 */

export const SITE_NAME = "議員レコード";

/** Rasterized at build time from brand/og-image.svg (scripts/brand-assets.ts, #129). */
export const OG_IMAGE_PATH = "/og-image.png";
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const;

export function normalizeOrigin(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\/+$/, "");
}

export function siteOrigin(): string {
  return normalizeOrigin(import.meta.env.SITE_ORIGIN);
}

/**
 * #939: a `staging.` host must never be indexed. scripts/sitemap.ts writes a Disallow-all
 * robots.txt from this and root.tsx adds the noindex meta.
 */
export function isStagingOrigin(raw: string | undefined): boolean {
  try {
    return new URL(normalizeOrigin(raw)).hostname.startsWith("staging.");
  } catch {
    return false;
  }
}

export function robotsMeta(raw: string | undefined): { name: "robots"; content: string } | null {
  return isStagingOrigin(raw) ? { name: "robots", content: "noindex, nofollow" } : null;
}

/** `/members/m_1/?q=x` → `{origin}/members/m_1`; `/` stays `/`. */
export function canonicalUrl(origin: string, pathname: string): string {
  const path = pathname.split(/[?#]/, 1)[0] ?? "/";
  return `${origin}${path.replace(/\/+$/, "") || "/"}`;
}

export interface SeoInput {
  /** Without the site name. */
  title?: string;
  description: string;
  pathname: string;
  /** "article" for a single record page. */
  type?: "website" | "article";
  /** 表紙の右上に出している親ページへのリンクと、このページの見出し。検索結果の URL の代わりに出る（パンくず）。 */
  breadcrumb?: { parent: { name: string; pathname: string }; name: string };
  origin?: string;
}

export function seoMeta({ title, description, pathname, type = "website", breadcrumb, origin = siteOrigin() }: SeoInput) {
  const fullTitle = title ? `${title} ・ ${SITE_NAME}` : SITE_NAME;
  const url = canonicalUrl(origin, pathname);
  return [
    { title: fullTitle },
    { name: "description", content: description },
    { tagName: "link", rel: "canonical", href: url },
    { property: "og:title", content: fullTitle },
    { property: "og:description", content: description },
    { property: "og:type", content: type },
    { property: "og:url", content: url },
    { property: "og:site_name", content: SITE_NAME },
    { property: "og:image", content: `${origin}${OG_IMAGE_PATH}` },
    { property: "og:image:width", content: String(OG_IMAGE_SIZE.width) },
    { property: "og:image:height", content: String(OG_IMAGE_SIZE.height) },
    { name: "twitter:card", content: "summary_large_image" },
    ...(breadcrumb ? [breadcrumbJsonLd(breadcrumb, origin)] : []),
  ];
}

/** 最後の項目（このページ）に URL は要らない: https://developers.google.com/search/docs/appearance/structured-data/breadcrumb */
function breadcrumbJsonLd({ parent, name }: NonNullable<SeoInput["breadcrumb"]>, origin: string) {
  return {
    "script:ld+json": {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: parent.name, item: canonicalUrl(origin, parent.pathname) },
        { "@type": "ListItem", position: 2, name },
      ],
    },
  };
}

/** トップページだけに置く: https://developers.google.com/search/docs/appearance/site-names */
export function siteNameJsonLd(origin = siteOrigin()) {
  return { "script:ld+json": { "@context": "https://schema.org", "@type": "WebSite", name: SITE_NAME, url: canonicalUrl(origin, "/") } };
}

/**
 * #239: on a query-dependent page (`/members?assembly=…`) the prerendered HTML has the
 * query-less meta. React hydrates `<head>` by appending its own `<meta>` rather than rewriting
 * the prerendered one, so `description` and `og:*` appear twice, stale first and correct last.
 * `<title>` is not affected. Returns every duplicate but the last, in document order.
 * Kept DOM-free so it can be tested.
 */
export function staleHeadTags<T>(tags: readonly T[], identity: (tag: T) => string | null): T[] {
  const lastOf = new Map<string, T>();
  for (const tag of tags) {
    const key = identity(tag);
    if (key !== null) lastOf.set(key, tag);
  }
  const keep = new Set(lastOf.values());
  return tags.filter((tag) => identity(tag) !== null && !keep.has(tag));
}

/** `name:description` / `property:og:url`; null for tags without either attribute. */
export function metaIdentity(el: { getAttribute(name: string): string | null }): string | null {
  const name = el.getAttribute("name");
  if (name) return `name:${name}`;
  const property = el.getAttribute("property");
  return property ? `property:${property}` : null;
}
