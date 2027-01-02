import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { MemberDetail } from "../lib/data-contract";
import sangiin from "../test-fixtures/member.json";
import shugiin from "../test-fixtures/member-shugiin.json";
import shugiinSpeeches from "../test-fixtures/member-shugiin-speeches.json";
import meta from "../test-fixtures/meta";
import { BillTable, MemberPage, meta as routeMeta } from "./member";
import { billReferralView } from "../lib/bill-referral";
import { renderInRouter as render } from "../test-tools/render-in-router";

const detail = shugiin as MemberDetail;
/** 発言は #242 で members/{id}/speeches.json に移った。件数はビルド時に数えて渡す */
const speechCount = shugiinSpeeches.speeches.length;
const renderPage = () => render(<MemberPage detail={detail} meta={meta} speechCount={speechCount} />);

describe("衆院議員ページ 表紙（#73）", () => {
  it("記名投票の記録が無ければ、件数帯は 提出法案 / 賛同法案 / 質問主意書 / 発言 で、記名採決の枠を出さない（#242 で委員会も入るので「本会議発言」とは言わない）", () => {
    renderPage();
    const counts = screen.getByRole("heading", { level: 1 }).closest("header")!;
    const terms = within(counts).getAllByRole("term").map((t) => t.textContent);
    expect(terms).toEqual(["提出法案", "賛同法案", "質問主意書", "発言"]);
    expect(within(counts).queryByText("記名採決")).not.toBeInTheDocument();
    const defs = within(counts).getAllByRole("definition").map((d) => d.textContent);
    expect(defs).toEqual(["1", "1", "1", "1"]);
  });
  it("所属は 衆議院 ・ 選挙区 ・ 会派", () => {
    renderPage();
    expect(document.querySelector(".member-affil")).toHaveTextContent("衆議院 ・ 東京1区 ・ 日本共産党");
  });
  it("ページ冒頭に議員ごとの賛否が残るのは記名投票だけであることと /about へのリンクを出す", () => {
    renderPage();
    const note = screen.getByText(/衆議院で議員ごとの賛否が残るのは記名投票だけです/);
    expect(within(note.closest("p")!).getByRole("link")).toHaveAttribute("href", expect.stringMatching(/^\/about/));
  });
  it("参院ページには冒頭の注記も賛同法案の枠も出ない（回帰なし）", () => {
    render(<MemberPage detail={sangiin as MemberDetail} meta={meta} />);
    expect(screen.queryByText(/衆議院で議員ごとの賛否が残るのは記名投票だけです/)).not.toBeInTheDocument();
    expect(screen.getByText("記名採決")).toBeInTheDocument();
    expect(screen.queryByText("賛同法案")).not.toBeInTheDocument();
  });
});

describe("衆院の元職（#1045）", () => {
  const former: MemberDetail = { ...detail, current: false, lastListedAsOf: "2026-02-18" };
  const show = (d: MemberDetail) => render(<MemberPage detail={d} meta={meta} speechCount={speechCount} />);
  it("元職と書き、最後に載っていた名簿の日付を出す。外れた理由と日は、確かめていなければ書かない", () => {
    show(former);
    expect(document.querySelector(".member-affil")).toHaveTextContent("衆議院 ・ 東京1区 ・ 日本共産党 ・ 元職");
    const note = screen.getByTestId("member-former");
    expect(note).toHaveTextContent("最後に載っていたのは、2026.02.18 現在の一覧です");
    expect(note).toHaveTextContent("一覧から外れた理由と日は、一覧に書かれていないので出していません。");
    expect(within(note).queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /（公式）/ })).not.toBeInTheDocument();
  });
  it("一次資料で確かめた人には、理由と日を出典つきで出す", () => {
    show({ ...former, departure: { date: "2026-09-17", reasonText: "逝去", sourceName: "会議録", sourceUrl: "https://kokkai.ndl.go.jp/txt/122205254X00520261027/2" } });
    const note = screen.getByTestId("member-former");
    expect(note).toHaveTextContent("2026.09.17 逝去（会議録");
    expect(note).not.toHaveTextContent("出していません");
    expect(within(note).getByRole("link")).toHaveAttribute("href", "https://kokkai.ndl.go.jp/txt/122205254X00520261027/2");
  });
  it("現職には出ない", () => {
    show({ ...detail, current: true });
    expect(screen.queryByTestId("member-former")).not.toBeInTheDocument();
    expect(screen.queryByText(/元職/)).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "議員一覧（公式）" })).toHaveAttribute("href", detail.sourceUrl);
  });
});

describe("衆院議員ページ 会派の態度（推定）", () => {
  it("stance 行は専用の判（est）で、「会派の態度（推定）」ラベルと会派名・態度の原文を出す", () => {
    renderPage();
    const row = screen.getByText("所得税法等の一部を改正する法律案").closest("li")!;
    const stamp = within(row).getByRole("img");
    expect(stamp).toHaveAttribute("data-tone", "est");
    expect(stamp).toHaveAttribute("data-estimated", "true");
    expect(stamp).toHaveAccessibleName("会派の態度（推定）: 反対");
    expect(within(row).getByText("会派の態度（推定）")).toBeInTheDocument();
    expect(within(row).getByText(/日本共産党/)).toBeInTheDocument();
    expect(within(row).getByText(/多数/)).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "議案情報" })).toHaveAttribute("href", expect.stringMatching(/shugiin\.go\.jp.*keika/));
  });
  it("賛成の会派態度も同じ est の判（色で賛否を示さない）", () => {
    renderPage();
    const row = screen.getByText("地方税法の一部を改正する法律案").closest("li")!;
    expect(within(row).getByRole("img")).toHaveAttribute("data-tone", "est");
    expect(within(row).getByText(/全会一致/)).toBeInTheDocument();
  });
  it("個人の「賛成」「反対」の判（yes/no）は衆院ページに出ない", () => {
    renderPage();
    expect(document.querySelectorAll('[data-tone="yes"], [data-tone="no"]')).toHaveLength(0);
  });
  it("タブは 本人の記録（すべて / 採決 / 提出・賛同法案 / 質問主意書 / 発言 / 委員会の役職 / 役職）と 所属会派の記録（会派の態度）に分かれる（#238 / #244 / #1152）", () => {
    renderPage();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "すべて5件",   // 発言は timeline に無い（#242）
      "採決0件",
      "提出・賛同法案提出1件・賛同1件",
      "質問主意書1件",
      "発言1件",
      "委員会の役職0件",
      "役職0件",
      "会派の態度2件",
    ]);
  });
  it("衆院の question 行は経過状況の原文（答弁受理）を出し、出典は衆院 経過ページ", () => {
    renderPage();
    const row = screen.getByText(/在日米軍基地従業員の給与支払日/).closest("li")!;
    expect(within(row).getByLabelText("質問")).toHaveAttribute("data-tone", "act");
    expect(within(row).getByText(/答弁受理/)).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "質問主意書" })).toHaveAttribute("href", expect.stringMatching(/itdb_shitsumon\.nsf/));
  });
  it("会派の態度タブは stance 行だけを出し、注記を添える", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^会派の態度/ }));
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(2);
    expect(within(panel).getByText(/会派の態度であり、本人の投票ではありません/)).toBeInTheDocument();
  });
  it("会派の態度タブは 20 件で折りたたみ、「さらに表示」で残りを出す（#88）", async () => {
    const base = detail.timeline.find((e): e is Extract<typeof e, { kind: "stance" }> => e.kind === "stance")!;
    const many: MemberDetail = {
      ...detail,
      timeline: Array.from({ length: 25 }, (_, i) => ({ ...base, billId: `221-閣法-${i + 1}`, title: `法案 ${i + 1}`, date: `2026-01-${String(25 - i).padStart(2, "0")}` })),
    };
    render(<MemberPage detail={many} meta={meta} />);
    await userEvent.click(screen.getByRole("tab", { name: /^会派の態度/ }));
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(20);
    const more = within(panel).getByRole("button", { name: "さらに表示（残り5件）" });
    await userEvent.click(more);
    expect(within(panel).getAllByRole("listitem")).toHaveLength(25);
    expect(within(panel).queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });
  it("会派の態度が 20 件以下なら「さらに表示」は出ない", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^会派の態度/ }));
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });
  it("提出・賛同法案タブは 提出者・賛成者 の行を出す", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^提出・賛同法案/ }));
    expect(screen.getByLabelText("提出")).toBeInTheDocument();
    expect(screen.getByLabelText("賛同")).toBeInTheDocument();
  });
  it("「賛同」が何の記録かを、議案情報の言葉で書く。賛同した法案の無い人には出さない", async () => {
    const note = /「賛同」は、衆議院の議案情報に「議案提出の賛成者」として名前が載った法案です。本会議での賛否ではありません。/;
    const { unmount } = renderPage();
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /^提出・賛同法案/ }));
    expect(screen.getByText(note)).toBeInTheDocument();
    unmount();
    render(<MemberPage detail={{ ...detail, timeline: detail.timeline.filter((e) => e.kind !== "bill" || e.role === "提出者") }} meta={meta} />);
    await userEvent.click(screen.getByRole("tab", { name: /^提出・賛同法案/ }));
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });
  it("賛同の行では、並ぶ氏名が提出者だと書く。本人が賛成者で、氏名の人が提出者", () => {
    const bill = { ...detail.timeline.find((e) => e.kind === "bill")!, role: "賛成者" as const, submitterText: "見本 太郎君外三名" };
    render(<BillTable bills={[bill]} view={billReferralView([bill])} />);
    const cells = screen.getAllByRole("cell");
    expect(cells[1]).toHaveTextContent("議案提出の賛成者 ・ 議案提出者 見本 太郎君外三名");
    expect(cells[3]).toHaveTextContent("議案提出の賛成者議案提出者 見本 太郎君外三名");
  });
});

describe("国会議員の件数が、いつからのものか", () => {
  const terms = [222, 221].map((n) => ({ ...detail.terms[0]!, sessionFrom: n, sessionTo: n }));
  const show = (d: MemberDetail, sessionYears?: Record<number, string>) => render(<MemberPage detail={d} meta={meta} sessionYears={sessionYears} />);
  const since = () => document.querySelector(".member-counts + .member-since")?.textContent;
  it("名簿に本人が載っている、いちばん古い回次を、数字のすぐ下に書く", () => {
    show({ ...detail, terms }, { 221: "2026", 222: "2027" });
    expect(since()).toBe("上の件数は、第221回国会（2026年召集）以降の分だけです");
  });
  it("参議院も同じ。召集の年が手元に無ければ、年を書かない", () => {
    show({ ...(sangiin as MemberDetail), terms: [{ ...sangiin.terms[0]!, sessionFrom: 216 }] as MemberDetail["terms"] });
    expect(since()).toBe("上の件数は、第216回国会以降の分だけです");
  });
});

describe("衆院議員ページ meta", () => {
  it("title は「{氏名}（衆議院・{選挙区}）の記録」（投票記録は無いので「投票」と言わない）", () => {
    const tags = routeMeta({ data: { detail, meta }, location: { pathname: "/members/h_000321" } } as never);
    expect(tags.find((t) => "title" in t)).toEqual({ title: "山田 太郎（衆議院・東京1区）の記録 ・ 議員レコード" });
  });
});

describe("表紙の件数に入っている決議案", () => {
  const bill = (billId: string, role: "提出者" | "賛成者") => ({ kind: "bill" as const, session: 221, date: "2026-03-12", billId, title: `議案 ${billId}`, role, sourceUrl: "https://www.shugiin.go.jp/" });
  const counted = (label: string) => {
    const cell = within(screen.getByRole("heading", { level: 1 }).closest("header")!).getByText(label).closest("div")!;
    return within(cell).getAllByRole("definition").map((d) => d.textContent);
  };
  it("件数は変えずに、うち何件が決議案かを、提出と賛同のそれぞれに書く", () => {
    render(<MemberPage detail={{ ...detail, timeline: [bill("221-決議-1", "提出者"), bill("221-決議-2", "提出者"), bill("221-衆法-37", "提出者"), bill("222-決議-1", "賛成者")] }} meta={meta} />);
    expect(counted("提出法案")).toEqual(["3", "うち決議案 2"]);
    expect(counted("賛同法案")).toEqual(["1", "うち決議案 1"]);
  });
  it("法律案だけなら何も足さない", () => {
    render(<MemberPage detail={{ ...detail, timeline: [bill("221-衆法-37", "提出者")] }} meta={meta} />);
    expect(counted("提出法案")).toEqual(["1"]);
    expect(counted("賛同法案")).toEqual(["0"]);
  });
});
