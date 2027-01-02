/** 検索した画面からリンクで進んで「戻る」と、離れたときのまま。打った言葉は画面の外に書かない。 */
import { act, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { type ReactElement, useLayoutEffect } from "react";
import { createMemoryRouter, type InitialEntry, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ZipLookup } from "../components/ZipLookup";
import type { LocalRollCallSummary, MemberDetail, RollCallSummary } from "../lib/data-contract";
import type { QuestionTitle } from "../lib/question-titles";
import { kept } from "../lib/kept";
import rollcalls from "../test-fixtures/data/rollcalls/index.json";
import { dataset } from "../test-fixtures/dataset";
import detail from "../test-fixtures/member.json";
import meta from "../test-fixtures/meta";
import { places } from "../test-fixtures/places";
import { LocalRollCallsPage } from "./local-rollcalls";
import { MemberPage } from "./member";
import Members from "./members";
import { RollCallsPage } from "./rollcalls";

const QUESTIONS: QuestionTitle[] = Array.from({ length: 12 }, (_, i) => ({ id: `q${i}`, title: `夫婦別姓に関する質問主意書 ${i}`, house: "sangiin", session: 221, date: "2026-05-01", memberId: "m_1", member: "議員 一", sourceUrl: "https://www.sangiin.go.jp/q" }) as QuestionTitle);
const respond = () => vi.fn(async (url: string) => Response.json(url.endsWith("/questions/titles.json") ? QUESTIONS : url.includes("/laws/") ? { titles: {} } : []));
const LOCAL = ["条例の制定に関する法案", "予算"].map((title, i) => ({ id: `r${i}`, assemblyId: "pref-31", title, date: "2026-03-01", sessionLabel: "2月定例会", result: "可決", sourceUrl: "https://www.pref.tottori.lg.jp/" }) as unknown as LocalRollCallSummary);
beforeEach(() => vi.stubGlobal("fetch", respond()));
afterEach(() => vi.unstubAllGlobals());

const rollCallsPage = <RollCallsPage rollcalls={rollcalls as RollCallSummary[]} session={undefined} onSessionChange={() => {}} meta={meta} />;
const membersPage = <Members data={dataset} loadPlaces={async () => places} />;
/** 検索欄は 20 件を超える記録があるときに出る */
const searchable = { ...detail, timeline: Array.from({ length: 5 }, () => detail.timeline).flat() } as unknown as MemberDetail;
const memberPage = <MemberPage detail={searchable} meta={meta} />;

function open(page: ReactElement, initialEntries: InitialEntry[] = ["/screen"], initialIndex = 0) {
  const router = createMemoryRouter([{ path: "*", element: page }, { path: "/other", element: <p>別の画面</p> }], { initialEntries, initialIndex });
  render(<RouterProvider router={router} />);
  const go = (to: string | number) => act(() => (typeof to === "number" ? router.navigate(to) : router.navigate(to)));
  return { router, go };
}
const box = () => screen.getByRole("searchbox");

describe.each([
  ["採決の一覧", rollCallsPage],
  ["議員の一覧", membersPage],
  ["議員のページ", memberPage],
  ["地方議会の表決", <LocalRollCallsPage key="local" assembly={undefined} rollCalls={LOCAL} />],
])("%s", (_, page) => {
  it("リンクで進んで戻ると、打った言葉と結果が残る", async () => {
    const { go } = open(page);
    await userEvent.type(box(), "法");
    const shown = document.querySelector("main")!.textContent;
    await go("/other");
    await go(-1);
    expect(box()).toHaveValue("法");
    expect(document.querySelector("main")!.textContent).toBe(shown);
  });

  it("リンクで新しく開いた画面には、前の言葉が出ない", async () => {
    const { go } = open(page);
    await userEvent.type(box(), "法");
    await go("/other");
    await go("/screen");
    expect(box()).toHaveValue("");
  });

  it("打った言葉は、URL・履歴の state・ブラウザの保存領域のどこにも書かない", async () => {
    const { router, go } = open(page);
    await userEvent.type(box(), "どこにも無い言葉");
    await go("/other");
    await go(-1);
    expect(box()).toHaveValue("どこにも無い言葉");
    const outside = JSON.stringify([router.state.location, history.state, { ...localStorage }, { ...sessionStorage }, document.cookie, location.href]);
    expect(decodeURIComponent(outside)).not.toContain("どこにも無い言葉");
  });
});

describe("採決の一覧", () => {
  const questions = () => within(screen.getByRole("region", { name: "国会議員の質問" })).getAllByRole("listitem");

  it("戻った最初の描画から、後から読む一覧も開いた続きも出ている（あとから出すと、戻す位置がずれる）", async () => {
    /** ブラウザが位置を戻すのと同じ時点の、質問の行の数 */
    const atFirstCommit: number[] = [];
    const Probe = () => {
      useLayoutEffect(() => void atFirstCommit.push(document.querySelectorAll("#questions li").length), []);
      return rollCallsPage;
    };
    const { go } = open(<Probe />);
    await userEvent.type(box(), "夫婦別姓");
    const more = await within(await screen.findByRole("region", { name: "国会議員の質問" })).findByRole("button", { name: /さらに表示/ });
    await userEvent.click(more);
    expect(questions()).toHaveLength(QUESTIONS.length);
    await go("/other");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    await go(-1);
    expect(atFirstCommit).toEqual([0, QUESTIONS.length]);
    expect(questions()).toHaveLength(QUESTIONS.length);
    expect(screen.getByText("続きを表示しました。")).not.toHaveFocus();
  });

  it("議員のページから渡された言葉を消して進んでも、戻ったときに渡された言葉へ戻らない", async () => {
    kept.set("ticket", "夫婦別姓");
    const { go } = open(rollCallsPage, [{ pathname: "/screen", state: { ticket: "ticket" } }]);
    expect(box()).toHaveValue("夫婦別姓");
    await userEvent.clear(box());
    await go("/other");
    await go(-1);
    expect(box()).toHaveValue("");
  });

  it("ページ内のリンク（key がどれも default）で進んでも、先に開いた同じ画面の言葉と混ざらない", async () => {
    const jump = { pathname: "/screen", hash: "#questions", key: "default" };
    const { go } = open(rollCallsPage, ["/screen", "/other", { pathname: "/screen", key: "k2" }, jump]);
    await userEvent.type(box(), "予算");
    await go(1);
    await go(1);
    await userEvent.type(box(), "夫婦別姓");
    await go(1);
    expect(box()).toHaveValue("夫婦別姓");
    await go(-1);
    await go(-1);
    await go(-1);
    expect(box()).toHaveValue("予算");
  });

  it("ページ内のリンクのあとで打ち直した言葉は、戻っても進んでも残る", async () => {
    const { go } = open(rollCallsPage);
    await userEvent.type(box(), "原発");
    await go("#questions");
    await userEvent.clear(box());
    await userEvent.type(box(), "原子力");
    await go(-1);
    expect(box()).toHaveValue("原子力");
    await go(1);
    expect(box()).toHaveValue("原子力");
  });
});

describe("議員のページから採決の一覧へ、打った言葉を渡す", () => {
  const WORDS = "どこにも無い言葉";
  async function handOver() {
    const router = createMemoryRouter([{ path: "/member", element: memberPage }, { path: "/rollcalls", element: rollCallsPage }], { initialEntries: ["/member"] });
    const page = render(<RouterProvider router={router} />);
    await userEvent.type(box(), WORDS);
    await userEvent.click(await screen.findByRole("link", { name: `採決の一覧で「${WORDS}」をさがす` }));
    return { router, page };
  }

  it("さがした状態で開き、言葉は URL にも履歴の state にも入らない", async () => {
    const { router } = await handOver();
    expect(screen.getByRole("searchbox", { name: "案件名" })).toHaveValue(WORDS);
    const { location } = router.state;
    expect(location).toMatchObject({ pathname: "/rollcalls", search: "", hash: "#title-search" });
    expect(JSON.stringify(location)).not.toContain(WORDS);
  });

  it("再読み込みで控えが消えたら、言葉なしで開く", async () => {
    const { router, page } = await handOver();
    page.unmount();
    kept.clear();
    render(<RouterProvider router={createMemoryRouter([{ path: "/rollcalls", element: rollCallsPage }], { initialEntries: [router.state.location] })} />);
    expect(box()).toHaveValue("");
  });
});

it("市区町村から選挙区へ進んで戻ると、打った言葉に戻る。進むと、選挙区の一覧に戻る", async () => {
  const { go } = open(membersPage, ["/members"]);
  await userEvent.type(box(), "世田谷区");
  await userEvent.click(await vi.waitFor(() => document.querySelector<HTMLElement>("a.zip__district") ?? expect.fail("選挙区のリンクが無い")));
  expect(box()).toHaveValue("");
  await go(-1);
  expect(box()).toHaveValue("世田谷区");
  await go(1);
  expect(box()).toHaveValue("");
  await userEvent.type(box(), "ふじ");
  await go("/other");
  await go(-1);
  expect(box()).toHaveValue("ふじ");
});

it("候補から選んだ市区町村が開いたままで、見出しへは移らない", async () => {
  const loadPlaces = vi.fn(async () => places).mockReturnValueOnce(Promise.resolve(places)).mockReturnValue(new Promise(() => {}));
  const { go } = open(<Members data={dataset} loadPlaces={loadPlaces} />);
  await userEvent.type(box(), "中央区");
  await userEvent.click(await screen.findByRole("button", { name: /東京都中央区/ }));
  await screen.findByRole("heading", { name: "東京都中央区の選挙区" });
  await go("/other");
  await go(-1);
  expect(screen.getByRole("heading", { name: "東京都中央区の選挙区" })).not.toHaveFocus();
});

it("議員のページでタブを替えると、前のタブで畳んであった回次も、新しいタブの最新の回次なら開いている", async () => {
  const vote = detail.timeline.find((e) => e.kind === "vote")!;
  const question = { ...detail.timeline.find((e) => e.kind === "question")!, session: 200 };
  const timeline = [{ ...vote, session: 221 }, { ...vote, session: 220 }, question];
  open(<MemberPage detail={{ ...detail, timeline } as unknown as MemberDetail} meta={meta} />);
  const sessions = () => [...document.querySelectorAll<HTMLDetailsElement>("details.member-session")].map((d) => d.open);
  expect(sessions()).toEqual([true, true, false]);
  await userEvent.click(screen.getByRole("tab", { name: /質問主意書/ }));
  expect(sessions()).toEqual([true]);
});

it("議員のページで選んだタブと、開いた回次が残る", async () => {
  const { go } = open(memberPage);
  await userEvent.click(screen.getByRole("tab", { name: /採決/ }));
  const session = () => document.querySelector<HTMLDetailsElement>("details.member-session")!;
  const before = session().open;
  await userEvent.click(session().querySelector("summary")!);
  await vi.waitFor(() => expect(session().open).toBe(!before));
  await go("/other");
  await go(-1);
  expect(screen.getByRole("tab", { name: /採決/ })).toHaveAttribute("aria-selected", "true");
  expect(session().open).toBe(!before);
});

it("トップで調べた郵便番号と結果が残る", async () => {
  const { go } = open(<ZipLookup lookup={async () => null} loadMeta={async () => null} loadMembers={async () => null} />);
  await userEvent.type(screen.getByRole("textbox"), "1000001");
  await userEvent.click(screen.getByRole("button"));
  const result = (await screen.findByRole("status")).textContent;
  await go("/other");
  await go(-1);
  expect(screen.getByRole("textbox")).toHaveValue("1000001");
  expect(screen.getByRole("status")).toHaveTextContent(result!);
});

it("郵便番号を調べている途中で離れて戻ると、調べ直せる", async () => {
  const { go } = open(<ZipLookup lookup={() => new Promise(() => {})} loadMeta={async () => null} loadMembers={async () => null} />);
  await userEvent.type(screen.getByRole("textbox"), "1000001");
  await userEvent.click(screen.getByRole("button"));
  expect(screen.getByRole("status")).toHaveTextContent("検索中");
  await go("/other");
  await go(-1);
  expect(screen.getByRole("textbox")).toHaveValue("1000001");
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});
