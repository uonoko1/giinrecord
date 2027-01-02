import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillEntry, LocalVoteEntry, MemberDetail, StanceEntry, TimelineEntry, VoteEntry } from "../lib/data-contract";
import { handedWords } from "../lib/kept";
import type { LawTitlesFile } from "../lib/law-titles";
import type { MemberNomination } from "../lib/nominations";
import { SEARCH_FROM } from "../lib/record-search";
import localMember from "../test-fixtures/assemblies/member-local.json";
import shugiin from "../test-fixtures/member-shugiin.json";
import sangiin from "../test-fixtures/member.json";
import meta from "../test-fixtures/meta";
import { MemberPage } from "./member";

const pick = <K extends TimelineEntry["kind"]>(detail: unknown, kind: K) => (detail as MemberDetail).timeline.find((e): e is Extract<TimelineEntry, { kind: K }> => e.kind === kind)!;
const vote = (title: string, session: number, value: VoteEntry["value"] = "賛成"): VoteEntry => ({ ...pick(sangiin, "vote"), rollCallId: `${session}-${title}`, title, session, value, groupValue: value });
const bill = (title: string, session: number): BillEntry => ({ ...pick(sangiin, "bill"), billId: `${session}-${title}`, title, session });
const fillers = Array.from({ length: SEARCH_FROM }, (_, i) => vote(`予算その${i}`, 222));
const role = { kind: "committeeRole", date: "2026-12-01", session: 222, meetingId: "x", committee: "消費税特別委員会", role: "理事", meetings: 1, firstDate: "2026-12-01", lastDate: "2026-12-01", sourceUrl: "https://kokkai.ndl.go.jp/" } as unknown as TimelineEntry;

const TIMELINE = [...fillers, role, vote("消費税法の一部を改正する法律案", 222, "反対"), vote("消費税の特例に関する法律案", 200, "賛成"), bill("消費税の廃止法案", 200), vote("教職員の給与の特別措置法案", 199)];
const LAWS: LawTitlesFile = {
  source: { name: "e-Gov法令検索", url: "https://laws.e-gov.go.jp/", license: "公共データ利用規約", licenseUrl: "https://www.digital.go.jp/", note: "加工", fetchedAt: "2026-12-30T00:00:00Z" },
  titles: { 教職員の給与の特別措置法案: [{ lawId: "346AC1000000077", abbreviations: ["給特法"] }] },
};

const respond = (status: number, body: unknown = LAWS) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
beforeEach(() => vi.stubGlobal("fetch", respond(200)));
afterEach(() => vi.unstubAllGlobals());

const Arrived = () => <p data-testid="arrived">{handedWords(useLocation().state)}{useLocation().search}{useLocation().hash}</p>;
function open(timeline: TimelineEntry[] = TIMELINE, over: Partial<MemberDetail> = {}, props: { nominations?: MemberNomination[]; speechCount?: number } = {}) {
  const detail = { ...(sangiin as unknown as MemberDetail), ...over, timeline };
  const router = createMemoryRouter([{ path: "/", element: <MemberPage detail={detail} meta={meta} {...props} /> }, { path: "/rollcalls", element: <Arrived /> }]);
  render(<RouterProvider router={router} />);
  return userEvent.setup();
}
const box = () => screen.getByRole("searchbox", { name: "件名" });
const rows = () => within(screen.getByRole("tabpanel")).queryAllByText(/消費税|予算その|給与の特別/, { selector: ".member-row-title, .member-row-title a, td[data-col=title], td[data-col=title] a" }).filter((e) => !e.querySelector("a")).map((e) => e.firstChild!.textContent);
const status = () => screen.getAllByRole("status")[0];

describe("議員ページの記録を件名で絞る", () => {
  it("件名のある記録が少ない議員には、検索欄を出さない", () => {
    open([...fillers, role]);
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("「すべて」から、種類をまたいで件名の一致だけを残し、件名のある記録の数を母数にする", async () => {
    const user = open();
    await user.type(box(), "消費税");
    expect(rows()).toEqual(["消費税法の一部を改正する法律案", "消費税の特例に関する法律案", "消費税の廃止法案"]);
    expect(status()).toHaveTextContent(`「消費税」に一致 3 件（この議員の、件名のある記録 ${SEARCH_FROM + 4} 件のうち）`);
    expect(screen.getByText(/言い方の違う件名/)).toBeInTheDocument();
  });

  it("前の回次にある一致も、開いた状態で見せる。利用者が閉じたあとに打ち直しても同じ", async () => {
    const user = open([...TIMELINE, vote("消費税の古い法律案", 180)]);
    const session = () => screen.getByText("第180回国会").closest("details")!;
    expect(session()).not.toHaveAttribute("open");
    await user.type(box(), "消費");
    expect(session()).toHaveAttribute("open");
    session().open = false;
    await user.type(box(), "税");
    expect(session()).toHaveAttribute("open");
  });

  it("タブを変えても言葉が残り、ほかのタブにある件数と、そこへ戻るボタンを出す", async () => {
    const user = open();
    await user.type(box(), "消費税");
    await user.click(screen.getByRole("tab", { name: /^提出法案/ }));
    expect(box()).toHaveValue("消費税");
    expect(status()).toHaveTextContent("「消費税」に一致 1 件（この議員の提出法案 1 件のうち）");
    await user.click(screen.getByRole("button", { name: /ほかの記録に 2 件/ }));
    expect(rows()).toHaveLength(3);
  });

  it("衆議院では、母数に賛同した法案も入っていることを書く", async () => {
    const supported: BillEntry = { ...bill("消費税の減税法案", 200), role: "賛成者" };
    const user = open([...TIMELINE, supported], { house: "shugiin" });
    await user.click(screen.getByRole("tab", { name: /^提出・賛同法案/ }));
    await user.type(box(), "消費税");
    expect(status()).toHaveTextContent("「消費税」に一致 2 件（この議員の提出・賛同法案 2 件のうち）");
  });

  it("賛否の絞り込みと組み合わせ、それぞれの母数を書く", async () => {
    const user = open([...TIMELINE, vote("別の法律案", 222, "反対")]);
    await user.click(screen.getByRole("tab", { name: /^採決/ }));
    await user.click(screen.getByRole("button", { name: "反対" }));
    await user.type(box(), "消費税");
    expect(rows()).toEqual(["消費税法の一部を改正する法律案"]);
    expect(status()).toHaveTextContent("「消費税」に一致 1 件（この議員の採決（反対） 2 件のうち）");
    expect(screen.getByText(/件が「反対」です/)).toHaveTextContent(`${SEARCH_FROM + 4}件のうち2件が「反対」です。`);
    expect(screen.getByRole("button", { name: /ほかの記録に 2 件/ })).toBeInTheDocument();
  });

  it("件名に無い略称でも採決一覧と同じく見つけ、どの略称で見つけたかと出典を出す", async () => {
    const user = open();
    expect(fetch).not.toHaveBeenCalled();
    await user.type(box(), "給特法");
    expect(await screen.findByText(/略称「給特法」/)).toBeInTheDocument();
    expect(rows()).toEqual(["教職員の給与の特別措置法案"]);
    expect(screen.getByText(/法律の略称と名称の出典/)).toBeInTheDocument();
    for (const tab of [/^採決/, /^すべて/]) {
      await user.click(screen.getByRole("tab", { name: tab }));
      expect(screen.getByText(/略称「給特法」/)).toBeInTheDocument();
    }
    await user.clear(box());
    await user.type(box(), "教職員");
    expect(rows()).toEqual(["教職員の給与の特別措置法案"]);
    expect(screen.queryByText(/法律の略称と名称の出典/)).not.toBeInTheDocument();
  });

  it("略称の一覧を読み終えるまで「無い」と言わず、読めなかったら、そう書く", async () => {
    let fail: (e: Error) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise((_, reject) => { fail = reject; })));
    const user = open();
    await user.type(box(), "給特法");
    expect(status()).toHaveTextContent("「給特法」をさがしています。");
    fail(new Error());
    expect(await screen.findByText(/法律の略称の一覧は、取得に失敗しました/)).toBeInTheDocument();
    expect(status()).toHaveTextContent("一致するものはありません");
  });

  it("1 件も無いときは、どこを探したか・載せている期間・別の探し方を出し、打った言葉を URL に載せずに採決の一覧へ渡す", async () => {
    const user = open(TIMELINE.map((e, i) => ({ ...e, date: i === 0 ? "2022-08-05" : "2026-12-23" })), {}, { speechCount: 3 });
    await user.type(box(), "夫婦別姓");
    const link = await screen.findByRole("link", { name: "採決の一覧で「夫婦別姓」をさがす" });
    expect(status()).toHaveTextContent(`この議員の、件名のある記録 ${SEARCH_FROM + 4} 件に、件名が「夫婦別姓」に一致するものはありません。`);
    expect(link.parentElement).toHaveTextContent("載せているのは 2022.08 から 2026.12 までの記録です。発言の中身はさがしていません。");
    expect(link.parentElement).toHaveTextContent("賛否を示していないとは限りません");
    expect(screen.queryByText("記録はありません。")).not.toBeInTheDocument();
    await user.click(link);
    expect(screen.getByTestId("arrived").textContent).toBe("夫婦別姓#title-search");
  });

  it("内閣総理大臣の指名は、件名が一致するときだけ残し、あるのに「無い」で終わらせない", async () => {
    const nomination = { id: "221-0218-v001", date: "2026-02-18", title: "内閣総理大臣の指名", ballot: "見本 太郎", sourceUrl: "https://www.sangiin.go.jp/" } as unknown as MemberNomination;
    const user = open(TIMELINE, {}, { nominations: [nomination, { ...nomination, id: "221-0218-v002" }] });
    await user.type(box(), "総理大臣");
    expect(await screen.findByText(/内閣総理大臣の指名の投票には 2 件あり/)).toBeInTheDocument();
    for (const link of screen.getAllByRole("link", { name: "見本 太郎 に投票" })) expect(link).toBeVisible();
    expect(screen.queryByRole("link", { name: /採決の一覧で/ })).not.toBeInTheDocument();
    await user.clear(box());
    await user.type(box(), "消費税");
    expect(screen.queryByRole("heading", { name: "内閣総理大臣の指名" })).not.toBeInTheDocument();
  });

  it("件名の無い発言と役職のタブには出さず、そこの記録を隠さない", async () => {
    const user = open();
    await user.type(box(), "予算");
    await user.click(screen.getByRole("tab", { name: /^委員会の役職/ }));
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    expect(screen.getByText("消費税特別委員会 理事として出席")).toBeInTheDocument();
  });

  it("折りたたみを開いたあとに打ち直すと、新しい結果の折りたたみから始まる", async () => {
    const user = open(Array.from({ length: 450 }, (_, i) => vote(`予算その${i}`, 222)));
    await user.click(screen.getByRole("button", { name: /さらに表示/ }));
    await user.type(box(), "予算");
    expect(screen.getByRole("button", { name: "さらに表示（残り250件）" })).toBeInTheDocument();
  });

  it("衆議院の会派の態度は、推定と分かる母数で書く", async () => {
    const stance = (i: number): StanceEntry => ({ ...pick(shugiin, "stance"), billId: `s${i}`, title: i === 0 ? "消費税法の一部を改正する法律案" : `別の法案${i}` });
    const user = open(Array.from({ length: SEARCH_FROM + 1 }, (_, i) => stance(i)), { house: "shugiin" });
    await user.click(screen.getByRole("tab", { name: /^会派の態度/ }));
    await user.type(box(), "消費税");
    expect(status()).toHaveTextContent(`「消費税」に一致 1 件（この議員の所属会派の態度（推定） ${SEARCH_FROM + 1} 件のうち）`);
  });

  it("県議会は表決を探し、法律の略称の一覧は読まない", async () => {
    const local = (title: string): LocalVoteEntry => ({ ...pick(localMember, "localVote"), rollCallId: `pref-04-${title}`, title });
    const user = open([...Array.from({ length: SEARCH_FROM }, (_, i) => local(`議案${i}`)), local("現行の健康保険証の存続を求める請願")], localMember as unknown as MemberDetail);
    await user.type(box(), "保険証");
    expect(screen.getByRole("link", { name: "現行の健康保険証の存続を求める請願" })).toBeInTheDocument();
    expect(status()).toHaveTextContent(`「保険証」に一致 1 件（この議員の表決 ${SEARCH_FROM + 1} 件のうち）`);
    await user.clear(box());
    await user.type(box(), "夫婦別姓");
    expect(screen.getByRole("link", { name: /採決の一覧で/ })).toBeInTheDocument();
    expect(screen.queryByText(/番号だけ/)).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("件名が番号だけの議会では、0 件のときに、件名から中身が分からないものの数を書く", async () => {
    const titles = ["意見書第18号", "請願第17号および請願第20号を不採択とすべきものとする総務・企画・公室常任委員長報告", "議第148号（人事案件）", "議長辞職の件", "議第1号 一般会計予算"];
    const timeline = Array.from({ length: 25 }, (_, i): LocalVoteEntry => ({ ...pick(localMember, "localVote"), rollCallId: `pref-25-${i}`, title: titles[i % 5]! }));
    const user = open(timeline, localMember as unknown as MemberDetail);
    await user.type(box(), "最低賃金");
    expect(screen.getByText(/番号だけ/)).toHaveTextContent("このうち 15 件は、件名が「意見書第18号」のように番号だけ");
  });
});
