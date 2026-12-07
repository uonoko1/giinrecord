// 議員レコードを利用者と同じ経路で駆動し、証拠を残す（Playwright の Chromium）。
//   node .claude/skills/verify/drive.mjs --origin http://127.0.0.1:PORT --out .measure/verify/<ts> <journey> [args]
// journey:
//   page <path>                     開いて 200・console error 0・CSP 違反 0 を確かめ、1280 と 375 の画像と本文を残す
//   members-search <かな>           /members/ の検索欄に入力すると行が減る（hydration が効いている証拠）
//   member-tab <id> <タブ名>         /members/<id>/ でタブを押し、aria-selected と記録の行数、付託委員会のチップ数を残す
//   zip <郵便番号>                   / の郵便番号欄から送信すると選挙区のリンクが出て、押すと /members に移って行が出る
//   not-found <path>                定型文「ページが見つかりません」が本文に出る（status は nginx 無しでは 200。result.json に記録）
// 出力: <out>/<journey>-<slug>/{1280.png,375.png,page.txt,result.json}。失敗は exit 1、result.json の ok=false と reasons に理由。
// playwright は apps/web の依存から解決する（このファイルの場所に node_modules は無い）。
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const require = createRequire(path.join(root, "apps/web/package.json"));
const { chromium } = require("playwright");

const argv = process.argv.slice(2);
function flag(name) {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
}
const origin = (flag("--origin") ?? "").replace(/\/$/, "");
const out = flag("--out");
const [journey, ...args] = argv;
if (!origin || !out || !journey) {
  console.error("usage: drive.mjs --origin <url> --out <dir> <journey> [args]  (journeys: page, members-search, member-tab, zip, not-found)");
  process.exit(2);
}

const CSP_LISTENER = `window.__cspViolations = []; document.addEventListener("securitypolicyviolation", (e) => { window.__cspViolations.push(e.violatedDirective + " blocked " + (e.blockedURI || "inline")); });`;

async function open(page, url, expectStatus = 200) {
  const r = { url, status: null, consoleErrors: [], pageErrors: [], cspViolations: [] };
  const onConsole = (m) => {
    if (m.type() === "error" && !(expectStatus !== 200 && m.text().includes(`status of ${expectStatus}`))) r.consoleErrors.push(m.text());
    if (m.text().includes("Hey developer")) r.pageErrors.push(`React Router の既定フォールバックがコンソールに出た: ${m.text()}`);
  };
  page.on("console", onConsole);
  page.on("pageerror", (e) => r.pageErrors.push(e.message));
  const res = await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
  r.status = res?.status() ?? null;
  r.cspViolations = await page.evaluate(() => window.__cspViolations ?? []).catch(() => []);
  return r;
}

async function evidence(page, dir, result) {
  await mkdir(dir, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: path.join(dir, "1280.png"), fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: path.join(dir, "375.png"), fullPage: true });
  const text = await page.evaluate(() => (document.querySelector("main") ?? document.body).innerText);
  await writeFile(path.join(dir, "page.txt"), text);
  await writeFile(path.join(dir, "result.json"), JSON.stringify(result, null, 2));
}

const slug = (s) => s.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "root";

const journeys = {
  async page(page, [p = "/"]) {
    const r = await open(page, origin + p);
    const reasons = [];
    if (r.status !== 200) reasons.push(`status ${r.status}`);
    if (r.consoleErrors.length) reasons.push(`console errors: ${r.consoleErrors.join(" | ")}`);
    if (r.pageErrors.length) reasons.push(`page errors: ${r.pageErrors.join(" | ")}`);
    if (r.cspViolations.length) reasons.push(`csp: ${r.cspViolations.join(" | ")}`);
    return { dir: `page-${slug(p)}`, result: { ...r, reasons } };
  },
  async "members-search"(page, [kana = "ふじかわ"]) {
    const r = await open(page, origin + "/members/");
    const rows = () => page.locator("li.members-item").count();
    const before = await rows();
    await page.locator("input[type=search].members-input").fill(kana);
    await page.waitForFunction((n) => document.querySelectorAll("li.members-item").length < n, before, { timeout: 5_000 }).catch(() => undefined);
    const after = await rows();
    const reasons = [];
    if (before === 0) reasons.push("行が 0 件（li.members-item）");
    if (!(after < before)) reasons.push(`検索で行が減らない: ${before} → ${after}（hydration が効いていない？）`);
    if (r.consoleErrors.length) reasons.push(`console errors: ${r.consoleErrors.join(" | ")}`);
    return { dir: `members-search-${slug(kana)}`, result: { ...r, kana, before, after, reasons } };
  },
  async "member-tab"(page, [id, label = "提出法案"]) {
    if (!id) throw new Error("member-tab <id> <タブ名>");
    const r = await open(page, `${origin}/members/${id}/`);
    const tab = page.getByRole("tab", { name: new RegExp(`^${label}`) });
    await tab.click();
    await page.waitForFunction((l) => [...document.querySelectorAll('[role=tab][aria-selected="true"]')].some((t) => t.textContent?.startsWith(l)), label, { timeout: 5_000 }).catch(() => undefined);
    const selected = (await tab.getAttribute("aria-selected")) === "true";
    const rowsInRecords = await page.locator("#member-records li, #member-records tbody tr").count();
    const chips = await page.locator(".member-chip").count();
    const sourceLinks = await page.locator("#member-records a[href^='http']").count();
    const reasons = [];
    if (r.status !== 200) reasons.push(`status ${r.status}`);
    if (!selected) reasons.push(`タブ「${label}」が選ばれていない`);
    if (rowsInRecords === 0) reasons.push(`#member-records に行が無い（タブ ${label}）`);
    if (r.consoleErrors.length) reasons.push(`console errors: ${r.consoleErrors.join(" | ")}`);
    return { dir: `member-tab-${slug(id)}-${slug(label)}`, result: { ...r, id, label, selected, rowsInRecords, chips, sourceLinks, reasons } };
  },
  async zip(page, [code = "100-0001"]) {
    const r = await open(page, origin + "/");
    await page.locator("input.zip__input").fill(code);
    await page.locator("button.zip__button").click();
    // 送信しても画面は移らない。郵便番号の分割 JSON を取ってから、その場に選挙区のリンク（a.zip__district）か note が出る
    await page.waitForSelector("section.zip__result, .zip p.note[role=status]", { timeout: 10_000 }).catch(() => undefined);
    const note = (await page.locator(".zip p.note[role=status]").textContent().catch(() => null))?.trim() ?? null;
    const districts = await page.locator("a.zip__district").count();
    const reasons = [];
    if (districts === 0) reasons.push(`郵便番号 ${code} で選挙区のリンクが出ない（note: ${note ?? "無し"}）`);
    let landed = null, rows = 0;
    if (districts > 0) {
      await page.locator("a.zip__district").first().click();
      await page.waitForURL(/\/members/, { timeout: 10_000 }).catch(() => undefined);
      await page.waitForFunction(() => document.querySelectorAll("li.members-item").length > 0, null, { timeout: 10_000 }).catch(() => undefined);
      landed = page.url();
      rows = await page.locator("li.members-item").count();
      if (!/\/members/.test(landed)) reasons.push(`選挙区のリンクで /members に移らない（${landed}）`);
      if (rows === 0) reasons.push("移った先に議員の行が無い");
    }
    if (r.consoleErrors.length) reasons.push(`console errors: ${r.consoleErrors.join(" | ")}`);
    return { dir: `zip-${slug(code)}`, result: { ...r, code, districts, note, landed, rows, reasons } };
  },
  async "not-found"(page, [p = "/no-such-page-xyz"]) {
    const r = await open(page, origin + p, 404);
    const text = await page.evaluate(() => document.body.innerText);
    const reasons = [];
    if (!text.includes("ページが見つかりません")) reasons.push("定型文「ページが見つかりません」が本文に無い");
    return { dir: `not-found-${slug(p)}`, result: { ...r, note: "status 404 は nginx（本番か docker-web）だけ。vite preview / dev は 200 を返す", reasons } };
  },
};

const run = journeys[journey];
if (!run) {
  console.error(`unknown journey ${journey}. known: ${Object.keys(journeys).join(", ")}`);
  process.exit(2);
}
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.addInitScript(CSP_LISTENER);
let exit = 0;
try {
  const { dir, result } = await run(page, args);
  result.ok = result.reasons.length === 0;
  result.journey = journey;
  result.args = args;
  result.at = new Date().toISOString();
  const target = path.join(out, dir);
  await evidence(page, target, result);
  console.log(`${result.ok ? "pass" : "fail"} ${journey} ${args.join(" ")} → ${target}`);
  for (const why of result.reasons) console.log(`  - ${why}`);
  if (!result.ok) exit = 1;
} catch (err) {
  const target = path.join(out, `${journey}-${slug(args.join("-") || "root")}`);
  await evidence(page, target, { journey, args, ok: false, reasons: [err instanceof Error ? err.message : String(err)] }).catch(() => undefined);
  console.log(`fail ${journey} ${args.join(" ")} → ${target}\n  - ${err instanceof Error ? err.message : String(err)}`);
  exit = 1;
} finally {
  await browser.close();
}
process.exit(exit);
