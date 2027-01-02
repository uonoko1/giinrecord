import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Assembly } from "@seiji-kiroku/shared";
import type { MemberDetail } from "../lib/data-contract";
import localMember from "../test-fixtures/assemblies/member-local.json";
import tottoriMember from "../test-fixtures/assemblies/member-local-tottori.json";
import meta from "../test-fixtures/meta";
import { MemberPage } from "./member";
import { renderInRouter as render } from "../test-tools/render-in-router";

/**
 * #204: 鳥取の請願・陳情の賛否は「委員長報告（例：不採択）に対する賛否」であって請願・陳情そのものへの賛否ではない。
 * ○ を採択への賛成と読ませないために、採決行に「「不採択」とする委員長報告に賛成」を事実として表示する。
 * フィクスチャは実データ（p_31_item_1165926 の timeline に rollcalls/index.json の voteSubject / committeeReport を
 * 結合した、loader の出力の形）。
 */
const detail = tottoriMember as unknown as MemberDetail; // 実データどおり house を持たない（地方議員）
const tottori: Assembly = { id: "pref-31", kind: "prefectural", name: "鳥取県議会", prefCode: "31", sourceUrl: "https://www.pref.tottori.lg.jp/75928.htm" };

function renderPage(d: MemberDetail = detail) {
  return render(<MemberPage detail={d} meta={meta} assembly={tottori} />);
}

describe("地方議員の採決行（すべて）: 賛否の対象の注記（#204）", () => {
  it("陳情の行に「「不採択」とする委員長報告に賛成」を出す（○＝採択賛成と読ませない）", () => {
    renderPage();
    const row = screen.getByText(/ゆたかな学びの実現/).closest("li")!;
    expect(row).toHaveTextContent("「不採択」とする委員長報告に賛成");
    expect(within(row).getByRole("img", { name: "○（賛成）" })).toBeInTheDocument();
  });
  it("何への賛否かは、件名より先に 1 回だけ書く（○ と件名だけで、陳情に賛成と読ませない）。議案の行は、これまでどおり件名が先", () => {
    renderPage();
    const body = (title: RegExp) => screen.getByText(title).closest(".member-row-body")!.textContent!;
    expect(body(/ゆたかな学びの実現/)).toMatch(/^「不採択」とする委員長報告に賛成ゆたかな学びの実現/);
    expect(body(/ゆたかな学びの実現/).match(/委員長報告/g)).toHaveLength(1);
    expect(body(/損害賠償に係る和解/)).toMatch(/^損害賠償に係る和解.*凡例 ○＝賛成/);
  });
  it("徳島の凡例のように賛成・反対に対応づけていない票も、委員会の報告への賛否なら件名より先に書く。投票していない行は件名が先", () => {
    const row = (vote: { raw: string; legend: string; mapped?: "投票なし" }) => {
      const entry = detail.timeline.find((e) => e.kind === "localVote" && /ゆたかな学びの実現/.test(e.title))!;
      const { container, unmount } = renderPage({ ...detail, timeline: [{ ...entry, vote }] } as MemberDetail);
      const text = container.querySelector(".member-row-body")!.textContent!;
      unmount();
      return text;
    };
    expect(row({ raw: "〇", legend: "委員会審査結果又は議長宣告に起立（賛成）した者" })).toMatch(/^凡例 〇＝委員会審査結果又は議長宣告に起立（賛成）した者.*委員長報告に対する賛否ゆたかな学び/);
    expect(row({ raw: "欠", legend: "欠席", mapped: "投票なし" })).toMatch(/^ゆたかな学びの実現/);
  });
  it("委員長報告の原文はそのまま（「研究留保」も言い換えない）", () => {
    renderPage();
    const row = screen.getByText(/旧姓の通称使用の法制化を求める陳情/).closest("li")!;
    expect(row).toHaveTextContent("「研究留保」とする委員長報告に賛成");
  });
  it("「議案に対する賛否」（議案そのものへの賛否）の行には注記を出さない", () => {
    renderPage();
    const row = screen.getByText(/損害賠償に係る和解/).closest("li")!;
    expect(row).not.toHaveTextContent("委員長報告");
  });
  it("○ の判は原文＋凡例のまま（「採択に賛成」等の言い換えを作らない）", () => {
    const { container } = renderPage();
    for (const stamp of screen.getAllByRole("img", { name: "○（賛成）" })) expect(stamp).toHaveTextContent("○");
    expect(container.textContent).not.toContain("採択に賛成");
    expect(container.textContent).not.toContain("採択賛成");
  });
});

describe("地方議員の表決タブの表: 賛否の対象の注記（#204）", () => {
  it("表決の列に「「不採択」とする委員長報告に賛成」を出す", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: /^表決/ }));
    const table = screen.getByRole("table");
    const row = within(table).getByText(/ゆたかな学びの実現/).closest("tr")!;
    expect(row).toHaveTextContent("「不採択」とする委員長報告に賛成");
    expect(row).toHaveTextContent("不採択");
  });
  it("「議案に対する賛否」の行には注記を出さない", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: /^表決/ }));
    const table = screen.getByRole("table");
    const row = within(table).getByText(/損害賠償に係る和解/).closest("tr")!;
    expect(row).not.toHaveTextContent("委員長報告");
  });
});

describe("賛否の絞り込みの注記", () => {
  it("「○＝賛成」の件数に、委員会の報告への賛成が何件入っているかを書く", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: /^表決/ }));
    await user.click(screen.getByRole("button", { name: "○＝賛成" }));
    const onReport = detail.timeline.filter((e) => e.kind === "localVote" && e.vote.mapped === "賛成" && e.voteSubject === "委員長報告に対する賛否").length;
    expect(onReport).toBeGreaterThan(0);
    expect(screen.getByText(/が「○＝賛成」です。/)).toHaveTextContent(`このうち${onReport}件は、委員会の報告`);
  });
});

describe("記号の意味が記録に無い票", () => {
  const withLegend = (raw: string) => ({ ...detail, timeline: detail.timeline.slice(0, 1).map((e) => ({ ...e, vote: { raw, legend: "抽出不能" } })) }) as MemberDetail;
  it.each([["○", "元の記録に記号の説明なし"], ["不明", "PDF から読み取れず"]])("「%s」は「抽出不能」ではなく「%s」と書く", (raw, text) => {
    const { container } = renderPage(withLegend(raw));
    expect(container.querySelector(".member-row")).toHaveTextContent(text);
    expect(container.textContent).not.toContain("抽出不能");
  });
});

describe("voteSubject の無い議会（宮城）はこれまでどおり", () => {
  it("「賛否の対象」「委員長報告」を出さない", () => {
    const { container } = renderPage(localMember as MemberDetail);
    expect(container.textContent).not.toContain("に対する賛否");
    expect(container.textContent).not.toContain("委員長報告");
  });
});

describe("載せていないもの", () => {
  it("出席率をさがす人に、載せていないと書く", () => {
    renderPage();
    expect(screen.getByText(/評価・採点はしません/)).toHaveTextContent("出席率は載せていません。");
  });
});
