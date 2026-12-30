import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const workflow = readFileSync(fileURLToPath(new URL("../../../.github/workflows/deploy-site.yml", import.meta.url)), "utf8");

/** deploy-site.yml の rsync の step の `run: |` の中身 */
function deployScript(): string {
  const step = workflow.slice(workflow.indexOf("- name: rsync static site to VPS"), workflow.indexOf("- name: Summary"));
  const [, body] = step.split("run: |\n");
  assert.ok(body, "rsync の step が見つからない");
  return body.replace(/^ {10}/gm, "");
}

// 送り先を手元のディレクトリに替えるだけで、転送は本物の rsync がする。転送 1 回ごとに配信中の中身を書き出す。
const FAKE_RSYNC = `#!/usr/bin/env bash
set -euo pipefail
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    u@h:*) args+=("$LIVE/\${1#u@h:}") ;;
    *) args+=("$1") ;;
  esac
  shift
done
PATH="$REAL_PATH" rsync "\${args[@]}" >/dev/null
(cd "$LIVE/site" && echo "$(cat index.html) | $(ls assets | xargs)") >> "$LOG"
`;

test("リリースの途中でも、配信中の HTML が読む部品は必ず在る", () => {
  const dir = mkdtempSync(join(tmpdir(), "deploy-order-"));
  try {
    const put = (path: string, text: string) => {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    put("live/site/index.html", "app-old.js");
    put("live/site/assets/app-old.js", "old");
    put("live/site/gone.html", "消えるページ");
    put("live/site/.well-known/keep", "証明書の更新が使う");
    put("work/site/index.html", "app-newer.js");
    put("work/site/assets/app-newer.js", "newer");
    put("bin/rsync", FAKE_RSYNC);
    chmodSync(join(dir, "bin/rsync"), 0o755);

    execFileSync("bash", ["-eo", "pipefail", "-c", deployScript()], {
      cwd: join(dir, "work"),
      env: {
        PATH: `${join(dir, "bin")}:${process.env.PATH}`,
        REAL_PATH: process.env.PATH,
        HOME: join(dir, "home"),
        LIVE: join(dir, "live"),
        LOG: join(dir, "log"),
        SSH_KEY: "k",
        KNOWN_HOSTS: "k",
        USER: "u",
        HOST: "h",
        TARGET_DIR: "site",
      },
    });

    assert.deepEqual(readFileSync(join(dir, "log"), "utf8").trim().split("\n"), [
      "app-old.js | app-newer.js app-old.js",
      "app-newer.js | app-newer.js",
    ]);
    assert.equal(readFileSync(join(dir, "live/site/.well-known/keep"), "utf8"), "証明書の更新が使う");
    assert.throws(() => readFileSync(join(dir, "live/site/gone.html")), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("古い部品を消すのは、HTML を置き終えてから", () => {
  const deletes = deployScript().match(/--delete\S*/g);
  assert.deepEqual(deletes, ["--delete-after"]);
});
