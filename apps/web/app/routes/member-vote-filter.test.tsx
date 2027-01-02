import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { LocalVoteEntry, MemberDetail, VoteEntry } from "../lib/data-contract";
import type { MemberNomination } from "../lib/nominations";
import localMember from "../test-fixtures/assemblies/member-local.json";
import sangiin from "../test-fixtures/member.json";
import meta from "../test-fixtures/meta";
import { MemberPage } from "./member";
import { renderInRouter as render } from "../test-tools/render-in-router";

const base = (sangiin as unknown as MemberDetail).timeline.find((e): e is VoteEntry => e.kind === "vote")!;
const row = (title: string, value: VoteEntry["value"], groupValue?: VoteEntry["value"]): VoteEntry => ({ ...base, rollCallId: title, title, value, groupValue });
const VOTES = [row("会派と同じ賛成", "賛成", "賛成"), row("会派と同じ反対", "反対", "反対"), row("会派と違う反対", "反対", "賛成"), row("票なし", "投票なし", "賛成"), row("会派が同数", "賛成")];

async function openTab(name: RegExp, detail: MemberDetail, nominations: MemberNomination[] = []) {
  const user = userEvent.setup();
  render(<MemberPage detail={detail} meta={meta} nominations={nominations} />);
  await user.click(screen.getByRole("tab", { name }));
  return user;
}
const titles = () => within(screen.getByRole("table")).getAllByRole("link").filter((a) => a.className === "member-rollcall").map((a) => a.textContent);
const chip = (name: string) => within(screen.getByRole("group", { name: "賛否で絞り込む" })).getByRole("button", { name });

describe("採決のタブを賛否で絞り込む", () => {
  const detail = { ...(sangiin as unknown as MemberDetail), timeline: VOTES };

  it.each([
    ["賛成", ["会派と同じ賛成", "会派が同数"]],
    ["反対", ["会派と同じ反対", "会派と違う反対"]],
    ["投票なし", ["票なし"]],
    ["会派と賛否が違う", ["会派と違う反対"]],
  ])("「%s」の行だけを残し、全体の件数といっしょに何件かを書く", async (name, left) => {
    const user = await openTab(/^採決/, detail);
    await user.click(chip(name));
    expect(titles()).toEqual(left);
    expect(screen.getByRole("status")).toHaveTextContent(`5件のうち${left.length}件が「${name}」です。`);
  });

  it("絞り込みは内閣総理大臣の指名より上に置き、賛否ではない指名は、絞り込んでいる間は出さない", async () => {
    const nomination = { id: "221-0218-v001", date: "2026-02-18", title: "内閣総理大臣の指名", ballot: "見本 太郎", sourceUrl: "https://www.sangiin.go.jp/" } as unknown as MemberNomination;
    const user = await openTab(/^採決/, detail, [nomination]);
    const heading = screen.getByRole("heading", { name: "内閣総理大臣の指名" });
    expect(chip("反対").compareDocumentPosition(heading)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await user.click(chip("反対"));
    expect(heading).not.toBeInTheDocument();
  });

  it("もう一度押すと、全部に戻る", async () => {
    const user = await openTab(/^採決/, detail);
    await user.click(chip("反対"));
    await user.click(chip("反対"));
    expect(titles()).toHaveLength(5);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("1 件も無いことも、件数で書く", async () => {
    const user = await openTab(/^採決/, { ...detail, timeline: VOTES.slice(0, 2) });
    await user.click(chip("投票なし"));
    expect(screen.getByRole("status")).toHaveTextContent("2件のうち0件が「投票なし」です。");
  });

  it("投票なしは欠席とは限らないこと、会派と違う票に投票なしを入れていないことを書く", async () => {
    const user = await openTab(/^採決/, detail);
    await user.click(chip("投票なし"));
    expect(screen.getByRole("status")).toHaveTextContent("欠席と棄権は区別できません");
    await user.click(chip("会派と賛否が違う"));
    expect(screen.getByRole("status")).toHaveTextContent("本人の「投票なし」は入れていません");
  });

  it("表の「－」の下に、投票なしと書く", async () => {
    await openTab(/^採決/, detail);
    expect(screen.getByText("投票なし（理由は記録されない）")).toBeInTheDocument();
  });

  it("衆議院の記名投票には出さない", async () => {
    await openTab(/^採決/, { ...detail, house: "shugiin" });
    expect(screen.queryByRole("group", { name: "賛否で絞り込む" })).not.toBeInTheDocument();
  });
});

describe("表決のタブを、凡例の原文で絞り込む", () => {
  it("この議員の表決に出てくる凡例だけを並べ、その行を残す", async () => {
    const user = await openTab(/^表決/, localMember as unknown as MemberDetail);
    expect(within(screen.getByRole("group", { name: "賛否で絞り込む" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["○＝賛成", "×＝反対", "棄＝棄権", "欠＝欠席"]);
    await user.click(chip("×＝反対"));
    expect(titles()).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("4件のうち1件が「×＝反対」です。");
  });

  it("見た目の同じ記号は、PDF の中の文字が違っても 1 つにまとめて数える", async () => {
    const source = (localMember as unknown as MemberDetail).timeline.find((e) => e.kind === "localVote")!;
    const mark = (raw: string, legend: string) => ({ ...source, rollCallId: raw, title: raw, vote: { raw, legend } }) as LocalVoteEntry;
    const timeline = [mark("○", "賛成"), mark("〇", "賛成"), mark("×", "反対"), mark("✕", "反対"), mark("－", "欠席"), mark("−", "欠席"), mark("-", "欠席"), mark("―", "欠席"), mark("議長", "議長"), mark("議⾧", "議長")];
    const user = await openTab(/^表決/, { ...(localMember as unknown as MemberDetail), timeline });
    expect(within(screen.getByRole("group", { name: "賛否で絞り込む" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["○＝賛成", "×＝反対", "－＝欠席", "議長＝議長"]);
    await user.click(chip("○＝賛成"));
    expect(screen.getByRole("status")).toHaveTextContent("10件のうち2件");
  });
});
