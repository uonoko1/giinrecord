import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { BillEntry, MemberDetail } from "../lib/data-contract";
import member from "../test-fixtures/member.json";
import meta from "../test-fixtures/meta";
import { MemberPage } from "./member";
import { renderInRouter as render } from "../test-tools/render-in-router";

/**
 * 提出法案の付託委員会（#1377 / S-01）。委員会名は一次資料の原文のまま行に出し、チップで絞り込む（時系列は保つ）。
 * 「審査省略」と「付託の記録なし」は区別し、記録の無い議案も落とさない。
 */
const bill = (billId: string, date: string, referral?: BillEntry["referral"]): BillEntry => ({
  kind: "bill",
  session: 221,
  date,
  billId,
  title: `議案 ${billId}`,
  role: "提出者",
  ...(referral ? { referral } : {}),
  sourceUrl: `https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/${billId}.htm`,
});

const base = member as MemberDetail;
const withBills = (bills: BillEntry[]): MemberDetail => ({ ...base, timeline: bills });

// 日付は新しい順に並ぶ。チップは古い順の初出（環境 → 審査省略 → 経済産業）
const bills = [
  bill("221-衆法-4", "2026-06-01"),
  bill("221-衆法-3", "2026-05-01", { shugiin: { committee: "経済産業", date: "2026-05-02" } }),
  bill("221-衆法-2", "2026-04-01", { shugiin: { noteText: "審査省略" } }),
  bill("221-衆法-1", "2026-03-01", { shugiin: { committee: "環境", date: "2026-03-02" } }),
  bill("221-衆法-0", "2026-02-01", { shugiin: { committee: "環境", date: "2026-02-02" } }),
];

async function openBillTab(detail: MemberDetail) {
  render(<MemberPage detail={detail} meta={meta} />);
  await userEvent.click(screen.getByRole("tab", { name: /^提出法案/ }));
}

const rowOf = (title: string) => screen.getByText(title).closest("tr")!;
// 件名セルには畳んだ 1 行（スマホ幅用、#1381）も入るので、セル自身の文字（件名）だけを読む
const titles = () => screen.queryAllByText(/^議案 /).map((e) => e.firstChild?.textContent);
const chipGroup = () => screen.getByRole("group", { name: "付託委員会で絞り込む" });

describe("MemberPage 提出法案の付託委員会（#1377）", () => {
  it("各行に付託委員会の原文が出る（列見出しは「付託委員会」）", async () => {
    await openBillTab(withBills(bills));
    expect(screen.getByRole("columnheader", { name: "付託委員会" })).toBeInTheDocument();
    expect(within(rowOf("議案 221-衆法-3")).getByText("経済産業")).toBeInTheDocument();
    expect(within(rowOf("議案 221-衆法-1")).getByText("環境")).toBeInTheDocument();
  });

  it("チップは時系列の初出順で、件数は出さない", async () => {
    await openBillTab(withBills(bills));
    const chips = within(chipGroup()).getAllByRole("button").map((b) => b.textContent);
    expect(chips).toEqual(["環境", "審査省略", "経済産業"]);
  });

  it("件数の多い委員会が後から出てきても、チップは件数順にならず初出順のまま", async () => {
    await openBillTab(
      withBills([
        bill("221-衆法-13", "2026-06-03", { shugiin: { committee: "経済産業", date: "2026-06-04" } }),
        bill("221-衆法-12", "2026-06-02", { shugiin: { committee: "経済産業", date: "2026-06-03" } }),
        bill("221-衆法-11", "2026-06-01", { shugiin: { committee: "経済産業", date: "2026-06-02" } }),
        bill("221-衆法-10", "2026-01-01", { shugiin: { committee: "法務", date: "2026-01-02" } }),
      ]),
    );
    expect(within(chipGroup()).getAllByRole("button").map((b) => b.textContent)).toEqual(["法務", "経済産業"]);
  });

  it("チップで絞り込める。並びは時系列のまま、もう一度押すと解除", async () => {
    await openBillTab(withBills(bills));
    expect(titles()).toEqual(["議案 221-衆法-4", "議案 221-衆法-3", "議案 221-衆法-2", "議案 221-衆法-1", "議案 221-衆法-0"]);
    const env = within(chipGroup()).getByRole("button", { name: "環境" });
    await userEvent.click(env);
    expect(env).toHaveAttribute("aria-pressed", "true");
    expect(titles()).toEqual(["議案 221-衆法-1", "議案 221-衆法-0"]);
    await userEvent.click(within(chipGroup()).getByRole("button", { name: "経済産業" }));
    expect(titles()).toEqual(["議案 221-衆法-3"]);
    await userEvent.click(within(chipGroup()).getByRole("button", { name: "経済産業" }));
    expect(titles()).toHaveLength(5);
  });

  it("「審査省略」は委員会名と同じくチップになり、記録の無い議案は「付託の記録なし」と出て区別される", async () => {
    await openBillTab(withBills(bills));
    expect(within(rowOf("議案 221-衆法-2")).getByText("審査省略")).toBeInTheDocument();
    expect(within(rowOf("議案 221-衆法-4")).getByText("付託の記録なし")).toBeInTheDocument();
    expect(within(rowOf("議案 221-衆法-2")).queryByText("付託の記録なし")).toBeNull();
    expect(within(chipGroup()).queryByRole("button", { name: "付託の記録なし" })).toBeNull();
    await userEvent.click(within(chipGroup()).getByRole("button", { name: "審査省略" }));
    expect(titles()).toEqual(["議案 221-衆法-2"]);
  });

  it("付託が 1 件も無い議員（参法のみなど）でも行が落ちず、チップを出さずに成立する", async () => {
    await openBillTab(withBills([bill("221-参法-2", "2026-05-01"), bill("221-参法-1", "2026-04-01")]));
    expect(screen.queryByRole("group", { name: "付託委員会で絞り込む" })).toBeNull();
    expect(titles()).toEqual(["議案 221-参法-2", "議案 221-参法-1"]);
    expect(screen.getAllByText("付託の記録なし")).toHaveLength(2);
  });

  it("同名の委員会が両院にあるときだけ「衆・」「参・」を前置し、予備付託は「（予備審査）」を後置する", async () => {
    await openBillTab(
      withBills([
        bill("221-閣法-2", "2026-03-01", { shugiin: { committee: "予算", date: "2026-03-02" }, sangiinPreliminary: { committee: "予算", date: "2026-03-02" } }),
        bill("221-閣法-1", "2026-02-01", { shugiin: { committee: "外務", date: "2026-02-02" }, sangiin: { committee: "外交防衛", date: "2026-02-20" } }),
      ]),
    );
    const row = rowOf("議案 221-閣法-2");
    expect(within(row).getByText("衆・予算")).toBeInTheDocument();
    expect(within(row).getByText("参・予算（予備審査）")).toBeInTheDocument();
    expect(within(rowOf("議案 221-閣法-1")).getByText("外務")).toBeInTheDocument();
    expect(within(rowOf("議案 221-閣法-1")).getByText("外交防衛")).toBeInTheDocument();
  });

  it("未確認の記載（unknownText）は委員会名としてチップにせず、原文は行に残す", async () => {
    await openBillTab(withBills([bill("221-衆法-9", "2026-03-01", { shugiin: { unknownText: "数えていない値" } })]));
    expect(screen.queryByRole("group", { name: "付託委員会で絞り込む" })).toBeNull();
    expect(within(rowOf("議案 221-衆法-9")).getByText(/数えていない値/)).toBeInTheDocument();
  });

  it("付託日があれば院ごとに添え、「審査省略」のように無ければ何も足さない（#1181）", async () => {
    await openBillTab(
      withBills([
        bill("221-衆法-8", "2026-06-01", { shugiin: { committee: "経済産業", date: "2026-06-02" }, sangiin: { committee: "経済産業", date: "2026-06-20" } }),
        bill("221-衆法-7", "2026-05-01", { shugiin: { noteText: "審査省略" }, sangiin: { unknownText: "数えていない値", date: "2026-05-18" } }),
      ]),
    );
    const cellLines = (title: string) => [...rowOf(title).querySelectorAll('[data-col="referral"] > *')].map((e) => e.textContent);
    expect(cellLines("議案 221-衆法-8")).toEqual(["衆・経済産業最新の付託 2026.06.02", "参・経済産業最新の付託 2026.06.20"]);
    expect(cellLines("議案 221-衆法-7")).toEqual(["審査省略", "参・「数えていない値」（委員会名として未確認の記載）最新の付託 2026.05.18"]);
  });

  it("付託日はチップに出さず、日付の違う同じ委員会は 1 つのチップのまま", async () => {
    await openBillTab(withBills(bills));
    expect(within(chipGroup()).getAllByRole("button", { name: "環境" })).toHaveLength(1);
    expect(chipGroup().textContent).not.toMatch(/\d{4}\./);
  });

  it("「すべて」タブ（プリレンダーの既定）の行にも付託委員会と付託日が出る", () => {
    render(<MemberPage detail={withBills(bills)} meta={meta} />);
    const row = screen.getByText("議案 221-衆法-3").closest("li")!;
    expect(row.textContent).toContain("付託委員会 経済産業（最新の付託 2026.05.02）");
    expect(screen.getByText("議案 221-衆法-2").closest("li")!.textContent).toMatch(/付託委員会 審査省略(?!（)/);
    expect(screen.getByText("議案 221-衆法-4").closest("li")!.textContent).toContain("付託の記録なし");
  });
});
