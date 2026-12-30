import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** テストから外へ出る通信を止める仕組み（`scripts/test/offline.ts`）が、実際に赤くすること。行き先は実在しない名前 */
const guard = new URL("../../../scripts/test/offline.ts", import.meta.url).href;

/** この検査を流しているプロセスの記録に混ざらないよう、仕組みを初めから入れ直して走らせる */
function runGuarded(script: string): { status: number | null; stderr: string } {
  const env = { ...process.env, NODE_OPTIONS: "", NODE_TEST_CONTEXT: undefined, OFFLINE_LOG: undefined } as unknown as NodeJS.ProcessEnv;
  return spawnSync(process.execPath, ["--import", guard, "--input-type=module", "-e", script], { encoding: "utf8", env });
}

const FETCH = `await fetch("https://example.invalid/").catch(() => {});`;

for (const [name, script, to] of [
  ["取得の失敗を受け止めて先へ進んでも", FETCH, "example.invalid:443"],
  ["子プロセスの node からでも", `(await import("node:child_process")).spawnSync(process.execPath, ["--input-type=module", "-e", ${JSON.stringify(FETCH)}]);`, "example.invalid:443"],
  ["シェルの curl からで、失敗が握りつぶされても", `(await import("node:child_process")).spawnSync("bash", ["-c", "curl -s https://example.invalid/ || true"]);`, "curl -s https://example.invalid/"],
  ["gh からでも", `(await import("node:child_process")).spawnSync("gh", ["api", "user"]);`, "gh api user"],
] as const) {
  test(`外へ出ようとしたら、${name}赤くなり、行き先が出る`, () => {
    const { status, stderr } = runGuarded(script);
    assert.equal(status, 1, stderr);
    assert.ok(stderr.includes(to), stderr);
  });
}

test("この機械の中への通信は止めない（node と curl）", () => {
  const { status, stderr } = runGuarded(`
    import { execFile } from "node:child_process"; import { createServer } from "node:http"; import { once } from "node:events"; import { promisify } from "node:util";
    const server = createServer((_, res) => res.end("ok")).listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port + "/";
    const bodies = [await (await fetch(url)).text(), (await promisify(execFile)("curl", ["-s", url])).stdout];
    server.closeAllConnections(); server.close();
    if (bodies.join() !== "ok,ok") throw new Error("届かない: " + bodies);
  `);
  assert.equal(status, 0, stderr);
});

test("web のテストも、同じ記録を見て赤くする", () => {
  const setup = readFileSync(new URL("../../../apps/web/vitest.setup.ts", import.meta.url), "utf8");
  assert.match(setup, /afterAll\(\(\) => expect\(takeOutsideConnections\(\)[^;]*\.toEqual\(\[\]\)\);/);
});
