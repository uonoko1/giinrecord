import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalSource, LocalSourceRun } from "./local-assemblies.ts";

/** いま `data/` に出ている会期の id。まだ一度も書いていない議会は空。 */
export async function publishedSessionIds(dir: string, assemblyId: string): Promise<string[]> {
  try {
    const rows = JSON.parse(await readFile(join(dir, "assemblies", assemblyId, "sessions.json"), "utf8")) as { id: string }[];
    return rows.map((r) => r.id);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/**
 * 公開済みの会期が全部そろうまで、足りない数だけ `sessions` を広げて取り直す（#1494）。
 *
 * `sessions` は「新しいほうから N」なので、会期が 1 つ増えると公開済みの最古が範囲から落ちる。
 * 足りない数しか広げないので、公開済みの最古より前（選挙の向こう）には届かない。
 * 広げても戻らない会期が在れば（一次資料から消えたなど）、書かずに止める。
 */
export async function runKeepingPublished(
  source: LocalSource,
  published: readonly string[],
  opts: { sessions: number; fetchedAt: string; log?: (line: string) => void },
): Promise<LocalSourceRun> {
  let sessions = opts.sessions;
  let before = Infinity;
  for (;;) {
    const run = await source.run({ ...opts, sessions });
    const got = new Set(run.sessions.map((s) => s.sessionId));
    const missing = published.filter((id) => !got.has(id));
    if (missing.length === 0) return run;
    if (missing.length >= before) {
      throw new Error(`${source.assembly.id}: 公開済みの会期が取得できない（--sessions ${sessions} でも戻らない）: ${missing.join(", ")}`);
    }
    before = missing.length;
    opts.log?.(`公開済みの ${missing.length} 会期が範囲の外: ${missing.join(", ")}。--sessions を ${sessions} から ${sessions + missing.length} に広げて取り直す`);
    sessions += missing.length;
  }
}
