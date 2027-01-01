/**
 * URL-mode smoke (Issue #85): checks the *served* site (the nginx container behind `docker compose up`),
 * not the build directory. scripts/smoke.ts does the fetching. The expected headers are the ones
 * deploy/nginx/site.conf sends; packages/etl/test/deploy-docker.test.ts pins the same values against the
 * nginx config, so a drift in either place fails CI.
 */

import { externalResourceUrls } from "./smoke";

export interface ServedResponse {
  status: number;
  /** lower-cased header name -> value */
  headers: Record<string, string>;
  body: string;
}

export interface UrlSmokeTargets {
  /** must return 200 */
  pages: string[];
  /** real routes with no pre-rendered HTML (#104); served from the SPA shell, must return 200 */
  spa: string[];
  /**
   * not a route; must return 404 (#325). It used to be 200 via the SPA fallback (then the same case as
   * `spa`), which let search engines index a page that does not exist.
   */
  unknown: string | null;
  /**
   * Files the build writes but nginx marks `internal` (#746); must return 404.
   * `pages` once contained `/__not-found/`, so the "every index.html is 200" sweep asserted the bug:
   * production served it with 200 and 「ページが見つかりません」 and the smoke passed (measured 2026-09-13).
   */
  internal: string[];
  /** one hashed asset (null = none built) */
  asset: string | null;
  /** one file under data/ (null = none built) */
  data: string | null;
  /** 画面の移動で読む、いちばん多い種類のファイルの 1 つ（無ければ null）。圧縮して届くこと */
  loaderData: string | null;
}

export const EXPECTED_SECURITY_HEADERS: Record<string, string> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy":
    "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; script-src 'self' 'unsafe-inline'; connect-src 'self'",
  // #482: 使っていないと数えた 17 個のブラウザ機能を空 allowlist で閉じる
  "permissions-policy":
    "accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), publickey-credentials-get=(), screen-wake-lock=(), usb=(), xr-spatial-tracking=()",
};

export const EXPECTED_CACHE_CONTROL = {
  assets: "public, max-age=31536000, immutable",
  data: "public, max-age=3600",
} as const;

export const UNKNOWN_PATH = "/__smoke-no-such-page__/";

/** #104 / #325: the route a careless `try_files … =404` breaks, so every run fetches it. */
export const SPA_ONLY_PATHS = ["/compare?m=m_1,m_2"];

/**
 * #610 / #746: `try_files $uri $uri/index.html` resolves the first two spellings to the third, and nginx's
 * `internal` rejects only external requests, so all three once answered 200 with the not-found body at a
 * second, indexable URL — what #325 set out to prevent.
 */
export const INTERNAL_ONLY_PATHS = ["/__not-found", "/__not-found/", "/__not-found/index.html"];

/** the build really writes this file, so the page sweep must drop it or it pins the #746 hole */
const INTERNAL_PAGE_FILES = new Set(["__not-found/index.html"]);

/** `members/m_1/index.html` -> `/members/m_1/`; `index.html` -> `/` */
const pageUrl = (file: string): string => `/${file.replace(/index\.html$/, "")}`;

export function urlSmokeTargets(pageFiles: string[], otherFiles: string[]): UrlSmokeTargets {
  const asset = otherFiles.find((f) => f.startsWith("assets/"));
  const data = otherFiles.find((f) => f.startsWith("data/"));
  const loaderData = otherFiles.find((f) => f.endsWith(".data"));
  return {
    pages: pageFiles.filter((f) => !INTERNAL_PAGE_FILES.has(f)).map(pageUrl),
    spa: [...SPA_ONLY_PATHS],
    unknown: UNKNOWN_PATH,
    internal: [...INTERNAL_ONLY_PATHS],
    asset: asset ? `/${asset}` : null,
    data: data ? `/${data}` : null,
    loaderData: loaderData ? `/${loaderData}` : null,
  };
}

export interface ServedReport {
  checked: number;
  failures: string[];
}

/** What one served URL must look like. Every URL also carries the security headers. */
interface Expectation {
  url: string;
  status: 200 | 404;
  /** appended to the expected status in the failure message */
  statusNote?: string;
  /** #168: served HTML must not load anything off-site (Google Fonts etc.) */
  noExternalResources?: boolean;
  cacheControl?: string;
  compressed?: boolean;
}

/**
 * In checking order. `spa` precedes `unknown` because the SPA 200 is what a `=404` regresses.
 * #482: /assets/ and /data/ once skipped the security headers ("location's add_header replaces the server
 * level, by design") — that was a hole, not a design: production /assets/*.js had no CSP or nosniff.
 * site.conf now repeats the headers per location; deploy/test/nginx-headers.test.sh checks the real server.
 */
function expectations(t: UrlSmokeTargets): Expectation[] {
  return [
    ...t.pages.map((url) => ({ url, status: 200 as const, noExternalResources: true })),
    ...t.spa.map((url) => ({ url, status: 200 as const })),
    ...t.internal.map((url) => ({ url, status: 404 as const, statusNote: " — internal, #746" })),
    ...(t.unknown ? [{ url: t.unknown, status: 404 as const }] : []),
    ...(t.asset ? [{ url: t.asset, status: 200 as const, cacheControl: EXPECTED_CACHE_CONTROL.assets }] : []),
    ...(t.data ? [{ url: t.data, status: 200 as const, cacheControl: EXPECTED_CACHE_CONTROL.data }] : []),
    ...(t.loaderData ? [{ url: t.loaderData, status: 200 as const, compressed: true }] : []),
  ];
}

function headerFailure(url: string, r: ServedResponse, name: string, expected: string): string | undefined {
  const actual = r.headers[name];
  if (actual === undefined) return `${url}: header ${name} missing (expected "${expected}")`;
  if (actual !== expected) return `${url}: header ${name} = "${actual}" (expected "${expected}")`;
  return undefined;
}

function failuresOf(e: Expectation, r: ServedResponse): string[] {
  const failures: (string | undefined)[] = [];
  if (r.status !== e.status) failures.push(`${e.url}: status ${r.status} (expected ${e.status}${e.statusNote ?? ""})`);
  for (const [name, value] of Object.entries(EXPECTED_SECURITY_HEADERS)) failures.push(headerFailure(e.url, r, name, value));
  if (e.noExternalResources) for (const u of externalResourceUrls(r.body)) failures.push(`${e.url}: external resource ${u}`);
  if (e.cacheControl) failures.push(headerFailure(e.url, r, "cache-control", e.cacheControl));
  if (e.compressed) failures.push(headerFailure(e.url, r, "content-encoding", "gzip"));
  return failures.filter((f) => f !== undefined);
}

export function checkServed(got: Map<string, ServedResponse>, t: UrlSmokeTargets): ServedReport {
  const all = expectations(t);
  const failures = all.flatMap((e) => {
    const r = got.get(e.url);
    return r ? failuresOf(e, r) : [`${e.url}: no response`];
  });
  return { checked: all.length, failures };
}
