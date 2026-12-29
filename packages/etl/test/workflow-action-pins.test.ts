import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

type Scan = { pinned: string[]; local: string[]; bad: string[] };

const LOCAL = /^\s*(?:- )?uses: (\.\/\S+)$/;
const PINNED = /^\s*(?:- )?uses: ([\w.-]+\/[\w./-]+@[0-9a-f]{40}) # v\d+\.\d+\.\d+$/;
const PINNED_DOCKER = /^\s*(?:- )?(?:uses|image): (docker:\/\/[^\s@]+@sha256:[0-9a-f]{64})(?: #.*)?$/;

/**
 * YAML では同じ `uses` を引用符・フロー形・アンカー・複数行でも書ける。形を数え上げて読むと、
 * 数え漏らした形のタグ参照が黙って通る。だから `uses` か `docker://` を含む行は、
 * 認めた 3 つの形のどれかでなければ全部違反にする。
 */
function scan(text: string): Scan {
  const out: Scan = { pinned: [], local: [], bad: [] };
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (/^\s*#/.test(line) || !/\buses\b|docker:\/\//.test(line)) continue;
    const pinned = line.match(PINNED) ?? line.match(PINNED_DOCKER);
    const local = line.match(LOCAL);
    if (pinned) out.pinned.push(pinned[1]);
    else if (local) out.local.push(local[1]);
    else out.bad.push(line.trim());
  }
  return out;
}

/** 追跡前のファイルも含める（足したばかりの workflow を手元の実行で見落とさない）。 */
function actionFiles(): string[] {
  const all = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  }).split("\0");
  return [...new Set(all)].filter(
    (f) => /^\.github\/workflows\/[^/]+\.ya?ml$|(^|\/)action\.ya?ml$/.test(f) && existsSync(resolve(root, f)),
  );
}

test("外部の action はすべてコミットの完全な SHA で固定され、正確な版がコメントに在る", () => {
  const files = actionFiles();
  const scans = files.map((f) => ({ f, ...scan(readFileSync(resolve(root, f), "utf8")) }));
  const bad = scans.flatMap((s) => s.bad.map((line) => `${s.f}: ${line}`));
  assert.deepEqual(
    bad,
    [],
    "`uses: owner/repo@<40 桁の SHA> # vX.Y.Z` の形で書く。" +
      "SHA は `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha` で引ける",
  );
  // 走査が痩せて 0 件になっても緑、を防ぐ下限（2026-12-29 の実測: 16 ファイル・65 か所）
  const pinned = scans.flatMap((s) => s.pinned).length;
  assert.ok(files.length >= 15, `読めた workflow が ${files.length} 本しか無い`);
  assert.ok(pinned >= 55, `固定された uses が ${pinned} か所しか読めていない`);
});

const SHA = "11d5960a326750d5838078e36cf38b85af677262";
const DIGEST = "a".repeat(64);

test("固定の判定: 認める形", () => {
  for (const line of [
    `      - uses: actions/checkout@${SHA} # v4.4.0`,
    `        uses: actions/cache/restore@${SHA} # v4.3.0`,
    `    uses: owner/repo/.github/workflows/x.yml@${SHA} # v1.0.0`,
    `      - uses: docker://alpine@sha256:${DIGEST}`,
    `  image: docker://alpine:3.20@sha256:${DIGEST}`,
  ]) {
    const r = scan(line);
    assert.deepEqual([r.pinned.length, r.bad], [1, []], line);
  }
  assert.deepEqual(scan("    uses: ./.github/workflows/build-site.yml").local, ["./.github/workflows/build-site.yml"]);
  assert.deepEqual(scan("      # - uses: actions/checkout@v4"), { pinned: [], local: [], bad: [] });
});

test("固定の判定: 書き方を変えてもタグ参照は通らない", () => {
  for (const text of [
    "      - uses: actions/checkout@v4",
    "      - uses: actions/checkout@v4.4.0 # v4.4.0",
    "      - uses: actions/checkout@main",
    "      - uses: actions/checkout",
    `      - uses: actions/checkout@${SHA.slice(0, 7)} # v4.4.0`,
    `      - uses: actions/checkout@${SHA}`,
    `      - uses: actions/checkout@${SHA} # v4`,
    `      - uses: actions/checkout@v4 # ${SHA}`,
    '      - uses: "actions/checkout@v4"',
    "      - uses: 'actions/checkout@v4'",
    '      - "uses": actions/checkout@v4',
    "      -   uses: actions/checkout@v4",
    "      - uses : actions/checkout@v4",
    "      - { uses: actions/checkout@v4 }",
    "      - {name: x, uses: actions/checkout@v4}",
    "      - uses: &co actions/checkout@v4",
    "      - uses: >-\n          actions/checkout@v4",
    "      - ? uses\n        : actions/checkout@v4",
    "    uses: owner/repo/.github/workflows/x.yml@v1",
    "      - uses: docker://alpine:3.20",
    '  image: "docker://alpine:3.20"',
    "      - uses: actions/checkout@v4\r",
  ]) {
    assert.equal(scan(text).bad.length, 1, text);
  }
});
