import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import iconv from "iconv-lite";
import { fetchWithRetry, POLITENESS_FLOOR_MS, sleep } from "../../fetch.ts";

/**
 * 地方議会サイト向けの丁寧な取得（#157）。許可ホストの https だけ、同じホストへは間隔を空け、
 * robots.txt の Disallow に当たる URL は取らない。PDF（URL 固定）だけ `.cache/` に置き、HTML は毎回取る。
 */
/** 値と根拠は `fetch.ts`（国会側と同じ下限）。 */
const MIN_INTERVAL_MS = POLITENESS_FLOOR_MS;
const CACHE_DIR = new URL("../../../.cache/", import.meta.url);

export interface RobotsRules {
  /** User-agent: * と giinrecord-etl の Disallow の和。Allow は見ない（保守的に倒す）。 */
  disallow: string[];
}

/** 該当する User-agent ブロックの Disallow を集める。空の Disallow は無視する。 */
export function parseRobots(text: string, agent = "giinrecord-etl"): RobotsRules {
  const disallow: string[] = [];
  let applies = false;
  let sawAgentLine = false;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.replace(/#.*$/, "").trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      // 連続する User-agent 行は同じブロック
      if (!sawAgentLine) applies = false;
      sawAgentLine = true;
      const ua = value.toLowerCase();
      if (ua === "*" || agent.toLowerCase().startsWith(ua)) applies = true;
      continue;
    }
    sawAgentLine = false;
    if (key === "disallow" && applies && value !== "") disallow.push(value);
  }
  return { disallow };
}

/**
 * RFC 9309 §2.2.2 の照合（#894）。`*` は 0 文字以上、末尾の `$` だけが行末への固定、他の文字はすべてリテラル。
 * 末尾の `*` だけを剥がす前方一致では途中の `*` が効かず、鳥取の `/koujisoutatu*.pdf` を「取ってよい」と判定していた。
 * `.` や `(` をメタ文字のまま残すと、当たらないはずの URL まで拒否する。
 */
function disallowPattern(rule: string): RegExp {
  const anchored = rule.endsWith("$");
  const body = anchored ? rule.slice(0, -1) : rule;
  const source = body.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\s\\S]*");
  return new RegExp(`^${source}${anchored ? "$" : ""}`);
}

/**
 * Disallow に 1 つでも当たれば取らない。照合の対象はパスとクエリ（RFC 9309 の path は path + query）。
 * URL として読めないものは判断が付かないので拒否に倒す。
 */
export function isAllowedByRobots(rules: RobotsRules, url: string): boolean {
  let target: string;
  try {
    const u = new URL(url);
    target = `${u.pathname}${u.search}`;
  } catch {
    return false;
  }
  return !rules.disallow.some((rule) => disallowPattern(rule).test(target));
}

export class PoliteFetcher {
  private readonly intervalMs: number;
  private lastFetch = 0;
  private robots: Promise<RobotsRules> | undefined;
  readonly fetched: { url: string; fetchedAt: string }[] = [];

  /** `intervalMs` は、下限より長く空ける必要があるサイトだけが渡す。下限より短くはならない */
  constructor(private readonly host: string, intervalMs = MIN_INTERVAL_MS) {
    this.intervalMs = Math.max(MIN_INTERVAL_MS, intervalMs);
  }

  private assertAllowedHost(url: string): void {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.host !== this.host) throw new Error(`fetch refused (host not allowed): ${url}`);
  }

  /** 間隔は最後の試行が終わった時刻から数える。最初の試行から数えると、再試行の直後に次の URL へ飛ぶ（#1343）。 */
  private async request(url: string): Promise<Response> {
    const gap = Date.now() - this.lastFetch;
    if (gap < this.intervalMs) await sleep(this.intervalMs - gap);
    try {
      return await fetchWithRetry(url);
    } finally {
      this.lastFetch = Date.now();
    }
  }

  private async loadRobots(): Promise<RobotsRules> {
    const res = await this.request(`https://${this.host}/robots.txt`);
    if (res.status === 404) return { disallow: [] };
    if (!res.ok) throw new Error(`robots.txt: HTTP ${res.status}`);
    const text = await res.text();
    // 404 ページを 200 で返すサイトがある。HTML が返ったら robots.txt は無いものとして扱う
    if (/^\s*<!doctype html|^\s*<html/i.test(text)) return { disallow: [] };
    return parseRobots(text);
  }

  private async get(url: string): Promise<Buffer> {
    this.assertAllowedHost(url);
    this.robots ??= this.loadRobots();
    if (!isAllowedByRobots(await this.robots, url)) throw new Error(`fetch refused by robots.txt: ${url}`);
    const res = await this.request(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    this.fetched.push({ url, fetchedAt: new Date().toISOString() });
    return Buffer.from(await res.arrayBuffer());
  }

  /** HTML（UTF-8）。毎回取得。 */
  async text(url: string): Promise<string> {
    return (await this.get(url)).toString("utf-8");
  }

  /**
   * HTML（Shift_JIS）。毎回取得。滋賀県議会（#741）は `charset=shift_jis` で、UTF-8 として読むと氏名も会派名も化ける。
   * 衆議院の名簿（`shugiin-members.ts`）と同じ `iconv-lite` で復号する（依存を増やさない）。
   */
  async textShiftJis(url: string): Promise<string> {
    return iconv.decode(await this.get(url), "Shift_JIS");
  }

  /** PDF などのバイナリ。URL が固定なので `.cache/` にキャッシュする。 */
  async bytes(url: string): Promise<Buffer> {
    this.assertAllowedHost(url);
    await mkdir(CACHE_DIR, { recursive: true });
    const file = new URL(`${createHash("sha1").update(url).digest("hex")}.bin`, CACHE_DIR);
    try { return await readFile(file); } catch { /* miss */ }
    const buf = await this.get(url);
    await writeFile(file, buf);
    return buf;
  }
}
