import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AssemblySession } from "@seiji-kiroku/shared";
import type { LocalSource, LocalSourceRun } from "./local-assemblies.ts";

/** `rollcalls` は採決の数 */
export type PublishedSession = Pick<AssemblySession, "id" | "rollcalls">;

/** いま `data/` に出ている会期。まだ一度も書いていない議会は空。 */
export async function publishedSessions(dir: string, assemblyId: string): Promise<PublishedSession[]> {
  try {
    const rows = JSON.parse(await readFile(join(dir, "assemblies", assemblyId, "sessions.json"), "utf8")) as AssemblySession[];
    return rows.map(({ id, rollcalls }) => ({ id, rollcalls }));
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
 *
 * 会期がそろっても、公開済みより採決の減った会期が在れば止める。取得部の多くは、取れなかった PDF を飛ばして続ける。
 * 1 会期に PDF が何本もある県で 1 本だけ取れないと、その分の採決が公開データから消えるため。
 * 比べるのは数だけなので、番号の読み違いを直して id が変わるのは通る。
 * 県が採決を取り下げたときは、確かめてから `--sessions` を明示して流す（この検査を通らない）。
 */
export async function runKeepingPublished(
  source: LocalSource,
  published: readonly PublishedSession[],
  opts: { sessions: number; fetchedAt: string; log?: (line: string) => void },
): Promise<LocalSourceRun> {
  let sessions = opts.sessions;
  let before = Infinity;
  for (;;) {
    const run = await source.run({ ...opts, sessions });
    const got = new Map(run.sessions.map((s) => [s.sessionId, s.rollcalls]));
    const missing = published.filter((s) => !got.has(s.id)).map((s) => s.id);
    if (missing.length === 0) {
      const fewer = published.filter((s) => got.get(s.id)! < s.rollcalls);
      if (fewer.length === 0) return run;
      throw new Error(`${source.assembly.id}: 公開済みの採決が減る: ${fewer.map((s) => `${s.id}（${s.rollcalls} → ${got.get(s.id)} 件）`).join(", ")}`);
    }
    if (missing.length >= before) {
      throw new Error(`${source.assembly.id}: 公開済みの会期が取得できない（--sessions ${sessions} でも戻らない）: ${missing.join(", ")}`);
    }
    before = missing.length;
    opts.log?.(`公開済みの ${missing.length} 会期が範囲の外: ${missing.join(", ")}。--sessions を ${sessions} から ${sessions + missing.length} に広げて取り直す`);
    sessions += missing.length;
  }
}
