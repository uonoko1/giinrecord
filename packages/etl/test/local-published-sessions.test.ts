import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalSource, LocalSourceRun } from "../src/local-assemblies.ts";
import { publishedSessionIds, runKeepingPublished } from "../src/local-published-sessions.ts";

/** 一次資料の index（新しい順）から先頭 N 会期を返す議会。呼ばれた N を記録する。 */
function sourceOf(index: readonly string[]) {
  const asked: number[] = [];
  const source = {
    assembly: { id: "pref-99" },
    run: async ({ sessions }: { sessions: number }) => {
      asked.push(sessions);
      return { sessions: index.slice(0, sessions).map((sessionId) => ({ sessionId })) } as unknown as LocalSourceRun;
    },
  } as unknown as LocalSource;
  return { source, asked };
}
const idsOf = (run: LocalSourceRun) => run.sessions.map((s) => s.sessionId);
const FETCHED = "2026-12-28T00:00:00.000Z";

test("#1494 会期が増えても、公開済みのいちばん古い会期が残る", async () => {
  const { source, asked } = sourceOf(["2026-09", "2026-06", "2026-02", "2023-05", "2023-02"]);
  const run = await runKeepingPublished(source, ["2026-06", "2026-02", "2023-05"], { sessions: 3, fetchedAt: FETCHED });
  // 選挙の前（2023-02）までは広げない
  assert.deepEqual(idsOf(run), ["2026-09", "2026-06", "2026-02", "2023-05"]);
  assert.deepEqual(asked, [3, 4]);
});

test("#1494 公開済みがそろっていれば取り直さない", async () => {
  const { source, asked } = sourceOf(["2026-06", "2026-02", "2023-05"]);
  await runKeepingPublished(source, ["2026-06", "2026-02"], { sessions: 2, fetchedAt: FETCHED });
  assert.deepEqual(asked, [2]);
});

test("#1494 一次資料から消えた会期が在れば、書かずに止める（会期の名前を出す）", async () => {
  const { source } = sourceOf(["2026-09", "2026-06", "2026-02"]);
  await assert.rejects(
    runKeepingPublished(source, ["2026-06", "2026-02", "2023-05"], { sessions: 3, fetchedAt: FETCHED }),
    /pref-99.*2023-05/,
  );
});

test("#1494 公開済みの会期は data/ から読む。未公開の議会は空で、壊れたファイルは空にしない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "giinrecord-published-"));
  assert.deepEqual(await publishedSessionIds(dir, "pref-99"), []);
  await mkdir(join(dir, "assemblies", "pref-99"), { recursive: true });
  const file = join(dir, "assemblies", "pref-99", "sessions.json");
  await writeFile(file, JSON.stringify([{ id: "b" }, { id: "a" }]));
  assert.deepEqual(await publishedSessionIds(dir, "pref-99"), ["b", "a"]);
  await writeFile(file, "{");
  await assert.rejects(publishedSessionIds(dir, "pref-99"));
});
