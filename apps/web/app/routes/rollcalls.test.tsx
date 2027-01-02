import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createMemoryRouter, createRoutesStub, MemoryRouter, Outlet, RouterProvider, ScrollRestoration } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RollCallSummary } from "../lib/data-contract";
import { kept } from "../lib/kept";
import type { LocalTitlesFile } from "../lib/local-titles";
import type { QuestionTitle } from "../lib/question-titles";
import index from "../test-fixtures/data/rollcalls/index.json";
import meta from "../test-fixtures/meta";
import RollCallsRoute, { ROLLCALLS_FOLD, RollCallsPage, meta as routeMeta, shouldRevalidate } from "./rollcalls";

const rollcalls = index as RollCallSummary[];

const UNRECORDED = [
  { title: "政治資金規正法の一部を改正する法律案", session: 213, kind: "衆法", number: 13, shugiin: "修正", sangiin: "可決", status: "成立", groupStance: true, sourceUrl: "https://www.shugiin.go.jp/213" },
  { title: "民法の一部を改正する法律案", session: 217, kind: "衆法", number: 29, status: "未了", sourceUrl: "https://www.shugiin.go.jp/217" },
  ...Array.from({ length: 12 }, (_, i) => ({ title: "公職選挙法の一部を改正する法律案", session: 200 + i, kind: "衆法", number: 1, sourceUrl: `https://www.shugiin.go.jp/k${i}` })),
];
const LOCAL: LocalTitlesFile = [
  ["pref-02", "青森県議会", [
    ["pref-02-a", "選択的夫婦別姓制度導入の国会審議を求める請願書", "2025-03-19", "請願", "不採択", "賛否の対象：委員長報告（不採択）"],
    ["pref-02-b", "青森県病院事業会計予算", "2026-03-19", "知事提出議案", "原案可決"],
  ]],
  ["pref-39", "高知県議会", [["pref-39-第1号", "選択的夫婦別姓の早期導入を求める意見書議案", "2025-07-04", "議員提出議案", "否決"]]],
];
const respond = (body: unknown, status = 200, local: LocalTitlesFile = []) =>
  vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/rollcall-titles.json") ? local : url.endsWith("/questions/titles.json") && status === 200 ? [] : body), { status, headers: { "content-type": "application/json" } }));

beforeEach(() => vi.stubGlobal("fetch", respond(UNRECORDED)));
afterEach(() => vi.unstubAllGlobals());

function renderPage(session?: number, onSessionChange = vi.fn()) {
  render(
    <MemoryRouter>
      <RollCallsPage rollcalls={rollcalls} session={session} onSessionChange={onSessionChange} meta={meta} />
    </MemoryRouter>,
  );
  return onSessionChange;
}

const handed = (words: string) => {
  kept.set("ticket", words);
  return { ticket: "ticket" };
};

it("議員ページの検索から渡された言葉で、さがした状態で開く", () => {
  render(
    <MemoryRouter initialEntries={[{ pathname: "/rollcalls", state: handed("どこにも無い言葉") }]}>
      <RollCallsPage rollcalls={rollcalls} session={undefined} onSessionChange={vi.fn()} meta={meta} />
    </MemoryRouter>,
  );
  expect(screen.getByRole("searchbox", { name: "案件名" })).toHaveValue("どこにも無い言葉");
  expect(screen.getByText(/に一致するものはありません/)).toBeInTheDocument();
});

it("渡された言葉を打ち直したあと、ページの中を移動して戻っても、打ち直した言葉のまま", async () => {
  const router = createMemoryRouter([{ path: "/rollcalls", element: <RollCallsPage rollcalls={rollcalls} session={undefined} onSessionChange={vi.fn()} meta={meta} /> }], { initialEntries: [{ pathname: "/rollcalls", state: handed("夫婦別姓") }] });
  render(<RouterProvider router={router} />);
  const box = screen.getByRole("searchbox", { name: "案件名" });
  await userEvent.clear(box);
  await userEvent.type(box, "外国人");
  await act(() => router.navigate("#questions"));
  await act(() => router.navigate(-1));
  expect(box).toHaveValue("外国人");
});

describe("RollCallsPage 一覧", () => {
  it("日付降順（同日は id 降順）に並び、各行が採決ページへリンクする", () => {
    renderPage();
    const links = within(screen.getByRole("list")).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/rollcalls/221/221-0724-v007",
      "/rollcalls/221/221-0724-v006",
      "/rollcalls/221/221-0323-v001",
      "/rollcalls/220/220-0124-v001",
    ]);
  });
  it("各行に日付・結果（公表された集計）を出す", () => {
    renderPage();
    const row = screen.getByText(/特別区の設置/).closest("li")!;
    expect(within(row).getByText("2026.07.24")).toBeInTheDocument();
    expect(within(row).getByText(/賛成 117・反対 127/)).toBeInTheDocument();
  });
  it("件数を出す", () => {
    renderPage();
    expect(screen.getByText("4件")).toBeInTheDocument();
  });
});

describe("RollCallsPage 回次で絞り込み", () => {
  it.each([undefined, 220])("回次 %s の画面から、どの回次の一覧へもリンクで着ける（select は JS が要る）", (session) => {
    renderPage(session);
    const links = within(screen.getByRole("navigation", { name: "回次ごとの採決" })).getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["第221回", "/rollcalls/221"],
      ["第220回", "/rollcalls/220"],
    ]);
  });
  it("回次に召集された年を添える。選ぶ欄にもリンクにも出す", () => {
    render(
      <MemoryRouter>
        <RollCallsPage rollcalls={rollcalls} session={undefined} onSessionChange={vi.fn()} meta={meta} sessionYears={{ 221: "2026" }} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "第221回（2026年）" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第220回" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "第221回（2026年）" })).toBeInTheDocument();
  });
  it("session が指定されればその回次だけ", () => {
    renderPage(220);
    const links = within(screen.getByRole("list")).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(screen.getByText("1件")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "回次" })).toHaveValue("220");
  });
  it("select には「すべて」と回次が新しい順に並ぶ", () => {
    renderPage();
    const options = within(screen.getByRole("combobox", { name: "回次" })).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["すべて", "第221回", "第220回"]);
  });
  it("select を変えると onSessionChange に回次（すべては undefined）を渡す", async () => {
    const onChange = renderPage(221);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "回次" }), "220");
    expect(onChange).toHaveBeenLastCalledWith(220);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "回次" }), "");
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
  it("該当が無ければ空の旨を出す", () => {
    renderPage(999);
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(screen.getByText("採決はありません。")).toBeInTheDocument();
  });
});

describe("RollCallsPage 案件名で絞り込み", () => {
  const search = () => screen.getByRole("searchbox", { name: "案件名" });

  it("案件名の一部で絞り、一致した件数を出す", async () => {
    renderPage();
    await userEvent.type(search(), "特別区");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("「特別区」に一致 1 件（参議院本会議の記名投票 4 件のうち）");
  });

  it("回次と組み合わせられ、0 件ならその回次に無いことを書く", async () => {
    renderPage(220);
    await userEvent.type(search(), "特別区");
    expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("第220回国会の採決 1 件に、案件名が「特別区」に一致するものはありません。");
  });
});

describe("RollCallsPage 議員ごとの票が無い議案", () => {
  const type = (text: string) => userEvent.type(screen.getByRole("searchbox", { name: "案件名" }), text);
  const section = () => screen.findByRole("region", { name: "議員ごとの票が無いもの" });

  it("起立採決で可決された法案は、票が無いことと、公式の経過への道を出す", async () => {
    renderPage();
    await type("政治資金規正法改正案");
    const row = within(await section()).getByRole("listitem");
    expect(row).toHaveTextContent("政治資金規正法の一部を改正する法律案");
    expect(row).toHaveTextContent("第213回国会 衆法 第13号 ・ 衆議院 修正 ・ 参議院 可決（議員ごとの票の公表なし） ・ 審議状況 成立");
    expect(within(row).getByRole("link", { name: "衆議院 議案情報（経過と、衆議院での会派ごとの賛否）" })).toHaveAttribute("href", "https://www.shugiin.go.jp/213");
  });

  it("成立しなかった法案は、審議状況だけを書き、参議院で採決したとは書かない", async () => {
    renderPage();
    await type("民法");
    const row = within(await section()).getByRole("listitem");
    expect(row).toHaveTextContent("審議状況 未了");
    expect(row).not.toHaveTextContent("参議院");
  });

  it("多いときは 10 件で折りたたみ、押すと全部出る", async () => {
    renderPage();
    await type("公職選挙法");
    expect(within(await section()).getAllByRole("listitem")).toHaveLength(10);
    await userEvent.click(screen.getByRole("button", { name: "さらに表示（残り2件）" }));
    expect(within(await section()).getAllByRole("listitem")).toHaveLength(12);
  });

  it("採決が 0 件でも票の無い議案に在れば、見つからないとは言わず、下に在る件数を書く", async () => {
    renderPage();
    await type("民法");
    await section();
    expect(screen.getByRole("status")).toHaveTextContent("一致するものはありません。議員ごとの票が無い議案には 1 件あり、下に出しています。");
    expect(screen.getByRole("status")).not.toHaveTextContent("ニュースの呼び名では");
  });

  it("どこにも無ければ、さがし方を書く", async () => {
    renderPage();
    await type("存在しない件名");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.getByRole("status")).toHaveTextContent("一致するものはありません。正式な件名で載せているので");
  });

  it("打つまで一覧を取りに行かず、打ち続けても 1 回だけ取る", async () => {
    renderPage();
    expect(fetch).not.toHaveBeenCalled();
    await type("民法");
    await section();
    expect(vi.mocked(fetch).mock.calls).toEqual([["/data/bills/unrecorded.json"], ["/data/questions/titles.json"], ["/data/assemblies/rollcall-titles.json"]]);
  });

  it.each([404, 500])("取得に失敗したら（HTTP %i）、票の無い議案が無いかのように黙らない", async (status) => {
    vi.stubGlobal("fetch", respond(null, status));
    renderPage();
    await type("民法");
    expect(await screen.findByText("議員ごとの票が無い議案の一覧は、取得に失敗しました。")).toBeInTheDocument();
  });

  it("検索しなくても（JS が無くても）、どの採決を載せているかが読める", () => {
    renderPage();
    expect(screen.getByText(/起立採決には議員ごとの票がありません。衆議院はほとんどが起立採決で、.*本人と確かめられる回次のものだけを載せます（いま 0 件）/)).toBeInTheDocument();
  });
});

describe("RollCallsPage 地方議会の表決", () => {
  const type = (text: string) => userEvent.type(screen.getByRole("searchbox", { name: "案件名" }), text);
  const section = () => screen.findByRole("region", { name: "地方議会の表決" });
  const links = async () => within(await section()).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")]);

  it("国会に無い話題でも、件名に在る地方議会の表決を新しい順に出し、議員ごとの賛否のページへつなぐ", async () => {
    vi.stubGlobal("fetch", respond([], 200, LOCAL));
    renderPage();
    await type("選択的夫婦別姓");
    expect(await links()).toEqual([
      ["選択的夫婦別姓の早期導入を求める意見書議案", "/assemblies/pref-39/rollcalls/pref-39-第1号"],
      ["選択的夫婦別姓制度導入の国会審議を求める請願書", "/assemblies/pref-02/rollcalls/pref-02-a"],
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("一致するものはありません。地方議会の表決には 2 件あり、下に出しています。");
  });

  it("どの議会の何への賛否かを行ごとに書き、国会議員の賛否と読ませない", async () => {
    vi.stubGlobal("fetch", respond([], 200, LOCAL));
    renderPage();
    await type("請願書");
    expect(within(await section()).getByRole("listitem")).toHaveTextContent("青森県議会 ・ 2025.03.19 ・ 請願 ・ 不採択 ・ 賛否の対象：委員長報告（不採択）");
    expect(await section()).toHaveTextContent("収録している 2 議会の表決 3 件のうち、件名が「請願書」に一致した 1 件を、新しい順に並べます。地方議会の議員の賛否で、国会議員の賛否ではありません。");
  });

  it("議会を選ぶと、その議会の行だけにする。選んだ議会に無い語を打ち直したら、すべてに戻す", async () => {
    vi.stubGlobal("fetch", respond([], 200, LOCAL));
    renderPage();
    await type("夫婦別姓");
    const select = within(await section()).getByRole("combobox", { name: "議会" });
    expect(within(select).getAllByRole("option").map((o) => o.textContent)).toEqual(["すべて（2件）", "青森県議会（1件）", "高知県議会（1件）"]);
    await userEvent.selectOptions(select, "高知県議会");
    expect((await links()).map(([title]) => title)).toEqual(["選択的夫婦別姓の早期導入を求める意見書議案"]);
    await userEvent.clear(screen.getByRole("searchbox"));
    await type("病院");
    expect((await links()).map(([title]) => title)).toEqual(["青森県病院事業会計予算"]);
  });

  it("語に区切って見つけたときは、そう書く", async () => {
    vi.stubGlobal("fetch", respond([], 200, LOCAL));
    renderPage();
    await type("病院予算");
    expect(await section()).toHaveTextContent("件名が「病院予算」を語に区切ると一致した 1 件");
  });

  it("多いときは 10 件で折りたたみ、押すと全部出る", async () => {
    const rows = Array.from({ length: 12 }, (_, i): LocalTitlesFile[number][2][number] => [`pref-02-${i}`, "最低賃金の改善を求める意見書", "2026-03-19", "意見書案", "可決"]);
    vi.stubGlobal("fetch", respond([], 200, [["pref-02", "青森県議会", rows]]));
    renderPage();
    await type("最低賃金");
    expect(await links()).toHaveLength(10);
    await userEvent.click(screen.getByRole("button", { name: "さらに表示（残り2件）" }));
    expect(await links()).toHaveLength(12);
  });

  it("票の無い議案と両方に在れば、両方の件数を書く", async () => {
    vi.stubGlobal("fetch", respond([{ ...UNRECORDED[0], title: "病院法案" }], 200, LOCAL));
    renderPage();
    await type("病院");
    await section();
    expect(screen.getByRole("status")).toHaveTextContent("議員ごとの票が無い議案には 1 件、地方議会の表決には 1 件あり、下に出しています。");
  });

  it("読み終わるまでは、さがしていると書く", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    renderPage();
    expect(screen.queryByText("地方議会の表決をさがしています。")).not.toBeInTheDocument();
    await type("病院");
    expect(screen.getByText("地方議会の表決をさがしています。")).toBeInTheDocument();
  });

  it("一致する表決が無ければ、欄を出さず、さがし方を書く", async () => {
    vi.stubGlobal("fetch", respond([], 200, LOCAL));
    renderPage();
    await type("存在しない件名");
    await vi.waitFor(() => expect(screen.queryByText("地方議会の表決をさがしています。")).not.toBeInTheDocument());
    expect(screen.queryByRole("region", { name: "地方議会の表決" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("正式な件名で載せているので");
  });

  it("取得に失敗したら、地方議会に無いかのように黙らない", async () => {
    vi.stubGlobal("fetch", respond(null, 500));
    renderPage();
    await type("病院");
    expect(await screen.findByText("地方議会の表決の一覧は、取得に失敗しました。")).toBeInTheDocument();
  });
});

describe("RollCallsPage 略称", () => {
  const laws = [{ lawId: "346AC0000000077", abbreviations: ["給特法"] }];
  const row = { ...rollcalls[0], title: "公立の義務教育諸学校等の教育職員の給与等に関する特別措置法の一部を改正する法律案", laws };
  const source = { name: "法令API Version 2（e-Gov法令検索）", url: "https://laws.e-gov.go.jp/api", license: "公共データ利用規約（第1.0版）", licenseUrl: "https://www.digital.go.jp/pdl", note: "議員レコードが作成", fetchedAt: "2026-12-30T17:40:45.056Z" };
  const renderRow = () =>
    render(
      <MemoryRouter>
        <RollCallsPage rollcalls={[row, ...rollcalls.slice(1)]} session={undefined} onSessionChange={vi.fn()} meta={meta} abbreviations={source} />
      </MemoryRouter>,
    );

  it("件名に無い略称で採決と票の無い議案が見つかり、なぜ出たのかと法律のページを示す", async () => {
    vi.stubGlobal("fetch", respond([{ ...UNRECORDED[0], title: row.title, laws }]));
    renderRow();
    await userEvent.type(screen.getByRole("searchbox"), "給特法");
    const unrecorded = await screen.findByRole("region", { name: "議員ごとの票が無いもの" });
    expect(within(unrecorded).getByText(/略称「給特法」/)).toBeInTheDocument();
    const found = screen.getByRole("link", { name: row.title }).closest("li")!;
    expect(found).toHaveTextContent("略称「給特法」（e-Gov法令検索）");
    expect(within(found).getByRole("link", { name: "e-Gov法令検索" })).toHaveAttribute("href", "https://laws.e-gov.go.jp/law/346AC0000000077");
  });

  it("旧名称の改正案をいまの名称でさがすと、採決にも票の無い議案にも、いまの名称と法律のページを示す", async () => {
    const renamed = [{ lawId: "354AC0000000049", abbreviations: ["省エネ法"], otherTitles: [{ title: "エネルギーの使用の合理化及び非化石エネルギーへの転換等に関する法律" }] }];
    const title = "エネルギーの使用の合理化等に関する法律の一部を改正する法律案";
    vi.stubGlobal("fetch", respond([{ ...UNRECORDED[0], title, laws: renamed }]));
    render(
      <MemoryRouter>
        <RollCallsPage rollcalls={[{ ...rollcalls[0], title, laws: renamed }, ...rollcalls.slice(1)]} session={undefined} onSessionChange={vi.fn()} meta={meta} />
      </MemoryRouter>,
    );
    await userEvent.type(screen.getByRole("searchbox"), "非化石エネルギー");
    const unrecorded = await screen.findByRole("region", { name: "議員ごとの票が無いもの" });
    for (const row of [screen.getByRole("link", { name: title }).closest("li")!, within(unrecorded).getByText(title).closest("li")!]) {
      expect(row).toHaveTextContent("いまの名称「エネルギーの使用の合理化及び非化石エネルギーへの転換等に関する法律」（e-Gov法令検索）");
      expect(within(row).getByRole("link", { name: "e-Gov法令検索" })).toHaveAttribute("href", "https://laws.e-gov.go.jp/law/354AC0000000049");
    }
  });

  it("件名の語で見つかった行には、略称を書かない", async () => {
    renderRow();
    await userEvent.type(screen.getByRole("searchbox"), "教育職員");
    expect(screen.getByRole("link", { name: row.title })).toBeInTheDocument();
    expect(screen.queryByText(/略称「/)).not.toBeInTheDocument();
  });

  it("略称の出典・利用条件・利用した日・加工したことを、検索しなくても書く", () => {
    renderRow();
    expect(screen.getByText(/法律の略称と名称の出典/)).toHaveTextContent("法令API Version 2（e-Gov法令検索）、公共データ利用規約（第1.0版）（2026.12.31 02:40 に利用）。議員レコードが作成。");
  });
});

describe("回次を選んだとき", () => {
  const NOMINATION = { id: "221-0218-n001", session: 221, date: "2026-02-18", house: "sangiin" as const, title: "内閣総理大臣の指名 1回目" };
  const openRoute = () => {
    const lower = { ...rollcalls[0]!, id: "221-0313-h001", session: 221, title: "令和八年度一般会計予算", date: "2026-03-13", house: "shugiin" as const };
    const loader = vi.fn(() => ({ rollcalls: [...rollcalls, lower], meta, nominations: [NOMINATION] }));
    const Stub = createRoutesStub([
      {
        path: "/",
        Component: () => (
          <>
            <Outlet />
            <ScrollRestoration />
          </>
        ),
        children: [{ path: "rollcalls/:session?", Component: RollCallsRoute, loader, shouldRevalidate }],
      },
    ]);
    render(<Stub initialEntries={["/rollcalls"]} />);
    return loader;
  };
  const choose = async (label: string) => userEvent.selectOptions(await screen.findByRole("combobox", { name: "回次" }), label);

  it("届いている記録のまま、読み直さずに替わる", async () => {
    const loader = openRoute();
    await choose("第220回");
    expect(await screen.findByRole("heading", { level: 1, name: "第220回国会の採決" })).toBeInTheDocument();
    expect(screen.getByText("1件")).toBeInTheDocument();
    await choose("すべて");
    expect(await screen.findByRole("heading", { level: 1, name: "本会議採決" })).toBeInTheDocument();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("送った位置を上へ戻さない。下のリンクで移ったときは、頭から見せる", async () => {
    const scrolled: (string | null | undefined)[] = [];
    vi.spyOn(window, "scrollTo").mockImplementation(() => void scrolled.push(document.querySelector("h1")?.textContent));
    openRoute();
    await choose("第220回");
    await screen.findByRole("heading", { level: 1, name: "第220回国会の採決" });
    await userEvent.click(within(screen.getByRole("navigation", { name: "回次ごとの採決" })).getByRole("link", { name: "第221回" }));
    await waitFor(() => expect(scrolled).toContain("第221回国会の採決"));
    expect(scrolled).not.toContain("第220回国会の採決");
    vi.restoreAllMocks();
  });

  it("回次で件数が変わる「内閣総理大臣の指名」は、選ぶ欄と検索欄より下に置く", async () => {
    openRoute();
    const nominations = await screen.findByRole("heading", { name: "内閣総理大臣の指名" });
    for (const field of [screen.getByRole("combobox", { name: "院" }), screen.getByRole("searchbox", { name: "案件名" })]) {
      expect(field.compareDocumentPosition(nominations) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    const list = screen.getByRole("heading", { name: "採決の一覧" });
    expect(nominations.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(list.compareDocumentPosition(screen.getByText(/特別区の設置/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("さがしている間は、一致した採決を「内閣総理大臣の指名」より先に出す", async () => {
    openRoute();
    await userEvent.type(await screen.findByRole("searchbox", { name: "案件名" }), "特別区");
    const hit = screen.getByRole("link", { name: /特別区の設置/ });
    expect(hit.compareDocumentPosition(screen.getByRole("heading", { name: "内閣総理大臣の指名" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("RollCallsPage ほかの回次", () => {
  it("回次の中に無い案件がほかの回次にあれば、件数を出して 1 回で移れる", async () => {
    const onChange = renderPage(220);
    expect(screen.queryByRole("button", { name: /ほかの回次/ })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole("searchbox", { name: "案件名" }), "特別区");
    await userEvent.click(screen.getByRole("button", { name: "ほかの回次にも 1 件（すべての回次でさがす）" }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});

describe("meta()", () => {
  const args = (session: number | undefined, pathname: string) =>
    ({ data: { rollcalls, meta }, params: { session: session?.toString() }, location: { pathname } }) as unknown as Parameters<typeof routeMeta>[0];
  it("title に院と、回次指定ならその回次を入れる", () => {
    expect(routeMeta(args(221, "/rollcalls/221"))).toContainEqual({ title: "第221回国会 参議院本会議の採決と議員ごとの賛否 ・ 議員レコード" });
    expect(routeMeta(args(undefined, "/rollcalls"))).toContainEqual({ title: "参議院本会議の採決と議員ごとの賛否 ・ 議員レコード" });
  });
  it("canonical はそのページのパス", () => {
    expect(routeMeta(args(221, "/rollcalls/221"))).toContainEqual({ tagName: "link", rel: "canonical", href: "/rollcalls/221" });
    expect(routeMeta(args(undefined, "/rollcalls"))).toContainEqual({ property: "og:url", content: "/rollcalls" });
  });
});

/**
 * #363: 回次「すべて」は本番で 380 件・スマホ 43 画面だった。200 件で折りたたむ。
 * 回次で絞っている間は折りたたまない（最大の回次でも 120 件。#340 と同じ考え方）。
 */
describe("RollCallsPage 折りたたみ（#363）", () => {
  // Issue 400: 件数は **ROLLCALLS_FOLD から導く**。以前は 380/250 を直に書いていて、
  // 数百行の描画が 5 秒のタイムアウト境界に乗り、不定期に落ちていた（実測 4.5〜8.0 秒）。
  // 定数から導くと、**折りたたみの閾値を変えてもテストの意味が変わらない**という利点もある。
  const TOTAL = ROLLCALLS_FOLD + 6; // 折りたたみが起きる最小限（残り 6 件）
  const IN_SESSION = ROLLCALLS_FOLD + 3; // 絞った結果も FOLD を**超える**（絞ると折りたたまない、を検査するため）
  const many = (n: number): RollCallSummary[] =>
    Array.from({ length: n }, (_, i) => ({
      ...(rollcalls[0] as RollCallSummary),
      id: `221-0724-v${String(i).padStart(3, "0")}`,
      title: `議案 ${i}`,
      session: i < IN_SESSION ? 221 : 220,
    }));
  const renderMany = (list: RollCallSummary[], session?: number) =>
    render(
      <MemoryRouter>
        <RollCallsPage rollcalls={list} session={session} onSessionChange={vi.fn()} meta={meta} />
      </MemoryRouter>,
    );
  const rows = () => screen.getAllByRole("listitem").length;

  it("回次「すべて」で FOLD 件を超えたら折りたたみ、残り件数を出す", () => {
    renderMany(many(TOTAL));
    expect(rows()).toBe(ROLLCALLS_FOLD);
    expect(screen.getByRole("button", { name: `さらに表示（残り${TOTAL - ROLLCALLS_FOLD}件）` })).toBeInTheDocument();
  });

  it("折りたたまれた先の案件も検索で見つかり、検索中は折りたたまない", async () => {
    renderMany(many(TOTAL));
    fireEvent.change(screen.getByRole("searchbox", { name: "案件名" }), { target: { value: "議案" } });
    expect(rows()).toBe(TOTAL);
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });

  it("件数の表示は折りたたんでも全件のまま", () => {
    renderMany(many(TOTAL));
    expect(screen.getByText(`${TOTAL}件`)).toBeInTheDocument();
  });

  it("「さらに表示」で全件出る", async () => {
    renderMany(many(TOTAL));
    fireEvent.click(screen.getByRole("button", { name: /さらに表示/ }));
    expect(rows()).toBe(TOTAL);
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });

  // Issue 393: 押すとボタンが消え、フォーカスが <body> に落ちていた。
  // キーボード / スクリーンリーダーの利用者は文書の先頭へ戻され、続きを読むには頭からたどり直すことになる。
  // **3箇所それぞれで**確かめる（1箇所だけ検査して他を落としたことが実際にある）。
  it("押した後、フォーカスが body に落ちず、続きの手前に移る（Issue 393）", async () => {
    renderMany(many(TOTAL));
    const button = screen.getByRole("button", { name: /さらに表示/ });
    button.focus();
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);

    expect(document.activeElement).not.toBe(document.body);
    expect((document.activeElement as HTMLElement).textContent).toContain("続きを表示しました");
  });

  it("回次で絞っている間は折りたたまない（絞った結果が FOLD を超えても全件）", () => {
    renderMany(many(TOTAL), 221);
    expect(IN_SESSION).toBeGreaterThan(ROLLCALLS_FOLD); // 絞った結果が閾値を超えていること自体を確かめる
    expect(rows()).toBe(IN_SESSION);
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });

  // 等価変異の記録（作業合意「落ちない変異が等価変異ならそう書いて残す」）:
  // `> ROLLCALLS_FOLD` を `>=` にしてもこのテストは落ちない。FOLD ちょうどのとき
  // `slice(0, FOLD)` は全件を返し、残りが 0 件なので MoreButton も描かれない——**挙動が同じ**。
  // テストが弱いのではなく、その2つが区別できないという事実の記録。
  it("FOLD 件ちょうどなら折りたたまない（境界）", () => {
    renderMany(many(ROLLCALLS_FOLD));
    expect(rows()).toBe(ROLLCALLS_FOLD);
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });
});

describe("RollCallsPage 質問主意書", () => {
  const type = (text: string) => userEvent.type(screen.getByRole("searchbox", { name: "案件名" }), text);
  const section = () => screen.findByRole("region", { name: "国会議員の質問" });
  const QUESTIONS: QuestionTitle[] = [
    { id: "222-sangiin-73", title: "オンライン接見の法制化に関する質問主意書", date: "2026-12-10", session: 222, house: "sangiin", memberId: "m_1", member: "参議 花子", answerDate: "2026-12-22", sourceUrl: "https://www.sangiin.go.jp/m222073.htm" },
    { id: "221-shugiin-5", title: "選択的夫婦別姓に関する質問主意書", date: "2026-03-01", session: 221, house: "shugiin", memberId: "h_1", member: "衆議 太郎", jointSubmitters: "衆議 太郎君外三名", sourceUrl: "https://www.shugiin.go.jp/221005.htm", answerUrl: "https://www.shugiin.go.jp/b221005.htm" },
    ...Array.from({ length: 7 }, (_, i): QuestionTitle => ({ id: `216-sangiin-${i}`, title: "外国人の在留に関する質問主意書", date: "2024-12-01", session: 216, house: "sangiin", memberId: `m_${i}`, member: `参議 ${i}郎`, sourceUrl: `https://www.sangiin.go.jp/${i}.htm` })),
  ];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const serve = (questions: () => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("/questions/titles.json") ? questions() : json(url.endsWith("/rollcall-titles.json") ? LOCAL : []))));
  beforeEach(() => serve(() => json(QUESTIONS)));

  it("採決に無い話題でも、質問した議員のページと、質問と答弁の公式の文書へ進める", async () => {
    renderPage();
    await type("選択的夫婦別姓");
    const row = within(await section()).getByRole("listitem");
    expect(row).toHaveTextContent("選択的夫婦別姓に関する質問主意書提出した議員 衆議 太郎（衆議院）2026.03.01 提出 ・ 第221回国会 ・ 提出者 衆議 太郎君外三名");
    expect(within(row).getAllByRole("link").map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["衆議 太郎", "/members/h_1"],
      ["質問主意書（衆議院のページ）", "https://www.shugiin.go.jp/221005.htm"],
      ["内閣の答弁（本文）", "https://www.shugiin.go.jp/b221005.htm"],
    ]);
  });

  it("賛否の記録と読ませず、採決の件数にも一覧にも入れない", async () => {
    renderPage();
    await type("選択的夫婦別姓");
    expect(await section()).toHaveTextContent("採決ではないので、賛否はありません。委員会や本会議で口頭でした質問は入っていません。");
    expect(await section()).toHaveTextContent("収録している 9 件（参議院は第216回国会から、衆議院は第221回国会から）のうち、件名が「選択的夫婦別姓」に一致した 1 件");
    expect(screen.getByRole("status")).toHaveTextContent("記名投票 4 件に、案件名が「選択的夫婦別姓」に一致するものはありません。質問主意書には 1 件、地方議会の表決には 2 件あり、下に出しています。");
  });

  it("答弁の本文が公開されていない質問は、受領日だけを書き、リンクを出さない", async () => {
    renderPage();
    await type("接見");
    expect(await section()).toHaveTextContent("2026.12.10 提出 ・ 第222回国会 ・ 答弁書受領 2026.12.22");
    expect(await section()).not.toHaveTextContent("内閣の答弁");
  });

  it("検索欄の下から、質問主意書の欄へ飛べる", async () => {
    renderPage();
    await type("外国人");
    const jump = await screen.findByRole("link", { name: /国会議員の質問主意書 7 件を見る/ });
    expect(jump).toHaveAttribute("href", `#${(await section()).id}`);
  });

  it("多いときは 5 件で折りたたみ、押すと全部出る", async () => {
    renderPage();
    await type("外国人");
    expect(within(await section()).getAllByRole("listitem")).toHaveLength(5);
    await userEvent.click(within(await section()).getByRole("button", { name: "さらに表示（残り2件）" }));
    expect(within(await section()).getAllByRole("listitem")).toHaveLength(7);
  });

  it("打つ前、読んでいる間、無いとき、失敗したときを、検索欄の下で書き分ける", async () => {
    let settle: (r: Response) => void = () => {};
    serve(() => new Promise((resolve) => (settle = resolve)));
    renderPage();
    expect(screen.getByText("国会議員の質問主意書も、件名でさがせます。")).toBeInTheDocument();
    await type("存在しない件名");
    expect(screen.getByText("質問主意書をさがしています。")).toBeInTheDocument();
    settle(json(QUESTIONS));
    expect(await screen.findByText("質問主意書は 0 件（参院第216回、衆院第221回から）")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "国会議員の質問" })).not.toBeInTheDocument();
  });

  it("取得に失敗したら、質問が無いかのように黙らない", async () => {
    serve(() => json(null, 500));
    renderPage();
    await type("外国人");
    expect(await screen.findByText("質問主意書の一覧は、取得に失敗しました。")).toBeInTheDocument();
  });
});

describe("RollCallsPage 国会での発言のさがし方", () => {
  const guide = () => screen.getByText("国会での発言はここに出ません。さがし方を見る").closest("details")!;

  it("打つ前から、発言が検索に入っていないことを閉じたまま読める", () => {
    renderPage();
    expect(guide()).not.toHaveAttribute("open");
  });

  it("見つからなくても発言が無いとは言えないと書き、打った言葉を案内に出す", async () => {
    renderPage();
    await userEvent.type(screen.getByRole("searchbox"), "闇バイト");
    await userEvent.click(screen.getByText("国会での発言はここに出ません。さがし方を見る"));
    expect(guide()).toHaveAttribute("open");
    expect(guide()).toHaveTextContent("ここで見つからなくても、発言が無いとは言えません。");
    expect(guide()).toHaveTextContent("キーワードの欄に「闇バイト」を打って検索してください");
  });

  it("公式サイトへのリンクに、打った言葉を載せない", async () => {
    renderPage();
    await userEvent.type(screen.getByRole("searchbox"), "闇バイト");
    expect(within(guide()).getByRole("link", { name: "国会会議録検索システム" })).toHaveAttribute("href", "https://kokkai.ndl.go.jp/");
  });
});
