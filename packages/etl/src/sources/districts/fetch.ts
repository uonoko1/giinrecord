import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fetchWithRetry, HTML_INTERVAL_MS, sleep } from "../../fetch.ts";

const CACHE_DIR = new URL("../../../.cache/", import.meta.url);

/**
 * zip・PDF を取る。UA・再試行・取得間隔は `fetchText` と同じ。置き場は本番の `.cache/` 固定で、`setCacheDirForTest` では動かない。
 * キャッシュが効くのは URL が固定の PDF（総務省の区割りと、参議院の首相の指名の投票結果）だけで、月次で変わる KEN_ALL の zip は呼び手が `noCache` で毎回取る。
 */
export async function fetchBytes(url: string, opts: { noCache?: boolean } = {}): Promise<Buffer> {
  await mkdir(CACHE_DIR, { recursive: true });
  const file = new URL(`${createHash("sha1").update(url).digest("hex")}.bin`, CACHE_DIR);
  if (!opts.noCache) {
    try { return await readFile(file); } catch { /* miss */ }
  }
  const res = await fetchWithRetry(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(file, buf);
  await sleep(HTML_INTERVAL_MS);
  return buf;
}
