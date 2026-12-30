import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// 回帰テスト（Issue #11）: "Run ETL" ステップは `pnpm etl ... | tee etl.log` とパイプしているため、
// GitHub Actions 既定の `bash -e {0}`（pipefail なし）では ETL の非0終了が tee の exit 0 に隠れる。
// `shell: bash` を明示すると `bash --noprofile --norc -eo pipefail {0}` になり、ETL の失敗でステップが失敗する。
const here = dirname(fileURLToPath(import.meta.url));
const workflow = readFileSync(resolve(here, "../../../.github/workflows/etl.yml"), "utf8");

function stepBlock(name: string): string {
  const start = workflow.indexOf(`- name: ${name}`);
  assert.ok(start >= 0, `step "${name}" not found`);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/\n\s*- (name|uses|run|id):/);
  return rest.slice(0, next < 0 ? undefined : next);
}

test("etl.yml: piped Run ETL step enables pipefail via shell: bash", () => {
  const block = stepBlock("Run ETL");
  assert.match(block, /\| tee etl\.log/);
  assert.match(block, /^\s*shell: bash\s*$/m, "Run ETL step must declare `shell: bash` so that pipefail applies");
});

test("bash -eo pipefail propagates non-zero exit through tee (sanity of the fix)", () => {
  const script = "false | tee /dev/null";
  const without = spawnSync("bash", ["-e", "-c", script]);
  const withPipefail = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script]);
  assert.equal(without.status, 0); // documents the trap
  assert.notEqual(withPipefail.status, 0);
});

/** 既定の回次を workflow にも書くと、片方だけ直して古い回次のまま動き続ける（#1643。第222回が 85 日間 1 件も出なかった）。 */
test("etl.yml: 日次の回次を workflow に書かず、ETL の既定に任せる", () => {
  const line = stepBlock("Run ETL").split("\n").find((l) => /^\s*SESSIONS:/.test(l)) ?? "";
  assert.match(line, /^\s*SESSIONS: \$\{\{ github\.event\.inputs\.sessions \}\}\s*$/);
});

test("etl.yml: 会期一覧との照合は、公開を待つ step のあと、失敗 Issue を立てる step の前に、条件なしで走る（#1643）", () => {
  const steps = [...workflow.matchAll(/^      - name: (.+)$/gm)].map((m) => m[1]);
  const at = steps.findIndex((s) => s.startsWith("召集された国会が data/ に入っているか"));
  assert.equal(steps[at - 1], "Wait for data PR merge, then deploy");
  assert.equal(steps[at + 1], "付託先に未確認の委員会名が無いか");
  assert.equal(steps[at + 2], "見出しのフォントに無い字が data/ に無いか");
  assert.equal(steps[at + 3], "Open failure Issue (deduped by title)");
  const block = stepBlock(steps[at]);
  assert.match(block, /src\/session-check-cli\.ts/);
  assert.doesNotMatch(block, /^\s*(?:if|continue-on-error):/m);
});

test("etl.yml: 付託先とフォントの確認は、会期一覧との照合が赤でも走り、赤を隠さない", () => {
  assert.match(stepBlock("召集された国会が data/ に入っているか"), /^\s*id: sessions$/m);
  for (const [name, script] of [
    ["付託先に未確認の委員会名が無いか", "src/bill-referral-check-cli.ts"],
    ["見出しのフォントに無い字が data/ に無いか", "/app/apps/web/scripts/font-subset-check.ts"],
  ]) {
    const block = stepBlock(name);
    assert.ok(block.split("\n").some((l) => l.trim() === `giinrecord-etl:ci --import tsx ${script}`), `${name}: ${script} を流していない`);
    assert.match(block, /^\s*if: \$\{\{ !cancelled\(\) && steps\.sessions\.outcome != 'skipped' \}\}$/m);
    assert.doesNotMatch(block, /^\s*continue-on-error:/m);
  }
});

/**
 * Issue #294: 作り直しのキャッシュ（ETL_CACHE_CLOSED_SESSIONS）は **rebuild の経路にだけ**立てる。
 *
 * 日次 cron にまで立つと、過去回次に後から追記が入ったときそれを取り逃す
 * （追記が起きないことは 11 回次 × 24 時間の観測でしか確かめていない）。
 * 日次 ETL の鮮度の振る舞いを変えないことが、この変更の最優先の制約である。
 */
test("etl.yml: ETL_CACHE_CLOSED_SESSIONS は rebuild=yes のときだけ立つ", () => {
  const block = stepBlock("Run ETL");
  assert.match(block, /ETL_CACHE_CLOSED_SESSIONS:/, "Run ETL に ETL_CACHE_CLOSED_SESSIONS が無い");
  // rebuild 入力が "yes" のときだけ "1"、それ以外は空文字（= 無効）になる式であること。
  const line = block.split("\n").find((l) => l.includes("ETL_CACHE_CLOSED_SESSIONS:")) ?? "";
  assert.match(line, /inputs\.rebuild/, "rebuild 入力に紐づいていない（cron でも立ってしまう）");
  assert.match(line, /==\s*'yes'/, "rebuild == 'yes' 以外でも立つ可能性がある");
  assert.match(line, /&&\s*'1'/, "有効化する値は '1' であること（fetch.ts の判定と一致させる）");
});

test("etl.yml: 日次 cron には rebuild 入力が無く、キャッシュは無効のまま", () => {
  // schedule 実行では github.event.inputs.rebuild が空なので、上の式は '' に評価される。
  // '' は fetch.ts の cacheClosedSessionsEnabled()（=== "1"）で false になる。
  assert.match(workflow, /schedule:/);
  const block = stepBlock("Run ETL");
  const line = block.split("\n").find((l) => l.includes("ETL_CACHE_CLOSED_SESSIONS:")) ?? "";
  // GitHub Actions の三項相当は `cond && 'A' || 'B'`。rebuild でないときに落ちる先が
  // 空文字であること（= 無効）を固定する。ここが '1' だと cron でもキャッシュが効いてしまう。
  const fallback = line.match(/\|\|\s*('[^']*')\s*\}\}/)?.[1];
  assert.equal(fallback, "''", `rebuild でないときの値は空文字であること（実際: ${fallback}）`);
});

/**
 * Issue #1408: buildx の起動で Docker Hub のログインが拒否されると、その夜の ETL が丸ごと止まる
 * （run 49903751549）。1 回目を continue-on-error にし、失敗したときだけ logout して匿名で起動し直す。
 * 2 回目は continue-on-error にしない（もう一度落ちたら job を失敗させ、失敗 Issue を開く）。
 */
function steps(): string[] {
  const body = workflow.slice(workflow.indexOf("\n    steps:\n"));
  return body.split(/\n(?=      - )/).slice(1);
}

test("etl.yml: buildx の起動が失敗したら docker logout してから起動し直す", () => {
  const all = steps();
  const failed = /^\s*(- )?if: (\$\{\{\s*)?steps\.buildx\.outcome == 'failure'(\s*\}\})?\s*$/m;
  const isBuildx = (s: string) => /uses: docker\/setup-buildx-action@/.test(s);

  const first = all.findIndex((s) => isBuildx(s) && /^\s*(- )?id: buildx\s*$/m.test(s));
  assert.ok(first >= 0, "id: buildx の setup-buildx-action ステップが無い");
  assert.match(all[first], /^\s*(- )?continue-on-error: true\s*$/m, "1 回目の buildx が continue-on-error でない");

  const logout = all.findIndex((s, i) => i > first && /docker logout/.test(s));
  assert.ok(logout >= 0, "1 回目の buildx のあとに docker logout ステップが無い");
  assert.match(all[logout], failed, "docker logout が buildx の失敗時だけに絞られていない");

  const retry = all.findIndex((s, i) => i > logout && isBuildx(s));
  assert.ok(retry >= 0, "logout のあとに 2 回目の setup-buildx-action が無い");
  assert.match(all[retry], failed, "2 回目の buildx が buildx の失敗時だけに絞られていない");
  assert.doesNotMatch(all[retry], /^\s*(- )?continue-on-error:/m, "2 回目の buildx の失敗は job を失敗させること");

  const build = all.findIndex((s) => /uses: docker\/build-push-action@/.test(s));
  assert.ok(retry < build, "buildx の起動と再試行は build-push-action より前に置く");
});
