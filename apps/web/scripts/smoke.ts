/**
 * Build smoke test: run after `pnpm build` (cwd: apps/web).
 * Walks build/client, asserts the pages data/ promised exist and every internal
 * href resolves to a file or dir/index.html, that sitemap.xml lists exactly the built pages,
 * and that data/data-archive.zip exists with one entry per data/ file (+ README) within
 * ARCHIVE_MAX_BYTES, that data/members/{id}.json exists for every member (fetched at runtime by /compare, #104),
 * that member covers, roll-call results and votes say what data/ says (app/lib/page-facts.ts),
 * and that data/districts/zip/{first3}.json + meta.json exist and a sample zip resolves like by-zip.json (Home 郵便番号, #112),
 * and that favicon / manifest / og-image.png exist (#129),
 * and that no page or fonts/fonts.css loads a resource from another origin (self-hosted fonts, #168),
 * and that data/meta.json (+ the other OPS_DATA_FILES present in data/) is served with a parseable fetchedAt
 * (read by the external monitor, deploy/monitor/probe.sh; #152).
 * Exits non-zero on any failure.
 * Usage: pnpm --filter web smoke   (BUILD_DIR / SEIJI_DATA_DIR override the defaults)
 *
 * URL mode (Issue #85): `pnpm --filter web smoke -- --url http://127.0.0.1:8081` additionally fetches
 * every built page, one asset, one data file and an unknown path from that origin and checks status,
 * SPA fallback, security headers and Cache-Control (app/lib/smoke-url.ts). The file checks above still run first.
 */
import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { DistrictMunicipality, House, LocalVote, RollCall, ZipDistricts } from "@seiji-kiroku/shared";
import { ARCHIVE_NAME, checkArchive, collectDataFiles } from "../app/lib/archive";
import type { MemberSummary } from "../app/lib/data-contract";
import { defaultDataDir, readAssemblies, readLocalRollCallSummaries, readMemberDetail, readNominations, readRollCallIndex } from "../app/lib/data-files";
import { DISTRICTS_DATA_PATH, zipPrefix } from "../app/lib/districts";
import { checkPageFacts, districtInForce, districtOnRoster, type GroupCount, type PageFacts, type RollCallRow } from "../app/lib/page-facts";
import { checkBrandAssets, checkBuild, checkDistrictData, checkMemberData, checkNoExternalResources, checkNotFoundPage, checkOpsData, checkSitemap, checkSpaFallback, FONTS_CSS, formatReport, NOT_FOUND_FILE, OPS_DATA_FILES, SPA_FALLBACK_FILE, type BuildFiles, type ExpectedData } from "../app/lib/smoke";
import { legendText } from "../app/lib/vote-subject";
import { checkServed, urlSmokeTargets, type ServedResponse } from "../app/lib/smoke-url";

async function listBuild(root: string): Promise<BuildFiles> {
  const files: BuildFiles = new Map();
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const e of entries) {
    if (!e.isFile()) continue;
    const abs = path.join(e.parentPath, e.name);
    const rel = path.relative(root, abs).split(path.sep).join("/");
    const needsContent = rel.endsWith(".html") || rel === "sitemap.xml" || rel.startsWith(`${DISTRICTS_DATA_PATH}/`) || rel === "data/meta.json" || rel === FONTS_CSS;
    files.set(rel, needsContent ? await readFile(abs, "utf8") : "");
  }
  return files;
}

async function readExpected(dataDir: string): Promise<ExpectedData> {
  let memberIds: string[] | null = null;
  try {
    const index = JSON.parse(await readFile(path.join(dataDir, "members", "index.json"), "utf8")) as { id: string }[];
    memberIds = index.map((m) => m.id);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  // 発言のある議員（#242）: data/members/{id}/ ディレクトリがあるもの。無いのは発言 0 件（契約どおり）
  let speechMemberIds: string[] | null = null;
  try {
    const entries = await readdir(path.join(dataDir, "members"), { withFileTypes: true });
    speechMemberIds = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  let rollCalls: ExpectedData["rollCalls"] = null;
  const rc = await readRollCallIndex(dataDir);
  if (rc.length > 0) rollCalls = rc.map((r) => ({ session: r.session, id: r.id }));
  let districts: ExpectedData["districts"] = null;
  try {
    const byZip = JSON.parse(await readFile(path.join(dataDir, "districts", "by-zip.json"), "utf8")) as Record<string, ZipDistricts>;
    const zips = Object.keys(byZip);
    const sampleZip = zips[Math.floor(zips.length / 2)];
    if (sampleZip !== undefined) {
      const sample = byZip[sampleZip];
      if (sample !== undefined) districts = { prefixes: [...new Set(zips.map(zipPrefix))], sample: { zip: sampleZip, districts: sample } };
    }
    const municipalities = JSON.parse(await readFile(path.join(dataDir, "districts", "municipalities.json"), "utf8")) as DistrictMunicipality[];
    if (districts) {
      districts.municipalities = municipalities.length;
      districts.readings = municipalities.filter((m) => m.cityKana).length;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const assemblies = await readAssemblies(dataDir);
  const assemblyIds = assemblies?.map((a) => a.id) ?? null;
  // #791: 地方議会の採決。議会ごとの rollcalls/index.json（無い議会は飛ばす）
  let localRollCalls: ExpectedData["localRollCalls"] = null;
  for (const a of assemblies ?? []) {
    const index = await readLocalRollCallSummaries(dataDir, a.id);
    if (!index || index.length === 0) continue;
    localRollCalls = [...(localRollCalls ?? []), ...index.map((r) => ({ assemblyId: a.id, id: r.id }))];
  }
  const opsFiles: string[] = [];
  for (const name of OPS_DATA_FILES) {
    try {
      await access(path.join(dataDir, name));
      opsFiles.push(name);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
  }
  const nominationIds = (await readNominations(dataDir)).map((n) => n.id);
  return { memberIds, speechMemberIds, rollCalls, nominationIds, assemblyIds, localRollCalls, districts, opsFiles };
}

async function readVotes<V>(file: string): Promise<{ groups?: RollCall["groups"]; votes: { memberId?: string; group?: string; value: V }[] }> {
  return JSON.parse(await readFile(file, "utf8"));
}

/** 参議院が公表している会派別の集計。 */
const publishedGroups = (groups: RollCall["groups"] = []): GroupCount[] =>
  groups.flatMap(({ group, size, yes, no }) => [["人数", size], ["賛成", yes], ["反対", no], ["投票なし", size - yes - no]].map(([label, count]) => ({ group, label: String(label), count: Number(count) })));

/** 会派の無い票のほうが多い採決（秋田・佐賀）には表が無く、会派は氏名の横に出る。 */
const hasGroupTable = (votes: readonly { group?: string }[]) => new Set(votes.map((v) => v.group)).size > 1 && votes.filter((v) => !v.group).length < votes.length / 2;

/** 県議会は会派別の集計を公表していないので、票を数える。 */
function countedGroups(votes: readonly { group?: string; value: LocalVote }[]): GroupCount[] {
  if (!hasGroupTable(votes)) return [];
  return votes.flatMap(({ group, value }) => ["人数", legendText(value)].map((label) => ({ group: group || "会派の記載がありません", label, count: 1 })));
}

async function readPageFacts(dataDir: string, data: ExpectedData): Promise<PageFacts> {
  if (data.memberIds === null) return { members: [], rollCalls: new Map() };
  const assemblies = (await readAssemblies(dataDir)) ?? [];
  const names = new Map(assemblies.map((a) => [a.id, a.name]));
  const index = JSON.parse(await readFile(path.join(dataDir, "members", "index.json"), "utf8")) as MemberSummary[];
  const terms = new Map(await Promise.all(index.filter((m) => !m.assemblyId?.startsWith("pref-")).map(async (m) => [m.id, (await readMemberDetail(dataDir, m.id))?.terms ?? []] as const)));
  const rollCalls = new Map<string, RollCallRow>();
  const districtOf = ({ house, session, date }: { house?: House; session: number; date: string }, memberId = "") =>
    house === "shugiin" ? districtOnRoster(terms.get(memberId) ?? [], session) : districtInForce(terms.get(memberId) ?? [], date);
  for (const summary of await readRollCallIndex(dataDir)) {
    const { session, id, result } = summary;
    const { groups, votes } = await readVotes<string>(path.join(dataDir, "rollcalls", String(session), `${id}.json`));
    rollCalls.set(`rollcalls/${session}/${id}/index.html`, { votes: votes.map((v) => ({ memberId: v.memberId, label: v.value, district: districtOf(summary, v.memberId) })), result: /^(.+)（賛成/.exec(result)?.[1], groupCounts: publishedGroups(groups) });
  }
  const nominations = new Map((await readNominations(dataDir)).map((n) => [
    `nominations/${n.id}/index.html`,
    n.votes.map((v) => ({ memberId: v.memberId, label: v.ballot, district: [v.group, districtOf(n, v.memberId)].filter(Boolean).join(" ・ ") })),
  ]));
  for (const a of assemblies) {
    for (const { id, sessionId, result } of (await readLocalRollCallSummaries(dataDir, a.id)) ?? []) {
      const { votes } = await readVotes<LocalVote>(path.join(dataDir, "assemblies", a.id, "rollcalls", sessionId, `${id}.json`));
      rollCalls.set(`assemblies/${a.id}/rollcalls/${id}/index.html`, { votes: votes.map((v) => ({ memberId: v.memberId, label: `${v.value.raw}（${legendText(v.value)}）`, district: hasGroupTable(votes) ? undefined : v.group || undefined })), result: result || undefined, groupCounts: countedGroups(votes) });
    }
  }
  return { members: index.map((m) => ({ ...m, assemblyName: names.get(m.assemblyId ?? `diet-${m.house}`) ?? "" })), rollCalls, nominations };
}

const buildDir = process.env.BUILD_DIR ?? path.resolve(process.cwd(), "build/client");
const dataDir = defaultDataDir();
const files = await listBuild(buildDir);
const data = await readExpected(dataDir);
const pages = checkBuild(files, data);
const sitemap = checkSitemap(files, data);
const memberData = checkMemberData(files, data);
const districtData = checkDistrictData(files, data);
const factsStart = performance.now();
const pageFacts = checkPageFacts(files, await readPageFacts(dataDir, data));
const factsSeconds = ((performance.now() - factsStart) / 1000).toFixed(1);
const brandAssets = checkBrandAssets(files);
const opsData = checkOpsData(files, data);
const external = checkNoExternalResources(files);
// #104: /compare が使う SPA shell（lang=ja / サイト名入り title / noindex / 開発者向けメッセージ無し）
const spaFallback = checkSpaFallback(files);
// #610: nginx が 404 の本文として返す、catch-all のプリレンダー済みページ。JS 無しでも「見つかりません」が読めること
const notFoundPage = checkNotFoundPage(files);

/** Catches a runaway zip, not normal growth: 47.7 MB on 2026-12-29, about +10 MB per ordinary Diet session. Exceeding it blocks the daily data PR, so raise it before it is reached. */
const ARCHIVE_MAX_BYTES = Number(process.env.ARCHIVE_MAX_BYTES ?? 100 * 1024 * 1024);
const archivePath = path.join(buildDir, "data", ARCHIVE_NAME);
const archive = files.has(`data/${ARCHIVE_NAME}`) ? await readFile(archivePath) : undefined;
const dataFileCount = (await collectDataFiles(dataDir)).length;
const archiveFailures = checkArchive(archive, { dataFileCount, maxBytes: ARCHIVE_MAX_BYTES });

const urlFlag = process.argv.indexOf("--url");
const baseUrl = urlFlag >= 0 ? process.argv[urlFlag + 1] : undefined;
if (urlFlag >= 0 && !baseUrl) {
  console.error("smoke: --url requires an origin, e.g. --url http://127.0.0.1:8081");
  process.exit(2);
}

async function fetchAll(origin: string, urls: string[]): Promise<Map<string, ServedResponse>> {
  const got = new Map<string, ServedResponse>();
  for (const url of urls) {
    try {
      const r = await fetch(new URL(url, origin), { redirect: "manual" });
      const headers: Record<string, string> = {};
      r.headers.forEach((v, k) => (headers[k] = v));
      // pages: read the HTML to check for off-site resources (#168); everything else: headers + status only,
      // do not download the 5 MB archive
      const isHtml = (headers["content-type"] ?? "").startsWith("text/html");
      const body = isHtml ? await r.text() : "";
      if (!isHtml) await r.body?.cancel();
      got.set(url, { status: r.status, headers, body });
    } catch {
      // left out of the map → reported as "no response"
    }
  }
  return got;
}

let servedFailures: string[] = [];
if (baseUrl) {
  const all = [...files.keys()];
  const targets = urlSmokeTargets(
    all.filter((f) => f.endsWith("index.html")),
    all.filter((f) => !f.endsWith(".html")),
  );
  // #746: targets.internal（/__not-found の 3 つの綴り）も取りに行く。**取らなければ "no response" で落ちる**
  const urls = [...targets.pages, ...targets.spa, ...targets.internal, targets.unknown, targets.asset, targets.data, targets.loaderData].filter((u): u is string => u !== null);
  const served = checkServed(await fetchAll(baseUrl, urls), targets);
  servedFailures = served.failures;
  console.log(`smoke: url=${baseUrl} ${served.checked} urls fetched`);
}

const report = { ...pages, failures: [...pages.failures, ...sitemap.failures, ...memberData.failures, ...pageFacts.failures, ...districtData.failures, ...brandAssets.failures, ...opsData.failures, ...external.failures, ...spaFallback.failures, ...notFoundPage.failures, ...archiveFailures, ...servedFailures] };
console.log(`smoke: build=${buildDir} data=${dataDir} members=${data.memberIds?.length ?? "none"} rollcalls=${data.rollCalls?.length ?? "none"} nominations=${data.nominationIds?.length ?? "none"} local-rollcalls=${data.localRollCalls?.length ?? "none"} assemblies=${data.assemblyIds?.length ?? "none"}`);
console.log(`smoke: sitemap.xml ${sitemap.checkedUrls} urls checked`);
console.log(`smoke: data/members ${memberData.checkedFiles} member files checked`);
console.log(`smoke: page facts: ${pageFacts.checkedMembers} member pages and ${pageFacts.checkedVotes} votes (${pageFacts.checkedDistricts} with a district) compared with data/ (${factsSeconds}s)`);
console.log(`smoke: data/districts ${districtData.checkedFiles} shard files checked (sample zip ${data.districts?.sample.zip ?? "none"})`);
console.log(`smoke: brand assets ${brandAssets.checkedFiles} files checked (favicon / manifest / og-image)`);
console.log(`smoke: data/ ops files ${opsData.checkedFiles} checked (${data.opsFiles?.join(", ") || "none"})`);
console.log(`smoke: ${SPA_FALLBACK_FILE} checked (/compare body: lang=ja, site name in <title>, noindex — #104)`);
console.log(`smoke: ${NOT_FOUND_FILE} checked (404 body: lang=ja, site name, noindex, 「見つかりません」 without JS — #610)`);
console.log(`smoke: external resources: ${external.checkedFiles} files checked (html + ${FONTS_CSS})`);
console.log(`smoke: archive=${archivePath} size=${archive?.length ?? "missing"} dataFiles=${dataFileCount} max=${ARCHIVE_MAX_BYTES}`);
console.log(formatReport(report));
process.exit(report.failures.length === 0 ? 0 : 1);
