import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { defaultSessionsFor, LOCAL_SOURCES } from "../src/local-assemblies.ts";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));

/**
 * # **`local-cli.ts` が本当に議会ごとの既定を使っているか**（Issue #901）
 *
 * ## なぜ「`defaultSessionsFor` が 4 を返す」だけでは足りないか
 *
 * **変異を当てて分かった**（2026-09-20）。**`local-cli.ts` の
 * `defaultSessionsFor(target)` を素の `2` に書き換えても、`tsc` も 1,870 件のテストも
 * 1 件も落ちなかった**——**`defaultSessionsFor` 自身のテストは関数を直接呼ぶだけで、
 * CLI がそれを使っているかを一度も見ていなかった。**
 *
 * **これは「等価変異」ではない**（本番の三重が 733 本から 365 本に戻る）。
 * **「テストが何も主張していない」形である**（`docs/WORKING_AGREEMENT.md` の分類 4）。
 *
 * **`local-cli.ts` は import しただけで取得を始める**ので、テストから読み込めない。
 * **だから子プロセスで起動し、`LOCAL_SOURCES` の `run` だけを差し替えて
 * 「いくつの `sessions` で呼ばれたか」を記録させる**（**ネットワークには一切出ない**）。
 *
 * **`node --import` のフックでモジュールを差し替える**ので、`local-cli.ts` 自身は 1 行も変えない。
 */
async function runCli(target: string, extra: string[], fakeRun: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "giinrecord-cli-"));
  const base = pathToFileURL(join(dir, "/")).href;
  // **`LOCAL_SOURCES` の `run` を「sessions を印字して終わる」ものに差し替えるローダ。**
  // **`local-assemblies.ts` の原文の末尾に数行足すだけで、`local-cli.ts` は 1 行も変えない。**
  // **記録したらそこで終わるので、取得にも書き出しにも進まない**（ネットワークに出ない）。
  const loader = [
    'export async function load(url, context, next) {',
    '  const r = await next(url, context);',
    '  if (!url.replace(/\\\\/g, "/").endsWith("src/local-assemblies.ts")) return r;',
    '  const extra = [',
    '    "for (const k of Object.keys(LOCAL_SOURCES)) {",',
    '    "  const s = LOCAL_SOURCES[k];",',
    `    ${JSON.stringify(`  LOCAL_SOURCES[k] = { assembly: s.assembly, run: ${fakeRun} };`)},`,
    '    "}",',
    '  ].join("\\n");',
    '  return { ...r, source: r.source.toString() + "\\n" + extra + "\\n" };',
    '}',
  ].join("\n");
  await writeFile(join(dir, "loader.mjs"), loader);
  const hook = join(dir, "hook.mjs");
  await writeFile(hook, [
    'import { register } from "node:module";',
    `register("./loader.mjs", ${JSON.stringify(base)});`,
  ].join("\n"));
  const { stdout } = await run(
    process.execPath,
    ["--import", "tsx", "--import", pathToFileURL(hook).href, join(repo, "packages/etl/src/local-cli.ts"), target, ...extra],
    { cwd: join(repo, "packages/etl"), timeout: 120_000 },
  );
  return stdout;
}

async function sessionsPassedTo(target: string, extra: string[] = []): Promise<number> {
  const stdout = await runCli(target, extra, "async (o) => { console.log('SESSIONS=' + o.sessions); process.exit(0); }");
  const m = stdout.match(/SESSIONS=(\d+)/);
  assert.ok(m, `CLI が run を呼んでいない: ${stdout.slice(0, 300)}`);
  return Number(m[1]);
}

/**
 * **#901 で 11 議会すべての既定が 2 から動いた**（滋賀が最後の 1 県）。
 *
 * **「測っていない議会は 2 のまま」という行はもう置けない**——**2 のままの議会が 1 つも無い。**
 * **数字だけ 2 → 19 に直して残すと、「2 のまま」という主張だけが嘘になって残る。**
 *
 * **だから議会を全部通す形にした**——**母数つきで、1 議会も飛ばさずに。**
 */
test("#901 `--sessions` を渡さないとき、CLI は議会ごとの既定を使う（16 議会すべて。2 のままの議会は 1 つも無い）", async () => {
  // **これが M9 を殺す検査**——**CLI の中の `defaultSessionsFor(target)` を `2` に書き換えると落ちる**
  const expected: Readonly<Record<string, number>> = {
    mie: 4, tokushima: 16, nara: 14, kochi: 16, shimane: 16, miyagi: 11, tottori: 17,
    saga: 20, aomori: 14, shiga: 19, akita: 29, yamanashi: 18, okinawa: 14, oita: 16, kumamoto: 18, gunma: 12,
  };
  // **母数**（#757）——**`LOCAL_SOURCES` の 16 議会を 1 つ残らず見ている**
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(LOCAL_SOURCES).sort(), "見ていない議会がある");
  assert.equal(Object.keys(expected).length, 16);
  for (const [target, n] of Object.entries(expected)) {
    // **CLI が実際に渡した値**（`defaultSessionsFor` を直に呼ぶのではなく、子プロセスを走らせる）
    const passed = await sessionsPassedTo(target);
    assert.equal(passed, n, `${target} の既定`);
    // **関数の返り値と、CLI が実際に渡した値が同じ**（片方だけ直して食い違う形を塞ぐ）
    assert.equal(passed, defaultSessionsFor(target), `${target}: CLI と関数が食い違う`);
  }
  // **2 のままの議会は 1 つも無い**（#901 で 11 議会すべてを測り終え、山梨・沖縄・大分・熊本・群馬は入れたときに測った）
  assert.deepEqual(Object.entries(expected).filter(([, n]) => n === 2), [], "既定の 2 のままの議会");
});

test("#901 `--sessions N` を渡したときは、既定ではなく N が使われる（既定が N を上書きしない）", async () => {
  assert.equal(await sessionsPassedTo("mie", ["--sessions", "1"]), 1, "明示した 1 が勝つ");
  assert.equal(await sessionsPassedTo("mie", ["--sessions", "7"]), 7, "既定より大きい値も渡せる");
  assert.equal(await sessionsPassedTo("miyagi", ["--sessions", "3"]), 3);
});

/**
 * `runKeepingPublished` 自身のテスト（local-published-sessions.test.ts）は関数を直に呼ぶので、CLI が呼ばなくなっても緑のまま。
 * 1 回目は公開済みの会期を 1 つも返さず、2 回目で終わる。配線が無ければ 2 回目が来ない。
 */
test("#1494 CLI は公開済みの会期を data/ から読み、欠けていれば書かずに範囲を広げて取り直す", async () => {
  const published = JSON.parse(await readFile(join(repo, "data/assemblies/pref-02/sessions.json"), "utf-8")) as unknown[];
  assert.ok(published.length > 0, "公開済みの会期が無い（この検査が空回りする）");
  const stdout = await runCli("aomori", [], `async (o) => {
    globalThis.asked = [...(globalThis.asked ?? []), o.sessions];
    if (globalThis.asked.length === 2) { console.log("ASKED=" + globalThis.asked.join(",")); process.exit(0); }
    return { sessions: [] };
  }`);
  const n = defaultSessionsFor("aomori");
  assert.match(stdout, new RegExp(`^ASKED=${n},${n + published.length}$`, "m"));
});

test("CLI は公開済みの名簿と比べてから書く（名簿が空で返ってきたら、元職にせずその県を止める）", async () => {
  await assert.rejects(
    runCli("miyagi", ["--sessions", "1"], "async () => ({ roster: { members: [], asOf: '2026-12-31' }, rollCalls: [], sessions: [], sources: [] })"),
    /名簿が一度に \d+ 人減った/,
  );
});
