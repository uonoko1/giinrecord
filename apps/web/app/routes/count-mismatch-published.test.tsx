import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { Assembly } from "@seiji-kiroku/shared";
import type { LocalAssemblyMeta } from "../lib/data-contract";
import { defaultDataDir, readAssemblies, readLocalAssemblyMetas } from "../lib/data-files";
import { countMismatchSummary } from "../lib/count-mismatch";
import { CoveragePage } from "./coverage";
import { billsBySession, dataset } from "../test-fixtures/dataset";

/**
 * #826 の本丸: **本番の `data/` に書いた突き合わせの結果が、画面にも出ていること。**
 *
 * **fixture だけだと、ETL が書いた欄と画面のつなぎが切れても緑のままになる**——
 * **それが #800 で実際に起きていたこと**（`meta.lossyNameMatches` を 11 県すべてに書いたのに
 * `grep -rn lossyNameMatches apps/web` が 0 件だった）。
 *
 * **本番の食い違いは今 0 件である**（下で数える）。**だから「該当が 1 件以上ある」を前提にできない。**
 * **代わりに母数が画面に出ていることを見る**——**#757 の言う「0 件」は「見た上での 0」でなければ
 * 意味が無く、それを担保するのは母数だけだから。**
 */

const DATA = defaultDataDir();

async function realLocalMetas(): Promise<LocalAssemblyMeta[]> {
  const metas = await readLocalAssemblyMetas(DATA);
  expect(metas, "assemblies/index.json が読めない").not.toBeNull();
  return metas ?? [];
}

const SECTION = "記号の数と公表された賛成者数・反対者数の突き合わせ";

async function renderCoverage(metas: LocalAssemblyMeta[]) {
  const assemblies = (await readAssemblies(DATA)) as Assembly[];
  render(
    <MemoryRouter>
      <CoveragePage data={{ ...dataset, assemblies }} billsBySession={billsBySession} localMetas={metas} />
    </MemoryRouter>,
  );
}

/** 原本の賛成者数の欄が 31、賛成の記号が 32（2026-12-29 に PDF の画像で確認） */
const KNOWN = "pref-19-2026-12-20261217-議第22号";
/** 原本の欄が記号と合わない（2026-12-29 に PDF の画像で確認）。第21号は除斥の 1 人を賛成に数え、第35〜40号は「承認」した人数を継続審査の欄に書いている */
const KNOWN_KUMAMOTO = ["第21号", "第35号", "第36号", "第37号", "第38号", "第39号", "第40号"].map((n) => `pref-43-2024-09-20241004-知事提出議案${n}`);

describe("#826 本番データ: 記号の数と公表値の突き合わせが画面に出る", () => {
  it("16 県すべての meta.json に countChecked がある（前提の確認。無ければ以降の検査は空回りしている）", async () => {
    const metas = await realLocalMetas();
    const local = metas.filter((m) => m.assemblyId.startsWith("pref-"));
    expect(local.length).toBe(16);
    for (const m of local) expect(countMismatchSummary(m), `${m.assemblyId} に countChecked が無い`).not.toBeNull();
  });

  it("本番の食い違いは山梨の 1 件と熊本の 7 件だけで、画面の集計は meta.json の値そのまま", async () => {
    const local = (await realLocalMetas()).filter((m) => m.assemblyId.startsWith("pref-"));
    // 件数は会期が増えれば動くので固定しない。測った範囲の件数は ETL の `local-count-mismatches.test.ts` が固定する
    for (const m of local) {
      const known = m.assemblyId === "pref-19" ? [KNOWN] : m.assemblyId === "pref-43" ? KNOWN_KUMAMOTO : [];
      expect(countMismatchSummary(m), m.assemblyId).toMatchObject({ ...m.countChecked, mismatches: known.length });
      expect((m.countMismatches ?? []).map((x) => x.rollCallId), `${m.assemblyId}: 食い違った採決`).toEqual(known);
      expect(m.countChecked.rows, `${m.assemblyId}: 突き合わせの母数は採決の数`).toBe(m.counts.rollcalls);
    }
    // 測ったとき（2026-12-29）の母数より減っていたら、過去の採決が消えている
    expect(local.reduce((n, m) => n + m.countChecked.rows, 0)).toBeGreaterThanOrEqual(5175);
  });

  it("**母数の 3 つの内訳の和が母数になる**（黙って母数から外していない。県ごとにも）", async () => {
    const local = (await realLocalMetas()).filter((m) => m.assemblyId.startsWith("pref-"));
    // **#757。「突き合わせたのは N 件」だけ出して残りを黙って落とすと、N は意味を持たない**
    expect(local.length, "母数（議会の数）").toBe(16);
    for (const m of local) {
      const s2 = countMismatchSummary(m)!;
      expect(s2.checked + s2.noCounts + s2.unreadableCells, `${m.assemblyId}`).toBe(s2.rows);
      expect(s2.rows, `${m.assemblyId}: 採決 0 件`).toBeGreaterThan(0);
    }
  });

  it("/coverage に、本番の母数と食い違い（8 件）と未突合の内訳が出る", async () => {
    const metas = await realLocalMetas();
    await renderCoverage(metas);
    const section = screen.getByRole("region", { name: SECTION });
    const total = (f: (m: LocalAssemblyMeta) => number) => metas.filter((m) => m.assemblyId.startsWith("pref-")).reduce((n, m) => n + f(m), 0).toLocaleString("ja-JP");
    expect(section).toHaveTextContent(`突き合わせたのは ${total((m) => m.countChecked.checked)} 件`);
    expect(section).toHaveTextContent("食い違ったのは 8 件です");
    // **突き合わせなかった件数の内訳も出す**（黙って母数から外さない）
    expect(section).toHaveTextContent(`${total((m) => m.countChecked.noCounts)} 件は賛成者数・反対者数が PDF にそろって書かれていない`);
    expect(section).toHaveTextContent(`${total((m) => m.countChecked.unreadableCells)} 件は賛成・反対のどちらにも数えられない記号（継続審査・棄権・読み取れない欄など）がある`);
    const block = within(section).getByTestId("coverage-count-mismatch-pref-19");
    expect(within(block).getByRole("link", { name: KNOWN })).toHaveAttribute("href", `/assemblies/pref-19/rollcalls/${KNOWN}`);
  });
  it("本番に食い違いが出たら、その議会のブロックが画面に出る（佐賀は今 0 件なので、本番の meta に 1 行足して確かめる）", async () => {
    const metas = await realLocalMetas();
    const saga = metas.find((m) => m.assemblyId === "pref-41");
    expect(saga, "pref-41 の meta.json が読めない").toBeDefined();
    // **本番のファイルは書き換えない。** 読み込んだ値のコピーに、山梨と同じ形の行を 1 つ足す
    const withOne: LocalAssemblyMeta[] = metas.map((m) =>
      m.assemblyId === "pref-41"
        ? ({ ...m, countMismatches: [{ rollCallId: "pref-41-2026-06-teirei-list06680-20260701-甲第36号議案", counted: { yes: 37, no: 0 }, published: { yes: 36, no: 0 } }] } as LocalAssemblyMeta)
        : m,
    );
    await renderCoverage(withOne);
    const section = screen.getByRole("region", { name: SECTION });
    const block = within(section).getByTestId("coverage-count-mismatch-pref-41");
    expect(block).toHaveTextContent("37");
    expect(block).toHaveTextContent("36");
    expect(within(block).getByRole("link", { name: /甲第36号議案/ })).toHaveAttribute(
      "href",
      "/assemblies/pref-41/rollcalls/pref-41-2026-06-teirei-list06680-20260701-甲第36号議案",
    );
  });
});
