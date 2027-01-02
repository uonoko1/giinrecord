/** 衆議院の記名投票（会議録）を、参議院の採決と同じ画面に、混同せずに出すこと。 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemberDetail, RollCall, RollCallSummary, VoteEntry } from "../lib/data-contract";
import aisawa from "../test-fixtures/compare/h_41f223ac28.json";
import aoki from "../test-fixtures/compare/h_dcf5bd65bf.json";
import sangiinRollCalls from "../test-fixtures/data/rollcalls/index.json";
import shugiinMember from "../test-fixtures/member-shugiin.json";
import meta from "../test-fixtures/meta";
import { ComparePage } from "./compare";
import { MemberPage, meta as memberMeta } from "./member";
import { RollCallPage, type RollCallLoaderData, loader, meta as rollCallMeta } from "./rollcall";
import { RollCallsPage, meta as listMeta } from "./rollcalls";
import { renderInRouter } from "../test-tools/render-in-router";

const RECORD = "https://kokkai.ndl.go.jp/txt/122105254X00620260313/43";
const ID = "221-0313-h002";
const TITLE = "令和八年度一般会計予算外二案";
const RESULT = "可決（賛成 2・反対 1）";
const rollCall: RollCall = {
  id: ID, house: "shugiin", session: 221, date: "2026-03-13", title: TITLE, totals: { total: 4, yes: 2, no: 1 }, groups: [], billIds: ["221-予算-1", "221-予算-2"], sourceUrl: RECORD,
  votes: [
    { memberId: "h_1", nameText: "逢沢 一郎", group: "", value: "賛成" },
    { memberId: "", nameText: "名簿 に無い", group: "", value: "賛成" },
    { memberId: "h_2", nameText: "畑野 君枝", group: "", value: "反対" },
  ],
};
const summary: RollCallSummary = { id: ID, house: "shugiin", session: 221, date: "2026-03-13", title: TITLE, totals: rollCall.totals, result: RESULT, sourceUrl: RECORD };
const voteRow = (value: VoteEntry["value"]): VoteEntry => ({ kind: "vote", session: 221, date: "2026-03-13", rollCallId: ID, title: TITLE, value, result: RESULT, sourceUrl: RECORD });
const withVote = (m: object, value: VoteEntry["value"]): MemberDetail => ({ ...(m as MemberDetail), timeline: [voteRow(value), ...(m as MemberDetail).timeline] });

afterEach(() => vi.unstubAllEnvs());

/** `data/` に置いたファイルから、本番と同じ loader で読む。 */
async function load(stances: (object | undefined)[] = []): Promise<RollCallLoaderData> {
  const dir = await mkdtemp(path.join(tmpdir(), "shugiin-votes-"));
  const write = async (file: string, value: unknown) => {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), JSON.stringify(value));
  };
  const bill = (n: number, title: string) => ({ id: `221-予算-${n}`, session: 221, kind: "予算", number: n, title, house: "shugiin", submitterText: "内閣", result: { shugiin: "可決" }, shugiinGroupStance: stances[n - 1], sourceUrl: `https://www.shugiin.go.jp/keika/${n}.htm` });
  await write(`rollcalls/221/${ID}.json`, rollCall);
  await write("rollcalls/index.json", [summary]);
  await write("bills/221/221-予算-1.json", bill(1, "令和八年度一般会計予算"));
  await write("bills/221/221-予算-2.json", bill(2, "令和八年度特別会計予算"));
  await write("members/h_1.json", { terms: [{ district: "岡山2", sessionFrom: 223 }, { district: "岡山1", sessionFrom: 221, sessionTo: 222 }] });
  await write("members/h_2.json", { terms: [{ district: "（比）南関東", sessionFrom: 221 }] });
  vi.stubEnv("SEIJI_DATA_DIR", dir);
  try {
    return await loader({ params: { session: "221", id: ID } } as never);
  } finally {
    await rm(dir, { recursive: true });
  }
}

describe("採決のページ", () => {
  it("衆議院と書き、賛成と反対に分けて、氏名・そのときの選挙区・議員ページへのリンクを出す", async () => {
    const data = await load();
    render(<MemoryRouter><RollCallPage {...data} /></MemoryRouter>);
    expect(screen.getByText("衆議院本会議 ・ 記名投票")).toBeInTheDocument();
    expect(screen.getByText("賛成 2 ・ 反対 1 ・ 無効 1 ・ 投票総数 4")).toBeInTheDocument();
    const rows = (name: string) => within(screen.getByRole("region", { name })).getAllByRole("listitem").map((r) => r.textContent);
    expect([rows("賛成"), rows("反対")]).toEqual([["賛成逢沢 一郎岡山1", "賛成名簿 に無い"], ["反対畑野 君枝（比）南関東"]]);
    expect(screen.getByRole("region", { name: "賛成" })).toHaveTextContent("2名 ・ 会議録の「可とする議員」");
    expect(screen.getByRole("link", { name: "逢沢 一郎" })).toHaveAttribute("href", "/members/h_1");
    expect(screen.queryByRole("link", { name: "名簿 に無い" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "出典：国会会議録 衆議院本会議" })).toHaveAttribute("href", RECORD);
    expect(document.body).not.toHaveTextContent("参議院の");
    expect(document.body).not.toHaveTextContent("投票なし");
  });
  it.each([
    ["どの議案も、採決の日に同じ会派の賛否で議決されていれば出す", [{}, {}], { yes: ["甲党"], no: ["乙党"] }],
    ["議案で会派の賛否が違えば、どちらの採決か分からないので出さない", [{}, { no: ["丙党"] }], undefined],
    ["別の日に議決された議案の会派の賛否は出さない", [{ date: "2026-03-30" }, { date: "2026-03-30" }], undefined],
    ["1 つの議案にしか載っていなければ出さない", [{}, undefined], undefined],
  ])("会派の態度: %s", async (_, stances, expected) => {
    const data = await load(stances.map((s) => s && { date: "2026-03-13", stanceText: "多数", yes: ["甲党"], no: ["乙党"], ...s }));
    expect(data.outcome.groupStance).toEqual(expected);
  });
  it("まとめて採決した議案は、まとめたことと、それぞれの議案情報を出す", async () => {
    const data = await load();
    render(<MemoryRouter><RollCallPage {...data} /></MemoryRouter>);
    const section = screen.getByRole("region", { name: "審議の記録" });
    expect(section).toHaveTextContent("複数の議案をまとめて 1 回で採決したものです。");
    expect(within(section).getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["令和八年度一般会計予算", "令和八年度特別会計予算"]);
    expect(within(section).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["https://www.shugiin.go.jp/keika/1.htm", "https://www.shugiin.go.jp/keika/2.htm"]);
  });
  it("議案に結び付かない採決は、その回次の議案の一覧へ送る", () => {
    render(<MemoryRouter><RollCallPage rollCall={{ ...rollCall, title: "決議案" }} districts={[]} outcome={{ decision: "否決" }} meta={meta} /></MemoryRouter>);
    const section = screen.getByRole("region", { name: "審議の記録" });
    expect(within(section).getByRole("link")).toHaveAttribute("href", "https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/kaiji221.htm");
    expect(section).not.toHaveTextContent("まとめて");
  });
  it("検索結果に出る題と説明も衆議院", async () => {
    const tags = JSON.stringify(rollCallMeta({ data: await load(), location: { pathname: "/" } } as never));
    expect(tags).toContain("衆議院 2026.03.13 採決の賛否");
    expect(tags).toContain("衆議院本会議 可決。");
    expect(tags).not.toContain("参議院");
  });
});

describe("採決の一覧", () => {
  const rows = [...(sangiinRollCalls as RollCallSummary[]), summary];
  const show = (url = "/rollcalls") => render(<MemoryRouter initialEntries={[url]}><RollCallsPage rollcalls={rows} session={undefined} meta={meta} onSessionChange={() => {}} /></MemoryRouter>);
  const titles = () => within(screen.getAllByRole("list")[0]!).getAllByRole("link").map((a) => a.getAttribute("href"));
  it("両院を並べ、どの行にも院を書く", () => {
    show();
    expect(titles()).toHaveLength(5);
    expect(screen.getByRole("link", { name: TITLE }).closest("li")).toHaveTextContent("第221回 衆議院 ・ 可決（賛成 2・反対 1）");
    expect(screen.getAllByText(/第22\d回 参議院/)).toHaveLength(4);
    expect(screen.getByText("衆参の本会議 ・ 記名投票")).toBeInTheDocument();
    expect(screen.getByText(/いま 1 件/)).toBeInTheDocument();
  });
  it("院で絞れる。議会のページからは、絞った状態で開く", async () => {
    show("/rollcalls?house=shugiin");
    expect(titles()).toEqual([`/rollcalls/221/${ID}`]);
    expect(screen.getByRole("combobox", { name: "院" })).toHaveValue("shugiin");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "院" }), "参議院");
    expect(titles()).not.toContain(`/rollcalls/221/${ID}`);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "院" }), "すべて");
    expect(titles()).toHaveLength(5);
  });
  it("題は、その回次に在る院だけを名乗る", () => {
    const title = (session?: number) => JSON.stringify(listMeta({ data: { rollcalls: rows, meta }, params: { session: session?.toString() }, location: { pathname: "/" } } as never));
    expect(title(221)).toContain("衆参の本会議の採決");
    expect(title(220)).toContain("参議院本会議の採決");
  });
});

describe("議員のページ", () => {
  it("記名投票を、会派の態度（推定）とは別に、本人の記録として出す。出典は会議録", async () => {
    const detail = withVote(shugiinMember, "反対");
    renderInRouter(<MemberPage detail={detail} meta={meta} />);
    expect(screen.getByText("記名採決").nextElementSibling).toHaveTextContent("1");
    await userEvent.click(within(screen.getByRole("tablist", { name: "本人の記録" })).getByRole("tab", { name: /^採決/ }));
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByRole("img", { name: "反対" })).toHaveAttribute("data-tone", "no");
    expect(within(panel).getByRole("link", { name: TITLE })).toHaveAttribute("href", `/rollcalls/221/${ID}`);
    expect(within(panel).getAllByRole("link", { name: "会議録" })[0]).toHaveAttribute("href", RECORD);
    expect(within(panel).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["日付", "案件", "本人", "結果", "出典"]);
    expect(panel).toHaveTextContent("理由（議長・欠席・棄権など）が書かれていない");
  });
  it("説明文は、記名投票の記録がある議員だけ、賛否に触れる", () => {
    const text = (detail: MemberDetail) => JSON.stringify(memberMeta({ data: { detail, meta }, location: { pathname: "/" } } as never));
    expect(text(withVote(shugiinMember, "反対"))).toContain("本会議の記名投票の賛否");
    expect(text(shugiinMember as MemberDetail)).not.toContain("記名投票");
  });
});

describe("比較", () => {
  it("衆議院議員どうしの記名投票を、推定と分けて「事実」として並べる", async () => {
    const members: Record<string, MemberDetail> = { a: withVote(aisawa, "賛成"), b: withVote(aoki, "反対") };
    render(<MemoryRouter><ComparePage ids={["a", "b"]} load={async (id) => members[id] ?? null} meta={meta} /></MemoryRouter>);
    const facts = await screen.findByRole("table", { name: "採決（事実）" });
    expect(within(facts).getAllByRole("img").map((i) => i.getAttribute("aria-label"))).toEqual(["賛成", "反対"]);
    expect(within(facts).getByRole("link", { name: "会議録" })).toHaveAttribute("href", RECORD);
    expect(screen.getByRole("heading", { name: "事実" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "推定" })).toBeInTheDocument();
    expect(screen.getByText(/衆議院の本会議の記名投票。/)).not.toHaveTextContent("参議院");
  });
});
