import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { CabinetRoleEntry, MemberDetail } from "../lib/data-contract";
import member from "../test-fixtures/member.json";
import meta from "../test-fixtures/meta";
import { MemberPage } from "./member";
import { renderInRouter as render } from "../test-tools/render-in-router";

/** 終わった内閣の役職（#1141）。名簿の原文にある日付だけを出し、書かれていない終わりの日を補わない。 */
const vice: CabinetRoleEntry = {
  kind: "cabinetRole", estimated: false, date: "2014-08-18", section: "副大臣", role: "総務副大臣", effectiveDateText: "平成24年12月26日発足",
  cabinet: 96, sourceUrl: "https://www.kantei.go.jp/jp/rekidainaikaku/096.html",
  past: { cabinetName: "第2次安倍内閣", asOfText: "平成26年8月18日現在" },
};
const minister: CabinetRoleEntry = {
  ...vice, date: "2022-08-10", section: "閣僚等", role: "法務大臣", effectiveDateText: "令和4年8月10日発足", cabinet: 101,
  sourceUrl: "https://www.kantei.go.jp/jp/rekidainaikaku/101.html",
  past: { cabinetName: "第2次岸田内閣 改造内閣", asOfText: "令和5年8月4日現在", periodText: "令和４年８月１０日～令和４年１１月１１日" },
};
const now: CabinetRoleEntry = {
  kind: "cabinetRole", estimated: false, date: "2026-09-17", section: "閣僚等", role: "財務大臣", effectiveDateText: "令和８年９月１７日発足",
  cabinet: 105, sourceUrl: "https://www.kantei.go.jp/jp/105/meibo/index.html",
};
const base = member as MemberDetail;
const open = async (...rows: CabinetRoleEntry[]) => {
  render(<MemberPage detail={{ ...base, timeline: [...rows, ...base.timeline] }} meta={meta} />);
  await userEvent.click(screen.getByRole("tab", { name: /^役職/ }));
};
const row = (role: string) => within(screen.getByText(role).closest("li")!);

describe("MemberPage 終わった内閣の役職（#1141）", () => {
  it("いまの内閣を退任した人は「在任」で期間を出し、現職の名簿に繋ぐ（#1643）", async () => {
    await open({ ...now, role: "農林水産大臣", past: { cabinetName: "第２次高市改造内閣", periodText: "令和８年９月１７日～令和８年１０月１５日" } });
    expect(row("農林水産大臣").getByLabelText("在任")).toBeInTheDocument();
    expect(row("農林水産大臣").getByText(/令和８年９月１７日～令和８年１０月１５日/)).toBeInTheDocument();
    expect(row("農林水産大臣").getByRole("link", { name: "閣僚等名簿" })).toHaveAttribute("href", now.sourceUrl);
  });

  it("第何代のどの内閣か・発足日・名簿の日付を出し、その代のページに繋ぐ", async () => {
    await open(minister, vice);
    expect(row("総務副大臣").getByText(/第96代 第2次安倍内閣（平成24年12月26日発足） ・ 平成26年8月18日現在/)).toBeInTheDocument();
    expect(row("総務副大臣").getByRole("link", { name: "歴代内閣 副大臣名簿" })).toHaveAttribute("href", vice.sourceUrl);
    expect(row("法務大臣").getByRole("link", { name: "歴代内閣 閣僚等名簿" })).toHaveAttribute("href", minister.sourceUrl);
  });

  it("就任の日ではないので判は「在任」。現職は「就任」のまま", async () => {
    await open(now, vice);
    expect(row("総務副大臣").getByLabelText("在任")).toHaveAttribute("data-tone", "act");
    expect(row("総務副大臣").queryByLabelText("就任")).not.toBeInTheDocument();
    expect(row("財務大臣").getByLabelText("就任")).toBeInTheDocument();
  });

  it("本人の在任期間は名簿に書かれている人だけに出す", async () => {
    await open(minister, vice);
    expect(row("法務大臣").getByText(/令和４年８月１０日～令和４年１１月１１日/)).toBeInTheDocument();
    expect(screen.getByText("総務副大臣").closest("li")!.textContent).not.toMatch(/[〜～]|退任|まで/);
  });

  it("改造をまたいで同じ役職に就いた行が、1 つにまとまらず両方出る", async () => {
    await open({ ...vice, date: "2014-10-21", past: { cabinetName: "第2次安倍内閣 改造内閣", asOfText: "平成26年10月21日現在" } }, vice);
    expect(screen.getAllByText("総務副大臣")).toHaveLength(2);
  });

  it("載っていない役職がありうること・第96代より前に副大臣の名簿が無いことを、行が無い議員にも書く", async () => {
    await open();
    expect(screen.getByText(/ここに無い役職もあります/)).toHaveTextContent(/第96代（平成24年12月発足）より前の名簿に載っていません/);
    expect(screen.queryByText(/現在の役職です/)).not.toBeInTheDocument();
  });
});
