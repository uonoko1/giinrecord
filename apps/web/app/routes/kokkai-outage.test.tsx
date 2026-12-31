/** 会議録の検索サービスが止まり、会議録の記録だけ前の日のまま公開した日に、その記録を新しいと書かないこと。 */
import { render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { DatasetMeta, MemberDetail, RollCall } from "../lib/data-contract";
import shugiinMember from "../test-fixtures/member-shugiin.json";
import { dataset } from "../test-fixtures/dataset";
import fresh from "../test-fixtures/meta";
import { ComparePage } from "./compare";
import { CoveragePage } from "./coverage";
import { MemberPage } from "./member";
import { RollCallPage } from "./rollcall";
import { RollCallsPage } from "./rollcalls";

const NEW = "2025-04-01T03:00:00+09:00";
const OLD = "2025-03-30T03:00:00+09:00";
const stale: DatasetMeta = { ...fresh, sources: fresh.sources.map((s) => (s.url.startsWith("https://kokkai.ndl.go.jp/") ? { ...s, fetchedAt: OLD } : s)) };
const rollCall = (house?: "shugiin"): RollCall => ({
  id: "221-0313-h001", ...(house ? { house } : {}), session: 221, date: "2026-03-13", title: "件名", totals: { total: 0, yes: 0, no: 0 }, groups: [], votes: [], sourceUrl: "https://example.invalid/",
});
const member = shugiinMember as MemberDetail;
const pages: Record<string, (meta: DatasetMeta) => React.ReactNode> = {
  議員: (meta) => <MemberPage detail={member} meta={meta} />,
  比較: (meta) => <ComparePage ids={[]} load={async () => null} meta={meta} />,
  採決の一覧: (meta) => <RollCallsPage rollcalls={[]} session={undefined} meta={meta} onSessionChange={() => {}} />,
  収録範囲: (meta) => <CoveragePage data={{ ...dataset, meta }} />,
};
/** 比較のページは、議員を読み終えてから出典を出す。 */
const expectText = (page: React.ReactNode, check: (text: string) => void) => {
  const { container } = render(<MemoryRouter>{page}</MemoryRouter>);
  return waitFor(() => check(container.textContent ?? ""));
};

describe("会議録の記録が古い日の取得日時", () => {
  it.each(Object.keys(pages))("%sのページは、会議録の分の日時を分けて書く", async (name) => {
    await expectText(pages[name]!(stale), (text) => expect(text).toContain("取得 2025.04.01 03:00（会議録からの記録は 2025.03.30 03:00）"));
  });
  it.each(Object.keys(pages))("%sのページは、日時が同じ日には何も足さない", async (name) => {
    await expectText(pages[name]!(fresh), (text) => expect(text).toMatch(/取得 2025\.04\.01 03:00(?!（会議録)/));
  });
  it("採決のページは、その採決の出典の日時を書く", () => {
    const times = (house?: "shugiin") => [...render(<MemoryRouter><RollCallPage rollCall={rollCall(house)} districts={[]} outcome={{}} meta={stale} /></MemoryRouter>).container.querySelectorAll("footer time")].map((t) => t.getAttribute("datetime"));
    expect([times("shugiin"), times()]).toEqual([[OLD], [NEW]]);
  });
});
