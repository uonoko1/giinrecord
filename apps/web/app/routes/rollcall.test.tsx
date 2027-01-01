import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderToString } from "react-dom/server";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RollCall } from "../lib/data-contract";
import type { RollCallBill, RollCallOutcome } from "../lib/data-files";
import meta from "../test-fixtures/meta";
import fixture from "../test-fixtures/rollcall.json";
import { RollCallPage, loader, meta as routeMeta, shouldRevalidate } from "./rollcall";

const rollCall = fixture as RollCall;

function renderPage(rc: RollCall = rollCall, outcome: RollCallOutcome = {}) {
  return render(
    <MemoryRouter>
      <RollCallPage rollCall={rc} districts={[]} outcome={outcome} meta={meta} />
    </MemoryRouter>,
  );
}

describe("RollCallPage 見出し", () => {
  it("案件名・日付・回次・総数・結果（公表された集計）を出す", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(rollCall.title);
    expect(screen.getByText("2026.07.24")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "第221回国会の採決" })).toBeInTheDocument();
    expect(screen.getByText(/賛成 3 ・ 反対 6 ・ 投票総数 9/)).toBeInTheDocument();
  });
  it("出典（参院投票結果）へのリンクを持つ", () => {
    renderPage();
    const link = screen.getByRole("link", { name: /参議院 本会議投票結果/ });
    expect(link).toHaveAttribute("href", "https://www.sangiin.go.jp/japanese/touhyoulist/221/221-0724-v007.htm");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toMatch(/noopener/);
  });
});

const bill: RollCallBill = {
  session: 221,
  kind: "閣法",
  number: 1,
  submitterText: "内閣",
  referral: { shugiin: { committee: "財務金融", date: "2026-03-05" }, sangiin: { committee: "財政金融", date: "2026-03-23" } },
  result: { shugiin: "可決", sangiin: "可決", promulgated: "2026-03-31", lawNumber: "13" },
  status: "成立",
  sourceUrl: "https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/1DE14CE.htm",
};

describe("RollCallPage 議決の結果", () => {
  const NOT_MATCHED = /議決の結果.*照合できていない/;
  it("議決の結果の原文を、人数の前に出す", () => {
    renderPage(rollCall, { decision: "是認" });
    const result = screen.getByText("是認");
    expect(result.compareDocumentPosition(screen.getByText(/^賛成 3/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(NOT_MATCHED)).not.toBeInTheDocument();
  });
  it("結果が分からない採決は、人数から可否を補わず、載せていないことを書く", () => {
    renderPage(rollCall, {});
    expect(screen.getByText(NOT_MATCHED)).toBeInTheDocument();
    expect(document.querySelector(".rollcall-result")).toBeNull();
  });
});

describe("RollCallPage 審議の記録", () => {
  const section = () => screen.getByRole("region", { name: "審議の記録" });
  it("提出・付託委員会・両院の結果・審議状況・公布を原文で出し、両院の議案情報へリンクする", () => {
    renderPage(rollCall, { decision: "可決", bill });
    const rows = [...section().querySelectorAll("dl > div")].map((d) => [...d.children].map((c) => c.textContent).join(": "));
    expect(rows).toEqual([
      "提出: 第221回国会 ・ 閣法 第1号 ・ 内閣",
      "付託委員会: 衆・財務金融 ／ 参・財政金融",
      "両院の結果: 衆議院 可決 ・ 参議院 可決",
      "審議状況: 成立",
      "公布: 2026.03.31 ・ 法律番号 13",
    ]);
    expect(within(section()).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["https://www.sangiin.go.jp/japanese/joho1/kousei/gian/221/gian.htm", bill.sourceUrl]);
  });
  it("データに無い欄は行ごと出さない", () => {
    renderPage(rollCall, { decision: "承諾", bill: { session: 216, kind: "その他", kindText: "承諾", sourceUrl: bill.sourceUrl } });
    expect([...section().querySelectorAll("dl > div")].map((d) => d.textContent)).toEqual(["提出第216回国会 ・ 承諾"]);
    expect(section()).not.toHaveTextContent("PDF");
  });
  it("議案が決まらない採決にも、その回次の参議院の一覧へのリンクは出す", () => {
    renderPage(rollCall, { decision: "同意" });
    expect(within(section()).getAllByRole("link")).toHaveLength(1);
    expect(section().querySelector("dl")).toBeNull();
  });
});

describe("RollCallPage 参院の議案ページ", () => {
  it("議案ページの URL がデータにあれば、一覧ではなくそのページへリンクする", () => {
    const billUrl = "https://www.sangiin.go.jp/japanese/joho1/kousei/gian/221/meisai/m221080221001.htm";
    renderPage({ ...rollCall, billUrl }, { decision: "可決", bill });
    expect(screen.getByRole("link", { name: "参議院 議案情報（この件のページ）" })).toHaveAttribute("href", billUrl);
    expect(screen.queryByRole("link", { name: /一覧/ })).not.toBeInTheDocument();
  });
});

/** 表を 1 行ずつ、セルの字で読む。 */
const tableRows = () => within(screen.getByRole("table")).getAllByRole("row").map((r) => [...r.children].map((c) => c.textContent));
const headings = (level: number) => screen.getAllByRole("heading", { level }).map((h) => h.textContent);
const shugiin: RollCall = { ...rollCall, house: "shugiin", groups: [], totals: { yes: 3, no: 1, total: 4 }, votes: ["賛成", "反対", "賛成", "賛成"].map((value, i) => ({ memberId: "", nameText: `議員${i}`, group: "", value: value as "賛成" })) };

describe("RollCallPage 会派ごとの人数", () => {
  it("会派ごとに、人数・賛成・反対・投票なしを、人数の多い会派から出す", () => {
    renderPage();
    expect(tableRows()).toEqual([
      ["会派", "人数", "賛成", "反対", "投票なし"],
      ["れいわ新選組", "5", "1", "3", "1"],
      ["自由民主党・無所属の会", "3", "0", "3", "0"],
      ["沖縄の風", "2", "2", "0", "0"],
    ]);
  });
  it("表の数を押すと、その会派のその賛否の議員に着く", () => {
    renderPage();
    const links = within(screen.getByRole("table")).getAllByRole("link");
    expect(links).toHaveLength(5);
    for (const link of links) {
      const heading = document.querySelector(link.getAttribute("href")!)!;
      expect(heading.textContent).toContain(link.closest("tr")!.firstElementChild!.textContent);
      const names = within(heading.nextElementSibling as HTMLElement).getAllByRole("img").map((i) => i.getAttribute("aria-label"));
      expect(new Set(names)).toEqual(new Set([link.getAttribute("aria-label")!.split(" ")[0]]));
      expect(link).toHaveTextContent(String(names.length));
    }
  });
  it("公表された集計に無い会派の票も落とさず、そう書いて表の最後に置く", () => {
    const stray = { memberId: "", nameText: "迷子 一郎", group: "記録に無い会派", value: "賛成" as const };
    renderPage({ ...rollCall, votes: [...rollCall.votes, stray] });
    expect(tableRows().at(-1)).toEqual(["記録に無い会派", "1", "1", "0", "0"]);
    expect(screen.getByText("記録に無い会派は、公表された会派別の集計にありません。")).toBeInTheDocument();
    expect(screen.getByText("迷子 一郎")).toBeInTheDocument();
  });
  it("票が 1 つも無い採決でも落ちず、空の旨を出す", () => {
    renderPage({ ...rollCall, groups: [], votes: [] });
    expect(screen.getByText("個人別の票はありません。")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

describe("RollCallPage 議員の一覧", () => {
  it("人数の少ない側から並べ、「投票なし」は 1 名でも最後に置き、その決まりを書く", () => {
    renderPage();
    expect(headings(2)).toEqual(["会派ごとの人数", "審議の記録", "選挙区でさがす", "賛成", "反対", "投票なし"]);
    expect(screen.getByText("10名の一覧へ（人数の少ない側から、「投票なし」は最後）")).toBeInTheDocument();
  });
  it("反対のほうが少なければ、反対が先になる。目次からそこへ行ける", () => {
    const votes = rollCall.votes.map((v) => (v.group.startsWith("自由民主党") ? { ...v, value: "賛成" as const } : v));
    renderPage({ ...rollCall, votes });
    expect(headings(2).slice(3)).toEqual(["反対", "賛成", "投票なし"]);
    const link = within(screen.getByRole("region", { name: "会派ごとの人数" })).getByRole("link", { name: "反対" });
    expect(link.parentElement).toHaveTextContent("反対 3名");
    expect(document.querySelector(link.getAttribute("href")!)).toHaveTextContent(/^反対$/);
  });
  it("全会一致なら、並べ替えたとは書かない", () => {
    renderPage({ ...rollCall, votes: rollCall.votes.map((v) => ({ ...v, value: "賛成" as const })) });
    expect(screen.getByText("10名の一覧へ")).toBeInTheDocument();
    expect(headings(2).slice(3)).toEqual(["賛成"]);
  });
  it("賛否の中では会派ごとに分け、会派の何名のうち何名かを添え、会派の中は原文の順", () => {
    renderPage();
    const against = screen.getByRole("region", { name: "反対" });
    expect(within(against).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["れいわ新選組5名のうち3名", "自由民主党・無所属の会3名のうち3名"]);
    const rows = within(against).getAllByRole("listitem");
    expect(rows.slice(-3).map((r) => r.textContent)).toEqual(["反対青木 一彦", "反対赤松 健", "反対浅尾 慶一郎"]);
    expect(within(rows.at(-3)!).getByRole("link", { name: "青木 一彦" })).toHaveAttribute("href", "/members/m_010001");
  });
  it("JavaScript が無くても、全員がちょうど 1 回ずつ出る", () => {
    const html = renderToString(
      <MemoryRouter>
        <RollCallPage rollCall={rollCall} districts={[]} outcome={{}} meta={meta} />
      </MemoryRouter>,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    const names = [...doc.querySelectorAll(".rollcall-vote")].map((li) => li.children[1]!.textContent);
    expect(names.sort()).toEqual(rollCall.votes.map((v) => v.nameText).sort());
    expect(doc.querySelector("details, [hidden]")).toBeNull();
  });
  it("名寄せできなかった議員（memberId が空）はリンクにしない", () => {
    renderPage();
    expect(screen.getByText("伊勢崎 賢治")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "伊勢崎 賢治" })).not.toBeInTheDocument();
  });
  it("「投票なし」は欠席と棄権を区別せずそのまま出す", () => {
    renderPage();
    const section = screen.getByRole("region", { name: "投票なし" });
    expect(within(section).getByText("天畠 大輔")).toBeInTheDocument();
    expect(section.textContent).not.toMatch(/欠席|棄権/);
  });
});

describe("RollCallPage 衆議院の記名投票", () => {
  it("会派が会議録に無いので、会派の表も会派の見出しも出さず、賛否の一覧だけを少ない側から出す", () => {
    renderPage(shugiin);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("heading", { level: 3 })).toEqual([]);
    expect(headings(2).slice(0, 1)).toEqual(["賛否ごとの一覧"]);
    expect(headings(2).slice(-2)).toEqual(["反対", "賛成"]);
    expect(screen.getByRole("region", { name: "反対" })).toHaveTextContent("4名のうち1名 ・ 会議録の「否とする議員」");
  });
  it("議案情報の会派の態度は、推定として、本人の票ではないと書いて出す", () => {
    renderPage(shugiin, { groupStance: { yes: ["甲党", "乙党"], no: ["丙党"] } });
    const box = screen.getByRole("heading", { level: 3, name: "会派の態度（推定）" }).parentElement!;
    expect([...box.querySelectorAll("dl > div")].map((d) => d.textContent)).toEqual(["賛成会派甲党、乙党", "反対会派丙党"]);
    expect(box).toHaveTextContent("議員ひとりひとりの票ではない");
  });
});

describe("RollCallPage フッター", () => {
  it("取得日時を出す", () => {
    renderPage();
    expect(within(screen.getByText(/^出典/).closest("footer") as HTMLElement).getByText("2025.04.01 03:00")).toBeInTheDocument();
  });
});

describe("meta()", () => {
  const args = { data: { rollCall: { ...rollCall, id: "r_1" }, outcome: { decision: "否決" }, meta }, location: { pathname: "/rollcalls/209/r_old" } } as unknown as Parameters<typeof routeMeta>[0];
  it("title は案件名・議決日・賛否で、議事日程の番号は付けない", () => {
    const title = "日程第１１　森林法の一部を改正する法律案（内閣提出、衆議院送付）";
    const tags = routeMeta({ ...args, data: { rollCall: { ...rollCall, title }, districts: [], outcome: {}, meta } });
    expect(tags).toContainEqual({ title: "森林法の一部を改正する法律案（内閣提出、衆議院送付） ・ 参議院 2026.07.24 採決の賛否 ・ 議員レコード" });
    expect(tags).toContainEqual({ name: "description", content: expect.stringContaining("2026.07.24") });
  });
  it("説明文は日付・議決の結果・人数から始まり、結果が分からなければ人数だけを書く", () => {
    const description = (outcome: RollCallOutcome) => routeMeta({ ...args, data: { rollCall, districts: [], outcome, meta } }).find((t) => "name" in t && t.name === "description");
    expect(description({ decision: "否決" })).toMatchObject({ content: expect.stringMatching(/^2026\.07\.24 参議院本会議 否決。賛成 3 ・ 反対 6 ・ 投票総数 9。/) });
    expect(description({})).toMatchObject({ content: expect.stringMatching(/^2026\.07\.24 参議院本会議の記名投票。賛成 3 ・ 反対 6 ・ 投票総数 9。/) });
  });
  it("canonical（前の URL で開いても、いまの id の URL）と OGP（article）を持つ", () => {
    const tags = routeMeta(args);
    expect(tags).toContainEqual({ tagName: "link", rel: "canonical", href: "/rollcalls/221/r_1" });
    expect(tags).toContainEqual({ property: "og:type", content: "article" });
  });
  it("data が無ければサイト名だけ", () => {
    expect(routeMeta({ data: undefined, location: { pathname: "/x" } } as unknown as Parameters<typeof routeMeta>[0])).toEqual([
      { title: "議員レコード" },
    ]);
  });
});

describe("RollCallPage 選挙区", () => {
  const DISTRICTS: Record<string, string> = { m_010001: "鳥取・島根", m_022003: "東京", m_016007: "沖縄", m_025027: "沖縄" };
  const located = { ...rollCall, votes: rollCall.votes.filter((v) => v.memberId in DISTRICTS || !v.memberId).map((v) => (v.memberId ? { ...v, district: DISTRICTS[v.memberId] } : v)) };
  function Search() {
    return <output data-testid="search">{decodeURIComponent(useLocation().search)}</output>;
  }
  function renderAt(url: string) {
    render(
      <MemoryRouter initialEntries={[url]}>
        <RollCallPage rollCall={located} districts={["東京", "鳥取・島根", "沖縄"]} outcome={{}} meta={meta} />
        <Search />
      </MemoryRouter>,
    );
    return screen.getByRole("region", { name: "選挙区でさがす" });
  }

  it("JavaScript が無くても、氏名の横に選挙区が出る。照合できない票には出さず、その人数を書く", () => {
    const html = renderToString(
      <MemoryRouter>
        <RollCallPage rollCall={located} districts={["東京", "鳥取・島根", "沖縄"]} outcome={{}} meta={meta} />
      </MemoryRouter>,
    );
    const doc = new DOMParser().parseFromString(html, "text/html");
    const rows = [...doc.querySelectorAll(".rollcall-vote")].map((li) => li.textContent);
    expect(rows).toContain("反対青木 一彦鳥取・島根");
    expect(rows).toContain("賛成伊勢崎 賢治");
    expect(rows).toHaveLength(located.votes.length);
    expect(html).toContain("1名は、名簿と照合できず");
  });
  it("選挙区を選ぶと、その選挙区の議員の票だけが会派付きで出て、選んだ選挙区は URL に残る", async () => {
    const region = renderAt("/rollcalls/221/x");
    expect(within(region).queryAllByRole("listitem")).toHaveLength(0);
    await userEvent.selectOptions(within(region).getByRole("combobox", { name: "選挙区" }), "沖縄");
    expect(within(region).getAllByRole("listitem").map((r) => r.textContent)).toEqual(["賛成伊波 洋一沖縄の風", "賛成高良 沙哉沖縄の風"]);
    expect(within(region).getByRole("status")).toHaveTextContent("沖縄の議員 2名");
    expect(screen.getByTestId("search")).toHaveTextContent("?district=沖縄");
  });
  it("選挙区つきの URL で開くと、選んだ状態で出る", () => {
    expect(within(renderAt("/rollcalls/221/x?district=東京")).getAllByRole("listitem").map((r) => r.textContent)).toEqual(["反対赤松 健自由民主党・無所属の会"]);
  });
  it("データに無い選挙区の URL は、選ばれていない扱いにする", () => {
    const region = renderAt("/rollcalls/221/x?district=横浜");
    expect(within(region).queryAllByRole("listitem")).toHaveLength(0);
    expect(within(region).getByRole("combobox", { name: "選挙区" })).toHaveValue("");
    expect(within(region).getByRole("status")).toBeEmptyDOMElement();
  });
  it("照合できた票が 1 つも無い採決には、選択欄を出さず、載せていないことを書く", () => {
    renderPage();
    const region = screen.getByRole("region", { name: "選挙区でさがす" });
    expect(within(region).queryByRole("combobox")).not.toBeInTheDocument();
    expect(region).toHaveTextContent("選挙区を載せていません");
  });
  it("選挙区を選んだだけでは、データを取り直さない", () => {
    const at = (url: string) => new URL(url, "https://giinrecord.jp");
    const ask = (to: string) => shouldRevalidate({ currentUrl: at("/rollcalls/221/x"), nextUrl: at(to), defaultShouldRevalidate: true } as never);
    expect(ask("/rollcalls/221/x?district=東京")).toBe(false);
    expect(ask("/rollcalls/221/y")).toBe(true);
  });
});

describe("loader 選挙区", () => {
  let dir: string;
  const write = async (file: string, value: unknown) => {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), JSON.stringify(value));
  };
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "rollcall-district-"));
    vi.stubEnv("SEIJI_DATA_DIR", dir);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true });
  });
  it("選挙の後の名簿しか無い回次でも、採決の日の選挙区を付ける", async () => {
    const votes = [
      { memberId: "m_1", nameText: "移った 人", group: "あ", value: "賛成" },
      { memberId: "", nameText: "照合 できず", group: "あ", value: "賛成" },
    ];
    await write("rollcalls/217/217-0620-v001.json", { ...rollCall, id: "217-0620-v001", session: 217, date: "2025-06-20", votes });
    await write("members/m_1.json", { terms: [{ district: "比例", sessionFrom: 217, sessionTo: 222, to: "2031-07-28" }, { district: "鳥取・島根", sessionFrom: 216, sessionTo: 216, to: "2025-07-28" }] });
    const data = await loader({ params: { session: "217", id: "217-0620-v001" } } as never);
    expect(data.rollCall.votes.map((v) => v.district)).toEqual(["鳥取・島根", undefined]);
    expect(data.districts).toEqual(["鳥取・島根"]);
  });
});
