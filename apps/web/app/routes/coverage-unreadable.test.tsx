import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { Assembly, MemberAssemblyCount } from "@seiji-kiroku/shared";
import type { AssemblySession, LocalAssemblyMeta } from "../lib/data-contract";
import type { Dataset } from "../lib/dataset";
import assembliesFixture from "../test-fixtures/assemblies/index.json";
import sessionsFixture from "../test-fixtures/assemblies/sessions.json";
import { billsBySession, dataset } from "../test-fixtures/dataset";
import { CoveragePage } from "./coverage";

const NAME = "公表されているが、まだ読み取れていない表決結果";
const withLocal: Dataset = { ...dataset, assemblies: assembliesFixture as Assembly[] };
const sessions = new Map<string, AssemblySession[]>([["pref-04", sessionsFixture as AssemblySession[]]]);
const byAssembly: MemberAssemblyCount[] = [{ assemblyId: "pref-04", current: 2, total: 3 }];

const metaOf = (unreadableSources?: LocalAssemblyMeta["unreadableSources"]): LocalAssemblyMeta => ({
  assemblyId: "pref-04",
  fetchedAt: "2026-12-28T18:24:06.151Z",
  rosterAsOf: "2026-04-24",
  sessions: [],
  sources: [],
  counts: { members: 59, rollcalls: 5, cells: 100, unknownCells: 0, unmatchedNames: 0 },
  countChecked: { rows: 5, checked: 5, noCounts: 0, unreadableCells: 0 },
  sessionRosterCoverage: [],
  ...(unreadableSources ? { unreadableSources } : {}),
}) as LocalAssemblyMeta;

function renderPage(localMetas: LocalAssemblyMeta[] | null) {
  render(
    <MemoryRouter>
      <CoveragePage data={withLocal} sessions={sessions} billsBySession={billsBySession} membersByAssembly={byAssembly} localMetas={localMetas} />
    </MemoryRouter>,
  );
}

describe("/coverage: 公表されているのに読み取れていない表決結果（#1273）", () => {
  it("会期の名前と公式の PDF へのリンクを出し、採決が無かったのではないと書く", () => {
    renderPage([metaOf([
      { url: "https://example.jp/r0509.pdf", reason: "付託委員会 header not found", sessionLabel: "令和5年9月定例会" },
      { url: "https://example.jp/kg265.pdf", reason: "no text layer" },
    ])]);
    const section = screen.getByRole("region", { name: NAME });
    expect(section).toHaveTextContent("採決が無かったという意味ではありません");
    expect(section).toHaveTextContent("1 議会のうち、取得のときに読めなかったと記録しているのは 1 議会・ 2 本");
    const rows = within(section).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("令和5年9月定例会");
    expect(within(rows[0]).getByRole("link")).toHaveAttribute("href", "https://example.jp/r0509.pdf");
    expect(rows[1]).toHaveTextContent("kg265.pdf");
    expect(section).not.toHaveTextContent("header not found");
  });

  it("該当が無ければ、母数を添えて 0 と書く", () => {
    renderPage([metaOf()]);
    expect(screen.getByRole("region", { name: NAME })).toHaveTextContent("1 議会のうち、取得のときに読めなかったと記録しているのは 0 議会・ 0 本");
  });

  it("meta.json を読めていなければ節ごと出さない", () => {
    renderPage(null);
    expect(screen.queryByRole("region", { name: NAME })).toBeNull();
  });
});
