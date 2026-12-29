import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { Assembly } from "@seiji-kiroku/shared";
import type { LocalAssemblyMeta } from "../lib/data-contract";
import { defaultDataDir, readAssemblies, readLocalAssemblyMetas } from "../lib/data-files";
import { SEATS_CHANGED_FLAG, sessionRosterCoverageSummary } from "../lib/session-roster-coverage";
import { CoveragePage } from "./coverage";
import { billsBySession, dataset } from "../test-fixtures/dataset";

/**
 * **#951 の本丸**: **ETL が `meta.json` に書いた痕跡が、画面にも出ていること。**
 *
 * **`data/assemblies/pref-{2桁}/meta.json` はバンドルもされず `/data/` でも配信されない。**
 * **`git clone` した人しか読めない**——**それが #800 で実際に起きたこと**
 * （`lossyNameMatches` を 11 県すべてに書いたのに `grep -rn lossyNameMatches apps/web` が 0 件）。
 *
 * **本番の印は今 0 件である**（下で数える）。**だから「該当が 1 件以上ある」を前提にできない。**
 * **代わりに母数が画面に出ていることを見る**（#757）。
 * **印が付いた場合の画面は、本番の値のコピーに 1 行足して確かめる**（**本番のファイルは書き換えない**）。
 */

const DATA = defaultDataDir();

async function realLocalMetas(): Promise<LocalAssemblyMeta[]> {
  const metas = await readLocalAssemblyMetas(DATA);
  expect(metas, "assemblies/index.json が読めない").not.toBeNull();
  return metas ?? [];
}

const SECTION = "古い会期に今の議員名簿を当てていないか";

async function renderCoverage(metas: LocalAssemblyMeta[]) {
  const assemblies = (await readAssemblies(DATA)) as Assembly[];
  render(
    <MemoryRouter>
      <CoveragePage data={{ ...dataset, assemblies }} billsBySession={billsBySession} localMetas={metas} />
    </MemoryRouter>,
  );
}

describe("#951 本番データ: 会期ごとの名簿の写り方が画面に出る", () => {
  it("11 県すべての meta.json に sessionRosterCoverage がある（前提の確認。無ければ以降の検査は空回りしている）", async () => {
    const metas = await realLocalMetas();
    const local = metas.filter((m) => m.assemblyId.startsWith("pref-"));
    expect(local.length).toBe(12);
    for (const m of local) expect(sessionRosterCoverageSummary(m), `${m.assemblyId} に sessionRosterCoverage が無い`).not.toBeNull();
  });

  /**
   * **本番の母数と印の件数を固定する**（#757。**「数えていない」と区別する**）。
   *
   * **実測 2026-12-29**: **12 議会 / 137 会期。`seatsChanged` の最大は 5（滋賀。#901 で 2 → 19 会期）で、
   * 印（10 以上）は 0 件。** **#901 が会期を広げると、ここが動いて数え直しを強制する。**
   *
   * ## ⚠ **この docblock は `96 会期` のまま 23 会期ぶん腐っていた**（#1033 の 3 巡目レビューが見つけた）
   *
   * **下の `toEqual` は当時 `sessions: 119` を要求していたので、assert と docblock が食い違っていた。**
   * **#1007 が `local-session-roster-coverage.test.ts` で直したのと寸分違わぬ形が、
   * 「本番 `data/` から数え直しているので安全」と名指しして対象外にした所に在った。**
   * **`packages/etl/test/seats-changed-line-numbers.test.ts` が
   * 「`N 議会 … N 会期` と書いた所すべての N が実測と一致する」を見るようにしたので、
   * 次に腐ったら落ちる。**
   */
  it("本番の印は 0 件で、画面の集計は meta.json の値そのまま", async () => {
    const local = (await realLocalMetas()).filter((m) => m.assemblyId.startsWith("pref-"));
    expect(local.length).toBe(12);
    for (const m of local) {
      const s = sessionRosterCoverageSummary(m)!;
      const seats = m.sessionRosterCoverage.map((r) => r.seatsChanged);
      expect({ sessions: s.sessions, max: s.maxSeatsChanged, rosterSize: s.rosterSize }, m.assemblyId)
        .toEqual({ sessions: m.sessions.length, max: Math.max(...seats), rosterSize: m.counts.members });
    }
    // 測ったとき（2026-12-29）の会期数より減っていたら、過去の会期が消えている
    expect(local.reduce((n, m) => n + m.sessions.length, 0)).toBeGreaterThanOrEqual(137);
    // **本丸**: 印の付く会期は 0 件（増えたら、名簿か氏名の寄せを疑う）
    expect(local.flatMap((m) => sessionRosterCoverageSummary(m)!.flagged.map((r) => `${m.assemblyId} ${r.sessionId}: ${r.seatsChanged}`))).toEqual([]);
  });

  it("/coverage に、本番の母数（会期の数）と「印の付いた会期は無い」が出る", async () => {
    const metas = await realLocalMetas();
    const rows = metas.filter((m) => m.assemblyId.startsWith("pref-")).flatMap((m) => m.sessionRosterCoverage);
    await renderCoverage(metas);
    const section = screen.getByRole("region", { name: SECTION });
    // **母数が出ていること**（#757。「0 件」は「見た上での 0」でなければ意味が無い）
    expect(section).toHaveTextContent(`いま数えたのは ${rows.length.toLocaleString("ja-JP")} 会期`);
    // **今までに起きた最大も出す**（「入れ替わりは無い」と読ませない）
    expect(section).toHaveTextContent(`入れ替わりがいちばん多い会期でも ${Math.max(...rows.map((r) => r.seatsChanged))} 人`);
    expect(within(section).getByTestId("coverage-session-roster-none")).toHaveTextContent(`入れ替わりが ${SEATS_CHANGED_FLAG} 人以上の会期はありません`);
    // **推定を書いていない**（#569）——**「選挙」や「同一人物」と断定しない**
    expect(section).toHaveTextContent("誰と誰が入れ替わったかは書きません");
    expect(section).toHaveTextContent("選挙があったとも書きません");
  });

  /**
   * **印が付いたときに画面に出ること**——**今 0 件なので、本番の値のコピーに 1 行足して確かめる。**
   * **足すのは #950 が奈良で測った形**（41 人中 17 人が入れ替わった 2022 年の会期）。
   */
  it("境をまたいだ会期が出たら、その議会のブロックが画面に出る（奈良の 17 人を足して確かめる）", async () => {
    const metas = await realLocalMetas();
    const nara = metas.find((m) => m.assemblyId === "pref-29");
    expect(nara, "pref-29 の meta.json が読めない").toBeDefined();
    // **本番のファイルは書き換えない。** 読み込んだ値のコピーに、#950 が測った形の行を 1 つ足す
    const withOne: LocalAssemblyMeta[] = metas.map((m) =>
      m.assemblyId === "pref-29"
        ? ({
            ...m,
            sessionRosterCoverage: [
              ...m.sessionRosterCoverage,
              { sessionId: "2022-09", date: "2022-10-12", rollcalls: 4, votes: 164, rosterSeen: 23, rosterAbsent: 17, unmatchedNames: 17, unmatchedVotes: 68, seatsChanged: 17 },
            ],
          } as LocalAssemblyMeta)
        : m,
    );
    await renderCoverage(withOne);
    const section = screen.getByRole("region", { name: SECTION });
    const block = within(section).getByTestId("coverage-session-roster-pref-29");
    expect(block).toHaveTextContent("2022-09");
    expect(block).toHaveTextContent("17");
    // **母数（この議会の会期数と名簿の人数）も一緒に出る**（#757）
    expect(block).toHaveTextContent(`この議会の ${nara!.sessionRosterCoverage.length + 1} 会期のうち`);
    expect(block).toHaveTextContent(`名簿は ${nara!.counts.members} 人`);
    // **またいでいない議会のブロックは出ない**（**否定的対照**。全議会に出るなら何も言っていない）
    expect(within(section).queryByTestId("coverage-session-roster-pref-24")).toBeNull();
    expect(within(section).queryByTestId("coverage-session-roster-none")).toBeNull();
  });

  /**
   * **評価・推測を書かない**（絶対原則。`coverage-lossy-name.test.tsx` と同じ語の並び）。
   *
   * **この節は真っ先にこれを踏む**——**書きかけた文が実際に踏んだ**
   * （「同じ氏名でも別の人である**可能性**があります」→
   * 「同じ氏名が同じ人かどうかは、公表されている資料からは確かめられません」に直した）。
   * **「確かめられない」は事実、「可能性がある」は評価である。**
   */
  it("評価・推測を書かない（印が付いた画面でも）", async () => {
    const metas = await realLocalMetas();
    const withOne: LocalAssemblyMeta[] = metas.map((m) =>
      m.assemblyId === "pref-29"
        ? ({ ...m, sessionRosterCoverage: [...m.sessionRosterCoverage, { sessionId: "2022-09", date: "2022-10-12", rollcalls: 4, votes: 164, rosterSeen: 23, rosterAbsent: 17, unmatchedNames: 17, unmatchedVotes: 68, seatsChanged: 17 }] } as LocalAssemblyMeta)
        : m,
    );
    await renderCoverage(withOne);
    const section = screen.getByRole("region", { name: SECTION });
    for (const w of ["おそらく", "たぶん", "可能性", "誤り", "間違", "疑わ", "ランキング", "同一人物", "再選", "別人"]) {
      expect(section.textContent, `「${w}」を書いている`).not.toContain(w);
    }
    // **「選挙があった」と断定していない**——**出るのは「とも書きません」という否定の文だけである。**
    // **「選挙」という語だけを禁じると、この説明文ごと書けなくなる**ので、語ではなく文で固定する
    const text = section.textContent ?? "";
    expect(text).toContain("選挙があったとも書きません");
    expect(text.split("選挙があった").length - 1, "「選挙があった」が説明文以外にも出ている").toBe(1);
  });

  /** **meta が 1 件も読めなければ節ごと出さない**（#757。「0 件」と「読めていない」を同じ顔にしない）。 */
  it("localMetas が null なら節ごと出さない", async () => {
    const assemblies = (await readAssemblies(DATA)) as Assembly[];
    render(
      <MemoryRouter>
        <CoveragePage data={{ ...dataset, assemblies }} billsBySession={billsBySession} localMetas={null} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("region", { name: SECTION })).toBeNull();
  });
});
