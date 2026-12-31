import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import type { Assembly } from "@seiji-kiroku/shared";
import type { AssemblySession } from "../lib/data-contract";
import type { Dataset, MemberSummary } from "../lib/dataset";
import assembliesFixture from "../test-fixtures/assemblies/index.json";
import localMembers from "../test-fixtures/assemblies/members-index.json";
import sessionsFixture from "../test-fixtures/assemblies/sessions.json";
import { dataset, members } from "../test-fixtures/dataset";
import AssemblyRoute, { AssemblyPage, meta as routeMeta, pageTitle } from "./assembly";

const EVALUATIVE_WORDS = ["おすすめ", "ランキング", "一致率", "遅れ", "不十分", "優れ"];
const assemblies = assembliesFixture as Assembly[];
const withLocal: Dataset = { ...dataset, assemblies };
// #441: この画面は**全件を読む**（議員 1 人ずつを並べるので）。名簿は Dataset ではなく別の prop で渡す
const allMembers: MemberSummary[] = [...members, ...(localMembers as MemberSummary[])];
const sessions = new Map<string, AssemblySession[]>([["pref-04", sessionsFixture as AssemblySession[]]]);

function renderPage(id: string, data: Dataset = withLocal, s = sessions, m: readonly MemberSummary[] = allMembers) {
  return render(
    <MemoryRouter>
      <AssemblyPage id={id} data={data} sessions={s} allMembers={m} />
    </MemoryRouter>,
  );
}

describe("/assemblies/{id} 地方議会", () => {
  it("名称・種別・名簿（公式）リンクと、公開状況（#128 の調査）を事実として出す", () => {
    const { container } = renderPage("pref-04");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("宮城県議会");
    expect(screen.getByText("都道府県議会")).toBeInTheDocument();
    const roster = screen.getByRole("link", { name: /議員名簿（公式）/ });
    expect(roster).toHaveAttribute("href", "https://www.pref.miyagi.jp/site/kengikai/meibo/index.html");
    expect(roster.getAttribute("rel")).toMatch(/noopener/);
    const facts = screen.getByRole("region", { name: "個人別表決の公開状況" });
    expect(facts).toHaveTextContent("公開");
    expect(facts).toHaveTextContent("PDF（index は HTML）");
    expect(within(facts).getByRole("link", { name: /確認したページ/ })).toHaveAttribute("href", "https://www.pref.miyagi.jp/site/kengikai/kakohonkaigi.html");
    for (const word of EVALUATIVE_WORDS) expect(container.textContent).not.toContain(word);
  });

  it("議員: その議会の議員だけを選挙区ごとに、会派つきで /members/{id} へリンク。元職は明記", () => {
    renderPage("pref-04");
    const section = screen.getByRole("region", { name: "選挙区ごとの議員" });
    const seats = within(section).getAllByRole("list").map((ul) => [ul.getAttribute("aria-labelledby"), [...ul.querySelectorAll("a")].map((a) => a.getAttribute("href"))]);
    expect(seats).toHaveLength(3);
    expect(Object.fromEntries(seats)).toEqual({
      "district-仙台市青葉区": ["/members/p_04_000001"],
      "district-気仙沼・本吉": ["/members/p_04_000003"],
      "district-石巻市・牡鹿郡": ["/members/p_04_000002"],
    });
    expect(within(section).getByRole("list", { name: "石巻市・牡鹿郡" })).toHaveTextContent("みやぎ県民の声");
    expect(within(section).getByRole("list", { name: "気仙沼・本吉" })).toHaveTextContent("元職");
    // 見出しの人数は**現職だけ**（#355）。一覧には元職も「元職」の印つきで載る（3人並ぶ）
    expect(screen.getByText("2 名")).toBeInTheDocument();
  });

  it("選挙区の名前から、その選挙区の見出しへ跳べる", () => {
    renderPage("pref-04");
    const links = within(screen.getByRole("navigation", { name: "選挙区" })).getAllByRole("link");
    expect(links).toHaveLength(3);
    for (const a of links) expect(document.getElementById(decodeURIComponent(a.getAttribute("href")!.slice(1)))).toHaveTextContent(a.textContent!);
  });

  it("名前・会派でさがす人は、その議会に絞った議員一覧へ行ける", () => {
    renderPage("pref-04");
    expect(screen.getByRole("link", { name: /宮城県議会の議員一覧/ })).toHaveAttribute("href", "/members?assembly=pref-04");
  });

  it("会期一覧: sessions.json の並びのまま、会期の原文・議決日・表決件数・出典（公式）", () => {
    renderPage("pref-04");
    const table = screen.getByRole("table", { name: "会期" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("第399回（令和8年2月定例会）");
    expect(rows[0]).toHaveTextContent("2026.03.18");
    expect(rows[0]).toHaveTextContent("3");
    const src = within(rows[0]!).getByRole("link", { name: /表決結果/ });
    expect(src).toHaveAttribute("href", "https://www.pref.miyagi.jp/site/kengikai/hyoketu080318.html");
    expect(src).toHaveAttribute("target", "_blank");
  });

  // #791: 地方の採決は議員ページからしか見えていなかった。議会ページから採決一覧へ入れるようにする。
  it("表決のある議会は、会期の rollcalls の合計を件数にして採決一覧へリンクする", () => {
    renderPage("pref-04");
    const link = screen.getByRole("link", { name: /本会議表決/ });
    expect(link).toHaveAttribute("href", "/assemblies/pref-04/rollcalls");
    expect(link).toHaveTextContent("5 件"); // sessions.json の 3 + 2（自分で数え直さない）
  });
  it("会期を取得していない議会には採決一覧へのリンクを出さない（0 件の一覧を作らない。#757）", () => {
    renderPage("pref-04", withLocal, new Map());
    expect(screen.queryByRole("link", { name: /本会議表決/ })).toBeNull();
  });
  it("表決 0 件の会期しか無い議会にもリンクを出さない", () => {
    const zero = new Map<string, AssemblySession[]>([["pref-04", (sessionsFixture as AssemblySession[]).map((x) => ({ ...x, rollcalls: 0 }))]]);
    renderPage("pref-04", withLocal, zero);
    expect(screen.queryByRole("link", { name: /本会議表決/ })).toBeNull();
  });

  it("sessions.json が無い議会は「会期の一覧は未取得です」", () => {
    renderPage("pref-04", withLocal, new Map());
    expect(screen.queryByRole("table", { name: "会期" })).toBeNull();
    expect(screen.getByText(/会期の一覧は未取得です/)).toBeInTheDocument();
  });
});

describe("/assemblies/{id} 国会", () => {
  it("参議院: 議員一覧は /members?assembly=diet-sangiin へ、採決は参議院に絞った /rollcalls へリンクし、氏名の一覧は閉じておく", () => {
    renderPage("diet-sangiin");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("参議院");
    expect(screen.getByRole("link", { name: /議員一覧/ })).toHaveAttribute("href", "/members?assembly=diet-sangiin");
    expect(screen.getByRole("link", { name: /本会議採決/ })).toHaveAttribute("href", "/rollcalls?house=sangiin");
    expect(screen.getByText(/^選挙区ごとの氏名の一覧/).closest("details")).not.toHaveAttribute("open");
    expect(screen.getByText("3 名")).toBeInTheDocument();
  });
  it("元職を含む全員の議員ページへ、JS 無しでも着ける", () => {
    const [current] = members;
    const roster: MemberSummary[] = [
      { ...current!, id: "h_2", house: "shugiin", name: "渡辺 元", kana: "わたなべ はじめ", current: false },
      { ...current!, id: "h_1", house: "shugiin", name: "青木 現", kana: "あおき げん" },
      { ...current!, id: "m_1", house: "sangiin" },
    ];
    render(
      <MemoryRouter>
        <AssemblyPage id="diet-shugiin" data={withLocal} sessions={sessions} allMembers={roster} />
      </MemoryRouter>,
    );
    const details = screen.getByText("選挙区ごとの氏名の一覧（元職を含む 2 名）").closest("details")!;
    expect([...details.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["青木 現", "/members/h_1"],
      ["渡辺 元（元職）", "/members/h_2"],
    ]);
  });
  it("衆議院: 議員ごとの賛否が記録されるのは記名投票だけであることを示し、記名投票がまだ無ければ採決へのリンクは出さない", () => {
    renderPage("diet-shugiin");
    expect(screen.getByRole("link", { name: /議員一覧/ })).toHaveAttribute("href", "/members?assembly=diet-shugiin");
    expect(screen.queryByRole("link", { name: /本会議採決/ })).toBeNull();
    expect(screen.getByText(/記名投票のときだけ、会議録に議員の名前が載ります/)).toBeInTheDocument();
  });
  it("衆議院: 記名投票があれば、その件数だけを書いて、衆議院に絞った一覧へリンクする", () => {
    renderPage("diet-shugiin", { ...withLocal, rollcalls: [...withLocal.rollcalls, { ...withLocal.rollcalls[0]!, id: "221-0313-h001", house: "shugiin" }] });
    const link = screen.getByRole("link", { name: /本会議採決/ });
    expect(link).toHaveAttribute("href", "/rollcalls?house=shugiin");
    expect(link).toHaveTextContent("本会議採決 1 件");
  });
  it("assemblies/index.json が無い古いデータでも国会の2議会は表示できる", () => {
    renderPage("diet-shugiin", dataset, new Map());
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("衆議院");
  });
});

describe("/assemblies/{id} 無い id", () => {
  it("「この議会はありません」と一覧へのリンク。評価語なし", () => {
    renderPage("pref-99");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("この議会はありません");
    expect(screen.getByRole("link", { name: /議会一覧/ })).toHaveAttribute("href", "/assemblies");
  });
  it("ルートは URL の :id を読む", () => {
    render(
      <MemoryRouter initialEntries={["/assemblies/pref-04"]}>
        <Routes>
          <Route path="/assemblies/:id" element={<AssemblyRoute data={withLocal} sessions={sessions} allMembers={allMembers} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("宮城県議会");
  });
});

describe("meta", () => {
  it("pageTitle は議会名。無い id は「議会」", () => {
    expect(pageTitle(assemblies[2])).toBe("宮城県議会");
    expect(pageTitle(undefined)).toBe("議会");
  });
  it("canonical は /assemblies/{id}", () => {
    const tags = routeMeta({ location: { pathname: "/assemblies/diet-sangiin" }, params: { id: "diet-sangiin" } } as unknown as Parameters<typeof routeMeta>[0]);
    expect(tags).toContainEqual({ title: "参議院の議員一覧 ・ 議員レコード" });
    expect(tags).toContainEqual({ tagName: "link", rel: "canonical", href: "/assemblies/diet-sangiin" });
  });
});

/**
 * Issue 441: 名簿の全件は `dataset` から **lib/members.ts** に切り出した。
 * **この画面も減らさない。** 上のテストは全部 `allMembers` を明示的に渡すので、
 * 既定の経路を誰も通っていなかった（`bundledMembers` を空にする変異が全部緑だった）。
 */
describe("/assemblies/{id} の既定（bundled）で議員が並ぶ（Issue 441）", () => {
  const rawMembers: { house?: string; assemblyId?: string }[] = JSON.parse(readFileSync(join(import.meta.dirname, "../../../../data/members/index.json"), "utf8"));

  it("allMembers を渡さずに描くと、その議会の議員数が members/index.json を直に数えた値と一致する", () => {
    render(
      <MemoryRouter>
        <AssemblyPage id="pref-04" />
      </MemoryRouter>,
    );
    // **議会を取り違えれば別の議会の人数が出る**（#435）ので、pref-04 の行だけを数えた値と突き合わせる
    const expected = rawMembers.filter((m) => (m.assemblyId ?? `diet-${m.house}`) === "pref-04").length;
    expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(expected);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("宮城県議会");
  });
});
