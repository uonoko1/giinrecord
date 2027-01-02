/**
 * Pure checker behind scripts/smoke.ts: given an in-memory listing of build/client
 * (relative path -> file content; non-HTML files may be empty strings) and what data/
 * promised, report every missing page and broken internal link. No I/O here so the
 * rules are unit-testable; scripts/smoke.ts does the filesystem walk.
 */

import type { ZipDistricts } from "@seiji-kiroku/shared";
import { DIET_ASSEMBLIES } from "./data-contract";
import { DISTRICTS_DATA_PATH, zipShardUrl } from "./districts";
import { PLACES_URL, READINGS_URL } from "./places";
import { SITE_NAME } from "./seo";
import { sitemapLocs } from "./sitemap";

/** relative path (posix, no leading slash) -> file content */
export type BuildFiles = Map<string, string>;

export interface ExpectedData {
  /** ids from data/members/index.json, or null when that file is absent */
  memberIds: string[] | null;
  /** 発言のある議員の id（data/members/{id}/speeches.json があるもの。#242）。data/ が無ければ省略／null */
  speechMemberIds?: string[] | null;
  /** entries from data/rollcalls/index.json, or null when that file is absent */
  rollCalls: { session: number; id: string }[] | null;
  /** data/nominations.json の id。ファイルが無ければ省略 */
  nominationIds?: string[];
  /** data/assemblies/index.json の id。ファイルが無ければ省略／null → 国会の2議会（prerender の fallback と同じ、#158） */
  assemblyIds?: string[] | null;
  /** data/districts/by-zip.json から: 上3桁の一覧と、引き比べる見本の1件。ファイルが無ければ省略／null（#112） */
  districts?: { prefixes: string[]; sample: { zip: string; districts: ZipDistricts }; municipalities?: number; /** 読みのある市区町村の数 */ readings?: number } | null;
  /** data/ 直下にある運用ファイル名（OPS_DATA_FILES のうち存在するもの）。data/ が無ければ省略／null（#152） */
  opsFiles?: string[] | null;
  /**
   * 地方議会の採決（#791）。`data/assemblies/{assemblyId}/rollcalls/index.json` の全件。
   * ファイルが 1 つも無ければ省略／null（国会の rollCalls とは別に数える。URL 空間が違う）。
   */
  localRollCalls?: { assemblyId: string; id: string }[] | null;
}

export interface SmokeReport {
  checkedPages: number;
  checkedLinks: number;
  failures: string[];
}

export interface MemberDataReport {
  checkedFiles: number;
  failures: string[];
}

export interface SitemapReport {
  checkedUrls: number;
  failures: string[];
}

export const REQUIRED_PAGES = ["index.html", "about/index.html", "coverage/index.html", "terms/index.html", "privacy/index.html", "members/index.html", "assemblies/index.html"];

/**
 * React Router の SPA shell（`isSpaMode: true`）。/compare（#104。クエリ依存でプリレンダー無し）の本文として
 * deploy/nginx/site.conf が 200 で配る。#610 より前は 404 の本文も兼ねていたが、今は NOT_FOUND_FILE。
 */
export const SPA_FALLBACK_FILE = "__spa-fallback.html";

/**
 * catch-all（routes/not-found.tsx）をプリレンダーした HTML。prerender.ts の `NOT_FOUND_PRERENDER_PATH` の書き出し先で、
 * deploy/nginx/site.conf の `error_page 404` が指す。
 */
export const NOT_FOUND_FILE = "__not-found/index.html";

/**
 * data/ 直下の運用ファイル（#152）。scripts/copy-member-data.ts がこの順でコピーし、nginx が /data/ で配る。
 * meta.json は外部監視（deploy/monitor/probe.sh）が鮮度チェックに読む。
 */
export const OPS_DATA_FILES = ["meta.json", "unmatched.json", "unmatched-bills.json", "unmatched-groups.json", "group-mismatch.json"];

/** root.tsx と seoMeta が参照する名前（#129）。PNG/ICO は scripts/brand-assets.ts が brand/*.svg から作る。 */
export const REQUIRED_BRAND_ASSETS = ["favicon.svg", "favicon.ico", "icon-192.png", "icon-512.png", "apple-touch-icon.png", "site.webmanifest", "og-image.png", "logo.svg"];

/** root.tsx が link する自サイト配信フォントの CSS（#168） */
export const FONTS_CSS = "fonts/fonts.css";

const HREF_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const RESOURCE_TAG_RE = /<(?:link|script|img|iframe|source|video|audio|object|embed)\b[^>]*?\b(?:href|src|data)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/g;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const URL_SCHEME_AND_HOST_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i;

const isExternal = (u: string) => /^(?:https?:)?\/\//i.test(u);

function missing(files: BuildFiles, paths: string[], what: string): string[] {
  return paths.filter((p) => !files.has(p)).map((p) => `missing ${what}: ${p}`);
}

const INVALID_JSON = Symbol("invalid JSON");

/** A parse error, or `null` where an object was expected, both count as invalid JSON. */
function readJsonKey(text: string, key: string): unknown {
  try {
    return (JSON.parse(text) as Record<string, unknown>)[key];
  } catch {
    return INVALID_JSON;
  }
}

/** Site-relative hrefs (`/...`) in document order, de-duplicated. Skips external, `//host`, mailto, `#`, etc. */
export function extractInternalHrefs(html: string): string[] {
  const seen = new Set<string>();
  for (const m of html.matchAll(HREF_RE)) {
    const href = m[1] ?? m[2] ?? "";
    if (href.startsWith("/") && !href.startsWith("//")) seen.add(href);
  }
  return [...seen];
}

/** `/about/?q#x` -> `about`; `/` -> ``. Result is a build-relative path without leading/trailing slash. */
export function resolveHrefTarget(href: string): string {
  const path = href.split(/[?#]/, 1)[0] ?? "";
  return decodeURIComponent(path).replace(/^\/+/, "").replace(/\/+$/, "");
}

function targetExists(files: BuildFiles, target: string): boolean {
  if (target === "") return files.has("index.html");
  return files.has(target) || files.has(`${target}/index.html`);
}

export function expectedPages(data: ExpectedData): string[] {
  const pages = [...REQUIRED_PAGES];
  for (const id of data.memberIds ?? []) pages.push(`members/${id}/index.html`);
  for (const id of data.assemblyIds ?? DIET_ASSEMBLIES.map((a) => a.id)) pages.push(`assemblies/${id}/index.html`);
  if (data.rollCalls && data.rollCalls.length > 0) {
    pages.push("rollcalls/index.html");
    for (const r of data.rollCalls) pages.push(`rollcalls/${r.session}/${r.id}/index.html`);
  }
  for (const id of data.nominationIds ?? []) pages.push(`nominations/${id}/index.html`);
  // #791: 地方議会の採決は議会ごとの URL 空間に置く。一覧は採決のある議会にだけ要求する
  // （採決を取得していない議会に空の一覧を作らせない。#757）。
  const localRollCalls = data.localRollCalls ?? [];
  for (const assemblyId of new Set(localRollCalls.map((r) => r.assemblyId))) pages.push(`assemblies/${assemblyId}/rollcalls/index.html`);
  for (const r of localRollCalls) pages.push(`assemblies/${r.assemblyId}/rollcalls/${r.id}/index.html`);
  return pages;
}

export function checkBuild(files: BuildFiles, data: ExpectedData): SmokeReport {
  const failures = missing(files, expectedPages(data), "page");
  let checkedPages = 0;
  let checkedLinks = 0;
  for (const [path, content] of files) {
    if (!path.endsWith(".html")) continue;
    checkedPages++;
    for (const href of extractInternalHrefs(content)) {
      checkedLinks++;
      if (!targetExists(files, resolveHrefTarget(href))) failures.push(`broken link in ${path}: ${href}`);
    }
  }
  return { checkedPages, checkedLinks, failures };
}

/**
 * What every non-page HTML file nginx serves must carry (#325): React Router's default fallback shows
 * `<html lang="en">`, `<title>Loading...</title>` (deploy/monitor/probe.sh checks the site name) and logs
 * `💿 Hey developer` to the production console.
 */
function servedShellFailures(file: string, html: string): string[] {
  const failures: string[] = [];
  const lang = html.match(/<html[^>]*\blang="([^"]*)"/)?.[1];
  if (lang !== "ja") failures.push(`${file}: <html lang="${lang ?? ""}"> (expected lang="ja")`);
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/)?.[1] ?? "";
  if (!title.includes(SITE_NAME)) failures.push(`${file}: <title>${title}</title> lacks the site name`);
  if (!/<meta[^>]+name="robots"[^>]+content="[^"]*noindex/.test(html)) failures.push(`${file}: no <meta name="robots" content="noindex">`);
  if (html.includes("Hey developer")) failures.push(`${file}: React Router の既定フォールバック（Hey developer）が残っている`);
  return failures;
}

export function checkSpaFallback(files: BuildFiles): { failures: string[] } {
  const html = files.get(SPA_FALLBACK_FILE);
  if (html === undefined) return { failures: [`missing page: ${SPA_FALLBACK_FILE}`] };
  return { failures: servedShellFailures(SPA_FALLBACK_FILE, html) };
}

/**
 * #610: the SPA shell only draws 「見つかりません」 after hydration, so without JS a 404 stayed at 「読み込んでいます…」.
 * The prerendered page must have the text baked into <body>; <title> carries it even in an empty shell.
 */
export function checkNotFoundPage(files: BuildFiles): { failures: string[] } {
  const html = files.get(NOT_FOUND_FILE);
  if (html === undefined) return { failures: [`missing page: ${NOT_FOUND_FILE}`] };
  const failures = servedShellFailures(NOT_FOUND_FILE, html);
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1] ?? "";
  if (!body.includes("見つかりません")) {
    failures.push(`${NOT_FOUND_FILE}: 「見つかりません」の本文が無い（JS 無効では #610 が直す前の空 shell と同じに見える）`);
  }
  return { failures };
}

/** Fetched at runtime: `{id}.json` by /compare (#104), `{id}/speeches.json` by the member page's speech tab (#242). */
export function expectedMemberDataFiles(data: ExpectedData): string[] {
  return [
    ...(data.memberIds ?? []).map((id) => `data/members/${id}.json`),
    ...(data.speechMemberIds ?? []).map((id) => `data/members/${id}/speeches.json`),
  ];
}

/** A missing file builds fine and only shows up as an empty tab (a 404 at fetch time), so the build must catch it. */
export function checkMemberData(files: BuildFiles, data: ExpectedData): MemberDataReport {
  const expected = expectedMemberDataFiles(data);
  return { checkedFiles: expected.length, failures: missing(files, expected, "data file") };
}

/**
 * The home zip lookup (#112) fetches per-prefix shards cut from by-zip.json (scripts/shard-districts.ts).
 * Every prefix needs a shard, and the sample zip read back from its shard must equal by-zip.json.
 * Shard contents arrive as JSON strings.
 */
export function checkDistrictData(files: BuildFiles, data: ExpectedData): MemberDataReport {
  const d = data.districts;
  if (!d) return { checkedFiles: 0, failures: [] };
  const expected = [`${DISTRICTS_DATA_PATH}/meta.json`, ...d.prefixes.map((p) => `${DISTRICTS_DATA_PATH}/zip/${p}.json`)];
  const failures = missing(files, expected, "data file");
  const { zip, districts } = d.sample;
  const shardFile = zipShardUrl(zip).slice(1);
  const shardText = files.get(shardFile);
  if (shardText !== undefined) {
    const found = readJsonKey(shardText, zip);
    if (found === INVALID_JSON) failures.push(`invalid JSON: ${shardFile}`);
    if (found === undefined || found === INVALID_JSON) failures.push(`zip ${zip} not in ${shardFile}`);
    else if (JSON.stringify(found) !== JSON.stringify(districts)) failures.push(`zip ${zip} in ${shardFile} differs from by-zip.json`);
  }
  if (d.municipalities === undefined) return { checkedFiles: expected.length, failures };
  for (const [url, key, count] of [[PLACES_URL, "municipalities", d.municipalities], [READINGS_URL, "kana", d.readings ?? 0]] as const) {
    const rows = readJsonKey(files.get(url.slice(1)) ?? "", key);
    if (!Array.isArray(rows) || rows.length !== count) failures.push(`${url.slice(1)}: expected ${count} ${key}`);
  }
  return { checkedFiles: expected.length + 2, failures };
}

/** probe.sh reads the first "fetchedAt" in meta.json as the ETL run time, so it must be a top-level ISO datetime. */
export function checkOpsData(files: BuildFiles, data: ExpectedData): MemberDataReport {
  const expected = (data.opsFiles ?? []).map((name) => `data/${name}`);
  const failures = missing(files, expected, "data file");
  const metaFile = "data/meta.json";
  const metaText = expected.includes(metaFile) ? files.get(metaFile) : undefined;
  if (metaText !== undefined) {
    const fetchedAt = readJsonKey(metaText, "fetchedAt");
    if (fetchedAt === INVALID_JSON) failures.push(`invalid JSON: ${metaFile}`);
    else if (typeof fetchedAt !== "string" || !ISO_DATETIME_RE.test(fetchedAt)) failures.push(`${metaFile}: fetchedAt missing or not an ISO datetime`);
  }
  return { checkedFiles: expected.length, failures };
}

export function checkBrandAssets(files: BuildFiles): MemberDataReport {
  return { checkedFiles: REQUIRED_BRAND_ASSETS.length, failures: missing(files, REQUIRED_BRAND_ASSETS, "brand asset") };
}

/**
 * Off-site URLs a browser would *fetch* while rendering (link / script / img / iframe …).
 * Plain <a href> to source documents are links the visitor chooses to follow, so they are not listed.
 */
export function externalResourceUrls(html: string, siteOrigin = process.env.SITE_ORIGIN ?? ""): string[] {
  const sitePrefix = siteOrigin.replace(/\/$/, "") + "/";
  const out: string[] = [];
  for (const m of html.matchAll(RESOURCE_TAG_RE)) {
    const tag = m[0];
    // canonical / alternate are self-references for search engines, never fetched.
    if (/^<link\b/i.test(tag) && /\brel\s*=\s*["'](?:canonical|alternate)["']/i.test(tag)) continue;
    const u = m[1] ?? m[2] ?? "";
    if (!isExternal(u)) continue;
    if (siteOrigin && (u === siteOrigin || u.startsWith(sitePrefix))) continue;
    out.push(u);
  }
  return out;
}

/** #168（第三者送信ゼロ）: pages and fonts/fonts.css load nothing off-site, and every woff2 the CSS names is built. */
export function checkNoExternalResources(files: BuildFiles): MemberDataReport {
  const failures: string[] = [];
  let checkedFiles = 0;
  for (const [rel, html] of files) {
    if (!rel.endsWith(".html")) continue;
    checkedFiles++;
    for (const u of externalResourceUrls(html)) failures.push(`${rel}: external resource ${u}`);
  }
  const css = files.get(FONTS_CSS);
  if (css === undefined) {
    failures.push(`missing ${FONTS_CSS} (self-hosted fonts, #168)`);
    return { checkedFiles, failures };
  }
  checkedFiles++;
  for (const m of css.matchAll(CSS_URL_RE)) {
    const u = m[1] ?? m[2] ?? m[3] ?? "";
    if (isExternal(u)) failures.push(`${FONTS_CSS}: external resource ${u}`);
    else if (!files.has(`fonts/${u}`)) failures.push(`${FONTS_CSS}: missing fonts/${u}`);
  }
  return { checkedFiles, failures };
}

/** `https://host/members/m_1` or `/members/m_1` -> `members/m_1` (build-relative target). */
function sitemapLocTarget(loc: string): string {
  const path = loc.replace(URL_SCHEME_AND_HOST_RE, "");
  return resolveHrefTarget(path.startsWith("/") ? path : `/${path}`);
}

/**
 * Every <loc> must resolve to a built page, and every page data/ promised must be listed
 * (a member page search engines cannot find is a missing fact). <loc> is absolute when SITE_ORIGIN is set.
 */
export function checkSitemap(files: BuildFiles, data: ExpectedData): SitemapReport {
  const xml = files.get("sitemap.xml");
  if (xml === undefined) return { checkedUrls: 0, failures: ["missing file: sitemap.xml"] };
  const failures: string[] = [];
  const listed = new Set<string>();
  const locs = sitemapLocs(xml);
  for (const loc of locs) {
    const target = sitemapLocTarget(loc);
    listed.add(target);
    if (!targetExists(files, target)) failures.push(`sitemap entry has no page: ${loc}`);
  }
  for (const page of expectedPages(data)) {
    const target = page.replace(/\/?index\.html$/, "");
    if (!listed.has(target)) failures.push(`page not in sitemap: /${target}`);
  }
  return { checkedUrls: locs.length, failures };
}

export function formatReport(r: SmokeReport): string {
  const head = `smoke: ${r.checkedPages} HTML pages, ${r.checkedLinks} internal links checked`;
  if (r.failures.length === 0) return `${head} — OK`;
  return [`${head} — ${r.failures.length} failure(s):`, ...r.failures.map((f) => `  - ${f}`)].join("\n");
}
