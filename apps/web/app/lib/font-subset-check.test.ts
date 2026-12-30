import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

/** 日次の ETL が最後に流す知らせ（`.github/workflows/etl.yml`）。公開は止めないので、ここが黙ると誰も気づかない。 */
function check(names: string[]) {
  const dir = mkdtempSync(path.join(tmpdir(), "font-subset-check-"));
  try {
    mkdirSync(path.join(dir, "members"));
    writeFileSync(path.join(dir, "members/index.json"), JSON.stringify(names.map((name) => ({ name }))));
    const script = path.resolve(import.meta.dirname, "../../scripts/font-subset-check.ts");
    const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", script], { encoding: "utf8", env: { ...process.env, SEIJI_DATA_DIR: dir } });
    return { status, stdout, stderr };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

it("見出しのフォントに無い字の議員が居れば、字と氏名を出して失敗する", () => {
  const { status, stderr } = check(["石井 準一", "𰻞田 一郎"]);
  expect(status).toBe(1);
  expect(stderr).toContain("::error::見出しのフォントに 1 字足りない");
  expect(stderr).toContain("𰻞 U+30EDE");
  expect(stderr).toContain("氏名は 1 人: 𰻞田 一郎。");
});

it("足りていれば成功し、異体字セレクタは字に数えない", () => {
  expect(check(["石井 準一", "櫛\u{E0101}引 ユキ子"]).status).toBe(0);
});

it("議員を 1 人も読めなければ、足りていることにしない", () => {
  expect(check([])).toMatchObject({ status: 1, stderr: expect.stringContaining("議員を読めない") });
});
