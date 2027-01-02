/** 内閣総理大臣の指名の投票先を、賛否の採決と混ぜずに、議員のページ・指名のページ・採決の一覧に出すこと。 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Nomination } from "@seiji-kiroku/shared";
import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { DatasetSource, MemberDetail, RollCallSummary, VoteEntry } from "../lib/data-contract";
import { dataHeadChars } from "../lib/head-font-data-chars";
import { readHeadFontDataSource } from "../lib/head-font-data-source";
import { memberSources } from "../lib/member-sources";
import { type MemberNomination, nominationSummary, nominationsOf } from "../lib/nominations";
import { checkPageFacts } from "../lib/page-facts";
import { prerenderPaths } from "../lib/prerender";
import { expectedPages } from "../lib/smoke";
import rollcallIndex from "../test-fixtures/data/rollcalls/index.json";
import sangiinMember from "../test-fixtures/member.json";
import shugiinMember from "../test-fixtures/member-shugiin.json";
import meta from "../test-fixtures/meta";
import { loader as memberLoader, MemberPage } from "./member";
import { loader, meta as pageMeta, NominationPage, type NominationLoaderData } from "./nomination";
import { RollCallsPage } from "./rollcalls";
import { markupInRouter, renderInRouter } from "../test-tools/render-in-router";

const PDF = "https://www.sangiin.go.jp/japanese/touhyoulist/221/221-0218-v002.pdf";
const RECORD = "https://kokkai.ndl.go.jp/txt/122105254X00120260218/33";
const runoff: Nomination = {
  id: "221-0218-v002", house: "sangiin", session: 221, date: "2026-02-18", title: "内閣総理大臣の指名　決選投票", total: 4, sourceUrl: PDF,
  tallies: [{ ballot: "候補甲", count: 2 }, { ballot: "無効", count: 1 }, { ballot: "白票", count: 1 }],
  votes: [
    { memberId: "m_1", nameText: "一 郎", group: "甲会", ballot: "候補甲" },
    { memberId: "", nameText: "名簿 に無い", group: "甲会", ballot: "候補甲" },
    { memberId: "m_2", nameText: "二 郎", group: "乙会", ballot: "無効" },
    { memberId: "m_3", nameText: "三 郎", group: "乙会", ballot: "白票" },
  ],
};
const lower: Nomination = {
  id: "221-0218-n001", house: "shugiin", session: 221, date: "2026-02-18", title: "内閣総理大臣の指名", total: 1, sourceUrl: RECORD,
  tallies: [{ ballot: "候補乙", count: 1 }], votes: [{ memberId: "h_1", nameText: "四 郎", group: "", ballot: "候補乙" }],
  outcomeText: "候補乙君を本院において内閣総理大臣に指名することに決まりました。",
};
const earlier: Nomination = { ...runoff, id: "219-1021-v001", session: 219, date: "2025-10-21", title: "内閣総理大臣の指名（１回目の投票）" };
const all = [runoff, lower, earlier];

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "nominations-"));
  await mkdir(path.join(dir, "members"));
  await writeFile(path.join(dir, "nominations.json"), JSON.stringify(all));
  for (const [id, terms] of [["m_1", [{ district: "東京", to: "2028-07-25" }]], ["m_2", [{ district: "比例", to: "2031-07-28" }]], ["h_1", [{ district: "岡山1", sessionFrom: 221 }]]] as const) {
    await writeFile(path.join(dir, "members", `${id}.json`), JSON.stringify({ ...sangiinMember, id, terms }));
  }
  vi.stubEnv("SEIJI_DATA_DIR", dir);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

const load = (id: string): Promise<NominationLoaderData> => loader({ params: { id } } as never);
const show = (data: NominationLoaderData, url = "/") => render(<MemoryRouter initialEntries={[url]}><NominationPage {...data} meta={meta} /></MemoryRouter>);
const rows = (name: string) => within(screen.getByRole("region", { name })).getAllByRole("listitem").map((r) => r.textContent);

describe("指名のページ", () => {
  it("票数と、投票先ごとの議員・会派・そのときの選挙区を、公表の順に出す。無効と白票は一次資料の言葉のまま", async () => {
    show(await load(runoff.id));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("内閣総理大臣の指名 決選投票");
    expect(screen.getByText("投票総数 4")).toBeInTheDocument();
    expect([...screen.getByRole("region", { name: "票数" }).querySelectorAll("dl > div")].map((r) => r.textContent)).toEqual(["候補甲2", "無効1", "白票1"]);
    expect([rows("候補甲"), rows("無効"), rows("白票")]).toEqual([["一 郎甲会 ・ 東京", "名簿 に無い甲会"], ["二 郎乙会 ・ 比例"], ["三 郎乙会"]]);
    expect(screen.getByRole("link", { name: "一 郎" })).toHaveAttribute("href", "/members/m_1");
    expect(screen.queryByRole("link", { name: "名簿 に無い" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^出典/ })).toHaveAttribute("href", PDF);
    expect(document.querySelectorAll("[data-value]")).toHaveLength(0);
    expect(rows("同じ日の投票")).toEqual(["2026.02.18 衆議院 内閣総理大臣の指名"]);
  });
  it("選挙区を選ぶと、その議員がだれに投票したかを出す", async () => {
    show(await load(runoff.id), "/?district=東京");
    expect(rows("選挙区でさがす")).toEqual(["一 郎候補甲 に投票"]);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "選挙区" }), "比例");
    expect(rows("選挙区でさがす")).toEqual(["二 郎無効"]);
  });
  it("衆議院は、会議録の文をそのまま引き、会派が無いことを書く", async () => {
    show(await load(lower.id));
    expect(screen.getByText(`会議録の記述：「${lower.outcomeText}」`)).toBeInTheDocument();
    expect(screen.getByText(/会派も会議録の一覧に無いので/)).toBeInTheDocument();
    expect(rows("候補乙")).toEqual(["四 郎岡山1"]);
  });
  it("検索結果に出る題と説明に、院・日付・票数がある。無い id は 404", async () => {
    const tags = JSON.stringify(pageMeta({ data: await load(runoff.id) } as never));
    expect(tags).toContain("内閣総理大臣の指名　決選投票 ・ 参議院 2026.02.18 議員ごとの投票先");
    expect(tags).toContain("候補甲 2 ・ 無効 1 ・ 白票 1 ・ 投票総数 4");
    await expect(load("221-0218-v009")).rejects.toMatchObject({ status: 404 });
  });
});

describe("議員のページ", () => {
  const mine: MemberNomination[] = [...nominationsOf([runoff], "m_1"), ...nominationsOf([runoff], "m_2").map((n) => ({ ...n, id: "x" })), ...nominationsOf([lower], "h_1")];
  const member = sangiinMember as unknown as MemberDetail;
  it("loader が、その議員の投票だけを渡す", async () => {
    const { nominations } = await memberLoader({ params: { id: "m_1" } } as never);
    expect(nominations?.map((n) => [n.id, n.ballot])).toEqual([[runoff.id, "候補甲"], [earlier.id, "候補甲"]]);
  });
  it("「◯◯ に投票」と日付・件名・一次資料を出し、指名のページへ送る", () => {
    renderInRouter(<MemberPage detail={member} meta={meta} nominations={mine} />);
    expect(rows("内閣総理大臣の指名")).toEqual(["候補甲 に投票2026.02.18 ・ 内閣総理大臣の指名　決選投票 ・ 参院投票結果", "無効2026.02.18 ・ 内閣総理大臣の指名　決選投票 ・ 参院投票結果", "候補乙 に投票2026.02.18 ・ 内閣総理大臣の指名 ・ 会議録"]);
    expect(screen.getByRole("link", { name: "候補乙 に投票" })).toHaveAttribute("href", "/nominations/221-0218-n001");
    expect(screen.getByRole("link", { name: "会議録" })).toHaveAttribute("href", RECORD);
  });
  it("足すのは指名の欄だけで、件数・タブ・採決の表は変わらない。採決のタブでも見え、ほかのタブには出さない", async () => {
    const html = (nominations?: MemberNomination[]) => markupInRouter(<MemberPage detail={member} meta={meta} nominations={nominations} />);
    expect(html(mine).replace(/<details class="member-session"><summary class="member-session-head"><h2 id="nominations".*?<\/details>/s, "")).toBe(html());
    renderInRouter(<MemberPage detail={member} meta={meta} nominations={mine} />);
    await userEvent.click(screen.getByRole("tab", { name: /^採決/ }));
    expect(rows("内閣総理大臣の指名")).toHaveLength(3);
    await userEvent.click(screen.getByRole("tab", { name: /^提出法案/ }));
    expect(screen.queryByRole("region", { name: "内閣総理大臣の指名" })).not.toBeInTheDocument();
  });
  it("日付順の記録の上では畳んでおき、最新の採決と読ませない。いつの投票か、何回分あるかは、畳んだまま分かる。1 回だけなら畳まない", async () => {
    const { unmount } = renderInRouter(<MemberPage detail={member} meta={meta} nominations={[...mine, ...nominationsOf([earlier], "m_1")]} />);
    const head = screen.getByRole("heading", { name: "内閣総理大臣の指名" }).closest("summary")!;
    expect(screen.getByRole("link", { name: "候補乙 に投票", hidden: true })).not.toBeVisible();
    expect(head).toHaveTextContent("内閣総理大臣の指名2025.10〜2026.024回");
    await userEvent.click(head);
    expect(screen.getByRole("link", { name: "候補乙 に投票" })).toBeVisible();
    unmount();
    renderInRouter(<MemberPage detail={member} meta={meta} nominations={mine.slice(-1)} />);
    expect(screen.getByRole("link", { name: "候補乙 に投票" })).toBeVisible();
  });
  it("出典の欄に、投票のある回次の一覧だけを足す", () => {
    const source = (session: number): DatasetSource => ({ name: `参議院 内閣総理大臣の指名 投票結果（第${session}回）`, url: `https://example.com/${session}`, fetchedAt: "2026-12-31T00:00:00.000Z", house: "sangiin", kind: "nomination" });
    const names = (nominations: MemberNomination[]) => memberSources([source(219), source(221)], { ...member, timeline: [] }, 0, nominations).map((s) => s.url);
    expect([names([]), names(mine)]).toEqual([[], ["https://example.com/221"]]);
  });
});

describe("衆議院議員のページの、本人の最新の採決", () => {
  const vote = (date: string, title: string): VoteEntry => ({ kind: "vote", date, session: 221, rollCallId: `221-${title}`, title, value: "反対", result: "可決（賛成 350・反対 109）", sourceUrl: RECORD });
  const stance = shugiinMember.timeline.find((e) => e.kind === "stance")!;
  const votes = [vote("2026-03-13", "予算"), vote("2026-03-13", "解任決議案"), vote("2026-02-27", "古い採決")];
  const page = (timeline: unknown[], props: Partial<Parameters<typeof MemberPage>[0]> = {}) =>
    renderInRouter(<MemberPage detail={{ ...shugiinMember, timeline: [{ ...stance, date: "2026-12-01" }, ...timeline] } as MemberDetail} meta={meta} nominations={nominationsOf([lower], "h_1")} {...props} />);
  const latest = () => screen.queryByRole("region", { name: /^本人の最新の採決/ });

  it("首相指名より新しければ、いちばん新しい日の採決だけを、日付と件数を添えて指名の上に出す。会派の態度は入れない", () => {
    page(votes);
    expect(within(latest()!).getByRole("heading")).toHaveTextContent("本人の最新の採決2026.03.132件");
    expect(within(latest()!).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["反対予算可決（賛成 350・反対 109） ・ 会議録", "反対解任決議案可決（賛成 350・反対 109） ・ 会議録"]);
    expect(latest()!.compareDocumentPosition(screen.getByRole("region", { name: "内閣総理大臣の指名" }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
  it("首相指名のほうが新しいか同じ日なら出さない。指名の記録が無い議員には出す", () => {
    for (const date of ["2026-02-17", "2026-02-18"]) {
      const { unmount } = page([vote(date, "予算")]);
      expect(latest()).toBeNull();
      unmount();
    }
    page(votes, { nominations: [] });
    expect(latest()).not.toBeNull();
  });
  it("本人の採決が無い議員、参議院議員、採決のタブ、件名でさがしている間には出さない", async () => {
    const first = page([]);
    expect(latest()).toBeNull();
    first.unmount();
    const second = renderInRouter(<MemberPage detail={{ ...(sangiinMember as unknown as MemberDetail), timeline: votes }} meta={meta} nominations={nominationsOf([runoff], "m_1").map((n) => ({ ...n, date: "2026-01-01" }))} />);
    expect(latest()).toBeNull();
    second.unmount();
    page([...votes, ...Array.from({ length: 20 }, (_, i) => vote("2026-02-20", `件${i}`))]);
    expect(latest()).not.toBeNull();
    await userEvent.type(screen.getByRole("searchbox"), "予算");
    expect(latest()).toBeNull();
    await userEvent.clear(screen.getByRole("searchbox"));
    await userEvent.click(screen.getByRole("tab", { name: /^採決/ }));
    expect(latest()).toBeNull();
  });
});

describe("採決の一覧", () => {
  const list = (props: { session?: number; url?: string; nominations?: Nomination[] }) =>
    render(<MemoryRouter initialEntries={[props.url ?? "/"]}><RollCallsPage rollcalls={rollcallIndex as RollCallSummary[]} session={props.session} meta={meta} nominations={(props.nominations ?? all).map(nominationSummary)} onSessionChange={() => {}} /></MemoryRouter>);
  const links = () => within(screen.getByRole("region", { name: "内閣総理大臣の指名" })).getAllByRole("link").map((a) => a.getAttribute("href"));
  it("採決の件数に入れず、別の欄からリンクする。回次と院で絞る", () => {
    const { unmount } = list({});
    expect(links()).toEqual(all.map((n) => `/nominations/${n.id}`));
    expect(screen.getByText(`${rollcallIndex.length}件`)).toBeInTheDocument();
    unmount();
    const second = list({ session: 221 });
    expect(links()).toEqual(["/nominations/221-0218-v002", "/nominations/221-0218-n001"]);
    second.unmount();
    list({ url: "/?house=shugiin" });
    expect(links()).toEqual(["/nominations/221-0218-n001"]);
  });
  it("データがまだ無ければ、欄を出さない", () => {
    list({ nominations: [] });
    expect(screen.queryByRole("region", { name: "内閣総理大臣の指名" })).not.toBeInTheDocument();
  });
});

describe("組み立ての検査", () => {
  it("すべての投票のページを作り、サイトマップに載せ、在ることを確かめる", async () => {
    const paths = all.map((n) => `/nominations/${n.id}`);
    expect((await prerenderPaths(dir)).filter((p) => p.startsWith("/nominations"))).toEqual(paths);
    expect(expectedPages({ memberIds: null, rollCalls: null, nominationIds: all.map((n) => n.id) }).filter((p) => p.startsWith("nominations"))).toEqual(paths.map((p) => `${p.slice(1)}/index.html`));
  });
  it("組み立てたページの投票先・会派・選挙区を data/ と突き合わせる", async () => {
    const data = await load(runoff.id);
    const file = "nominations/221-0218-v002/index.html";
    const html = renderToStaticMarkup(<MemoryRouter><NominationPage {...data} meta={meta} /></MemoryRouter>);
    const votes = [["m_1", "候補甲", "甲会 ・ 東京"], ["", "候補甲", "甲会"], ["m_2", "無効", "乙会 ・ 比例"], ["m_3", "白票", "乙会"]].map(([memberId, label, district]) => ({ memberId, label: label!, district }));
    const check = (rowsInData: typeof votes) => checkPageFacts(new Map([[file, html]]), { members: [], rollCalls: new Map(), nominations: new Map([[file, rowsInData]]) });
    expect(check(votes)).toMatchObject({ checkedVotes: 4, failures: [] });
    for (const wrong of [{ label: "白票" }, { district: "甲会 ・ 大阪" }, { memberId: "m_9" }]) {
      expect(check([{ ...votes[0]!, ...wrong }, ...votes.slice(1)]).failures).toHaveLength(1);
    }
    expect(check(votes.slice(1)).failures).toHaveLength(1);
  });
  it("見出しに出る投票先の氏名を、見出しのフォントの字に数える", () => {
    const source = readHeadFontDataSource(dir);
    expect(new Set(source.ballots)).toEqual(new Set(["候補甲", "候補乙", "無効", "白票"]));
    expect(dataHeadChars({ ballots: ["無効"] })).toEqual(new Set("無効"));
  });
});

describe("参議院の決選投票の「無効」", () => {
  const two: Nomination = { ...runoff, tallies: [...runoff.tallies, { ballot: "候補乙", count: 0 }] };
  const note = "決選投票は、候補甲か候補乙の氏名を書く投票でした。無効の票は、どちらの得票にも入っていません。無効になった理由は、投票結果に書かれていません。";
  const mine = (id: string, n: Nomination = two) => nominationsOf([n], id)[0]!.invalidNote;
  it("だれの氏名を書く投票だったかと、理由の記録が無いことを、無効の人の行にだけ書く", () => {
    renderInRouter(<MemberPage detail={sangiinMember as unknown as MemberDetail} meta={meta} nominations={nominationsOf([two], "m_2")} />);
    expect(rows("内閣総理大臣の指名")[0]).toMatch(new RegExp(`${note}$`));
    expect([mine("m_1"), mine("m_3")]).toEqual([undefined, undefined]);
  });
  it("決選投票でない投票、衆議院、2 人が分からない投票には書かない", () => {
    expect([mine("m_2", { ...two, title: "内閣総理大臣の指名（１回目の投票）" }), mine("m_2", { ...two, house: "shugiin" }), mine("m_2", runoff)]).toEqual([undefined, undefined, undefined]);
  });
  it("指名のページでは、無効の一覧の見出しの下に書く", () => {
    show({ nomination: two, districts: [], sameDay: [], meta });
    expect(screen.getByRole("region", { name: "無効" })).toHaveTextContent(`1票 ・ ${note}`);
    for (const name of ["白票", "候補甲"]) expect(screen.getByRole("region", { name })).not.toHaveTextContent(note);
  });
});
