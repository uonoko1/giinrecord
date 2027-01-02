import { cleanup, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { DIET_ASSEMBLIES, type MemberDetail, type MemberSpeeches, type MemberSummary, type SpeechEntry } from "../lib/data-contract";
import { membersScopeFromQuery } from "../lib/member-search";
import member from "../test-fixtures/member.json";
import memberSpeeches from "../test-fixtures/member-speeches.json";
import meta from "../test-fixtures/meta";
import { MemberPage, SPEECH_FOLD, meta as routeMeta, speechesDataUrl } from "./member";
import { renderInRouter as render } from "../test-tools/render-in-router";

const detail = member as MemberDetail;
/** 発言は #242 で `members/{id}/speeches.json` に分かれ、発言タブを開いたときに実行時 fetch される */
const speeches = (memberSpeeches as MemberSpeeches).speeches as SpeechEntry[];
const loadSpeeches = async (): Promise<SpeechEntry[]> => speeches;

function renderPage() {
  return render(<MemberPage detail={detail} meta={meta} speechCount={speeches.length} loadSpeeches={loadSpeeches} />);
}

/** 発言タブを開いて実行時 fetch の完了を待つ（#242） */
async function openSpeechTab() {
  await userEvent.click(screen.getByRole("tab", { name: /発言/ }));
  await screen.findAllByRole("link", { name: "会議録" });
}

describe("MemberPage 表紙", () => {
  it("氏名・ふりがな・所属を出す", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("藤川 政人");
    expect(screen.getByText("ふじかわ まさひと")).toBeInTheDocument();
    expect(document.querySelector(".member-affil")).toHaveTextContent("参議院 ・ 愛知 ・ 自由民主党・無所属の会");
  });

  it("改選や会派の異動があった議員は、いまの選挙区・会派・任期満了を、画面・題名・説明に出す", () => {
    const latest = { ...detail.terms[0]!, district: "比例", group: "無所属", to: "2031-07-28", sessionFrom: 218, sessionTo: 222 };
    const moved: MemberDetail = { ...detail, terms: [latest, { ...detail.terms[0]!, sessionTo: 217 }] };
    render(<MemberPage detail={moved} meta={meta} />);
    expect(document.querySelector(".member-affil")).toHaveTextContent("参議院 ・ 比例 ・ 無所属");
    expect(screen.getByText("任期満了 2031.07")).toBeInTheDocument();
    const args = { data: { detail: moved, meta: null }, location: { pathname: "/members/m_1" } } as unknown as Parameters<typeof routeMeta>[0];
    const tags = JSON.stringify(routeMeta(args));
    expect(tags).toContain("（参議院・比例）");
    expect(tags).toContain("参議院 ・ 比例 ・ 無所属");
    expect(tags).not.toContain("愛知");
  });
});

describe("MemberPage 表紙の公式へのリンク", () => {
  const profileUrl = "https://www.sangiin.go.jp/japanese/joho1/kousei/giin/profile/7010001.htm";
  const show = (current: boolean) =>
    render(<MemberPage detail={{ ...detail, profileUrl, current }} meta={meta} />);
  it("参院の現職は本人のプロフィールへ", () => {
    show(true);
    expect(screen.getByRole("link", { name: "議員プロフィール（公式）" })).toHaveAttribute("href", profileUrl);
  });
  it("参院の元職は、プロフィールが公式サイトから消えているので一覧へ", () => {
    show(false);
    expect(screen.getByRole("link", { name: "議員一覧（公式）" })).toHaveAttribute("href", detail.sourceUrl);
  });
});

describe("MemberPage 表紙の会派・選挙区の欄のリンク", () => {
  const scopeOf = (over: Partial<MemberDetail>, roster: MemberSummary[], name = "自由民主党・無所属の会") => {
    render(<MemberPage detail={{ ...detail, ...over }} meta={meta} />);
    const href = screen.getByRole("link", { name }).getAttribute("href")!;
    return membersScopeFromQuery(new URL(href, "https://example.test").searchParams, DIET_ASSEMBLIES, roster);
  };
  const summary = { house: "sangiin", assemblyId: "diet-sangiin", group: "自由民主党・無所属の会" } as MemberSummary;

  it("会派の欄は、その院でその欄が同じ議員に絞った一覧へのリンク", () => {
    expect(scopeOf({}, [summary])).toMatchObject({ assemblyId: "diet-sangiin", group: "自由民主党・無所属の会", includeFormer: false });
  });
  it("元職は、同じ欄の現職がいなくても本人が一覧に出るよう、元職も含めて絞る", () => {
    expect(scopeOf({ current: false }, [{ ...summary, current: false }])).toMatchObject({ group: "自由民主党・無所属の会", includeFormer: true });
  });
  it("選挙区の欄は、その院の同じ選挙区の議員に絞った一覧へのリンク。元職なら元職も含める", () => {
    const { district } = detail.terms[0]!;
    expect(scopeOf({}, [{ ...summary, district }], district)).toMatchObject({ assemblyId: "diet-sangiin", district, group: "", includeFormer: false });
    cleanup();
    expect(scopeOf({ current: false }, [{ ...summary, district, current: false }], district)).toMatchObject({ district, includeFormer: true });
  });
});

describe("MemberPage 時系列", () => {
  it("kind ごとに判（Stamp）が出る", () => {
    renderPage();
    expect(screen.getByLabelText("反対")).toBeInTheDocument();
    expect(screen.getByLabelText("投票なし")).toBeInTheDocument();
    expect(screen.getByLabelText("提出")).toBeInTheDocument();
    // 発言は「すべて」には出ない（#242: 実行時 fetch なので、開いていない間は 1 バイトも取らない）
    expect(screen.queryAllByLabelText("発言")).toHaveLength(0);
  });
  it("会派と本人が異なる行は「会派は{値}」と明記する", () => {
    renderPage();
    const row = screen.getByText("所得税法等の一部を改正する法律案").closest("li")!;
    expect(within(row).getByText(/会派は賛成/)).toBeInTheDocument();
  });
  it("「投票なし」の行に「理由は記録されない」を出す", () => {
    renderPage();
    const row = screen.getByText("関税定率法等の一部を改正する法律案").closest("li")!;
    expect(within(row).getByText(/理由は記録されない/)).toBeInTheDocument();
  });
  it("同じ日付の行は1つの日付見出しにまとまる", () => {
    renderPage();
    expect(screen.getAllByText("2025.03.14")).toHaveLength(1);
  });
  it("全行に sourceUrl へのリンク（新規タブ・noopener）がある", () => {
    renderPage();
    const links = within(screen.getByRole("tabpanel")).getAllByRole("link", { name: /参院投票結果|議案情報|会議録/ });
    expect(links).toHaveLength(4);
    for (const a of links) {
      expect(a).toHaveAttribute("target", "_blank");
      expect(a.getAttribute("rel")).toMatch(/noopener/);
      expect(a.getAttribute("href")).toMatch(/^https:\/\/(www\.sangiin\.go\.jp|www\.shugiin\.go\.jp|kokkai\.ndl\.go\.jp)\//);
    }
  });
});

describe("MemberPage 採決から、その採決の全議員の票へ", () => {
  const paths = { "関税定率法等の一部を改正する法律案": "/rollcalls/217/217-0328-v001", "所得税法等の一部を改正する法律案": "/rollcalls/217/217-0314-v002" };
  const expectLinks = () => {
    for (const [name, href] of Object.entries(paths)) {
      expect(within(screen.getByRole("tabpanel")).getByRole("link", { name })).toHaveAttribute("href", href);
    }
  };
  it("「すべて」の採決行の案件名が、採決のページへのリンクになっている", () => {
    renderPage();
    expectLinks();
  });
  it("採決タブの表の案件名も同じ", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^採決/ }));
    expectLinks();
  });
});

describe("MemberPage 発言行の役職", () => {
  it("役職付きの発言は役職を原文のまま表示する", async () => {
    renderPage();
    await openSpeechTab();
    const row = screen.getByText(/道路法等の一部を改正する法律案/).closest("li")!;
    expect(within(row).getByText("国土交通大臣")).toBeInTheDocument();
    expect(row).toHaveAttribute("data-position", "国土交通大臣");
  });
  it("議長の議事進行発言は「議長」と明記して区別する", async () => {
    renderPage();
    await openSpeechTab();
    const row = screen.getByText(/ただいまから会議を開きます/).closest("li")!;
    expect(within(row).getByText("議長")).toBeInTheDocument();
    expect(row).toHaveAttribute("data-position", "議長");
  });
  it("役職の無い発言には役職ラベルを出さない", async () => {
    renderPage();
    await openSpeechTab();
    const row = screen.getByText(/予算委員会における審査の経過と結果/).closest("li")!;
    expect(row).not.toHaveAttribute("data-position");
    expect(within(row).queryByText(/議長|大臣/)).not.toBeInTheDocument();
  });
  it("表紙の発言の数は役職付きも含める（ビルド時に数えた speeches.json の行数。#242）", () => {
    renderPage();
    const dt = within(screen.getByRole("banner")).getByText("発言");
    expect(dt.nextElementSibling).toHaveTextContent(String(speeches.length));
  });
});

/*
 * Issue #242: 委員会の発言を収録する＋データサイズ対策。
 *
 * 発言を timeline に置いたままだと、`ssr: false` のプリレンダーが**折りたたんだ回次も含め HTML に全件焼き込む**
 * （#263 の実測: HTML は元 JSON の 2.15 倍）ので、`members/{id}/speeches.json` に分けるだけでは
 * モバイルの転送量は 1 バイトも減らない。ここで固定するのは「開くまで取りに行かない」ことと、
 * 「本会議と委員会が会議名の原文で区別できる」ことの 2 点。
 */
describe("MemberPage 発言タブ（#242: 実行時 fetch）", () => {
  it("発言タブを開くまで取りに行かない（開いて初めて 1 回だけ呼ぶ）", async () => {
    let calls = 0;
    render(<MemberPage detail={detail} meta={meta} speechCount={speeches.length} loadSpeeches={async () => { calls++; return speeches; }} />);
    expect(calls).toBe(0);
    await userEvent.click(screen.getByRole("tab", { name: /発言/ }));
    await screen.findAllByRole("link", { name: "会議録" });
    expect(calls).toBe(1);
    // 他のタブへ移って戻っても取り直さない
    await userEvent.click(screen.getByRole("tab", { name: /すべて/ }));
    await userEvent.click(screen.getByRole("tab", { name: /発言/ }));
    expect(calls).toBe(1);
  });

  it("本会議と委員会の両方を出し、会議名は会議録の原文（どこで発言したかが分かる）", async () => {
    renderPage();
    await openSpeechTab();
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getAllByText(/参議院本会議/).length).toBeGreaterThan(0);
    expect(within(panel).getByText(/国土交通委員会 第5号/)).toBeInTheDocument();
    expect(within(panel).getByText(/本会議と委員会の発言です/)).toBeInTheDocument();
  });

  it("委員会の発言も一次資料（会議録）へのリンクを持つ", async () => {
    renderPage();
    await openSpeechTab();
    const row = screen.getByText(/参考人の皆様に御質問申し上げます/).closest("li")!;
    const link = within(row).getByRole("link", { name: "会議録" });
    expect(link).toHaveAttribute("href", "https://kokkai.ndl.go.jp/txt/121714311X00520250325/12");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("読み込み中と失敗はそれぞれ別の文を出す（黙って 0 件にしない）", async () => {
    const { unmount } = render(<MemberPage detail={detail} meta={meta} speechCount={speeches.length} loadSpeeches={() => new Promise(() => {})} />);
    await userEvent.click(screen.getByRole("tab", { name: /発言/ }));
    expect(await screen.findByText(/発言を読み込んでいます/)).toBeInTheDocument();
    unmount();

    render(<MemberPage detail={detail} meta={meta} speechCount={speeches.length} loadSpeeches={async () => { throw new Error("HTTP 500"); }} />);
    await userEvent.click(screen.getByRole("tab", { name: /発言/ }));
    expect(await screen.findByText(/発言を読み込めませんでした/)).toBeInTheDocument();
  });

  it("発言 0 件の議員は取りに行かず「記録はありません。」を出す", async () => {
    let calls = 0;
    render(<MemberPage detail={detail} meta={meta} speechCount={0} loadSpeeches={async () => { calls++; return []; }} />);
    await userEvent.click(screen.getByRole("tab", { name: /発言/ }));
    expect(await screen.findByText("記録はありません。")).toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it("fetch 先は /data/members/{id}/speeches.json（nginx が gzip を掛ける application/json）", () => {
    expect(speechesDataUrl("m_014002")).toBe("/data/members/m_014002/speeches.json");
  });

  /*
   * #326: 発言は最多 1,454 件（m_003005。data/members 配下の speeches.json を走査、2026-08-30）で、
   * 折りたたみが効いていないと全件を一度に描画する。origin/main と本ブランチを同じ機械で
   * 交互に 5 回ずつ測ると（幅 390px・4x CPU throttle、`vite preview`）、一覧が出るまでの中央値は
   * 429ms → 174ms、最長 long task は 562ms → 246ms、DOM ノードは 10,664 → 1,619 になった。
   * stance（#88）と同じ流儀で先頭 SPEECH_FOLD 件だけ出し、「さらに表示」で残りを出す。
   */
  /*
   * 折りたたみのテストは百件単位の行を実際に描くので、既定の 5s では
   * フルスイート（ワーカー並列）で足りずタイムアウトする。行数を減らすと
   * 「何件で頭打ちになるか」を見られなくなるので、行数ではなく待ち時間を延ばす。
   */
  const HEAVY_TIMEOUT = 30_000;

  const speechAt = (i: number, session: number): SpeechEntry => ({
    ...speeches[0],
    session,
    speechId: `sp_${i}`,
    sourceUrl: `https://kokkai.ndl.go.jp/txt/sp/${i}`,
    excerpt: `発言 ${i} の冒頭`,
  });
  /** 回次ごとの details（#103）に散らないよう 1 回次にまとめた n 件 */
  const manySpeeches = (n: number, session = 217): SpeechEntry[] => Array.from({ length: n }, (_, i) => speechAt(i, session));

  const renderWithSpeeches = (list: SpeechEntry[]) =>
    render(<MemberPage detail={detail} meta={meta} speechCount={list.length} loadSpeeches={async () => list} />);

  it(`発言タブは ${SPEECH_FOLD} 件で折りたたみ、「さらに表示」で残りを出す（#326）`, async () => {
    const list = manySpeeches(SPEECH_FOLD + 5);
    renderWithSpeeches(list);
    await openSpeechTab();
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(SPEECH_FOLD);
    const more = within(panel).getByRole("button", { name: "さらに表示（残り5件）" });
    await userEvent.click(more);
    expect(within(panel).getAllByRole("listitem")).toHaveLength(SPEECH_FOLD + 5);
    expect(within(panel).queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  }, HEAVY_TIMEOUT);

  it(`発言が ${SPEECH_FOLD} 件以下なら「さらに表示」は出ない（#326）`, async () => {
    renderWithSpeeches(manySpeeches(SPEECH_FOLD));
    await openSpeechTab();
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  }, HEAVY_TIMEOUT);

  /*
   * 折りたたみの目的は「一度に作る DOM を減らす」ことなので、
   * 最多件数（1,454）でも初回に出る行が SPEECH_FOLD 件で頭打ちになることを、実測の最大値で確かめる。
   * 件数だけを見るテストだと slice を外しても「さらに表示」の有無で気づけないため、行数そのものを見る。
   */
  it("最多件数（1,454 件）でも初回に描画する行は SPEECH_FOLD 件で頭打ちになる（#326）", async () => {
    renderWithSpeeches(manySpeeches(1454));
    await openSpeechTab();
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getAllByRole("listitem")).toHaveLength(SPEECH_FOLD);
    expect(within(panel).getByRole("button", { name: `さらに表示（残り${(1454 - SPEECH_FOLD).toLocaleString("ja-JP")}件）` })).toBeInTheDocument();
  }, HEAVY_TIMEOUT);

  /* 折りたたみは新しい順の先頭から。#242 の excerpt（原文冒頭）を捨てないことも併せて見る */
  it("折りたたんで出すのは先頭の SPEECH_FOLD 件で、excerpt を出す（#326 / #242）", async () => {
    renderWithSpeeches(manySpeeches(SPEECH_FOLD + 3));
    await openSpeechTab();
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByText(/発言 0 の冒頭/)).toBeInTheDocument();
    expect(within(panel).getByText(new RegExp(`発言 ${SPEECH_FOLD - 1} の冒頭`))).toBeInTheDocument();
    expect(within(panel).queryByText(new RegExp(`発言 ${SPEECH_FOLD} の冒頭`))).not.toBeInTheDocument();
  }, HEAVY_TIMEOUT);

  /* タブを移ると畳み直す（stance と同じ。setTab が展開状態を戻す） */
  it("発言タブを開き直すと畳み直す（#326）", async () => {
    renderWithSpeeches(manySpeeches(SPEECH_FOLD + 5));
    await openSpeechTab();
    const panel = screen.getByRole("tabpanel");
    await userEvent.click(within(panel).getByRole("button", { name: /さらに表示/ }));
    expect(within(panel).getAllByRole("listitem")).toHaveLength(SPEECH_FOLD + 5);
    await userEvent.click(screen.getByRole("tab", { name: /すべて/ }));
    await userEvent.click(screen.getByRole("tab", { name: /発言/ }));
    expect(within(screen.getByRole("tabpanel")).getAllByRole("listitem")).toHaveLength(SPEECH_FOLD);
  }, HEAVY_TIMEOUT);

  /*
   * 実行時 fetch にしたことで、既定の「すべて」タブに発言が出なくなる（timeline から発言が離れたため）。
   * 利用者から見える挙動の変更なので、画面に 1 文だけ事実を書く。評価語は入れない
   * （「少ない」「不十分」等は EVALUATIVE_WORDS ガードが member-tabs.test.tsx にある）。
   */
  it("「すべて」タブに、発言は発言タブにある旨を出す（既定の表示から発言が外れたことを黙って変えない）", () => {
    renderPage();
    const panel = screen.getByRole("tabpanel");
    const note = within(panel).getByText(/発言は「発言」タブにあります/).closest("p")!;
    // 件数も添える（何件あるのに出ていないのかが分かる）
    expect(note).toHaveTextContent(`発言は「発言」タブにあります（${speeches.length} 件）。`);
  });

  it("発言 0 件の議員の「すべて」タブにはその案内を出さない（無い記録の案内をしない）", () => {
    render(<MemberPage detail={detail} meta={meta} speechCount={0} loadSpeeches={loadSpeeches} />);
    expect(screen.queryByText(/発言は「発言」タブにあります/)).not.toBeInTheDocument();
  });

  it("発言タブを開いている間はその案内を出さない（そこに出ているので）", async () => {
    renderPage();
    await openSpeechTab();
    expect(screen.queryByText(/発言は「発言」タブにあります/)).not.toBeInTheDocument();
  });
});

describe("MemberPage 提出法案の行", () => {
  it("提出者の行は「提出」の判、発議者欄の原文（外N名）と審議状況を出す", () => {
    renderPage();
    const row = screen.getByText(/国会議員の歳費、旅費及び手当等/).closest("li")!;
    expect(within(row).getByLabelText("提出")).toBeInTheDocument();
    expect(within(row).getByText(/提出者/)).toBeInTheDocument();
    expect(within(row).getByText(/藤川政人君 外3名/)).toBeInTheDocument();
    expect(within(row).getByText(/審査未了/)).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "議案情報" })).toHaveAttribute("href", expect.stringMatching(/kousei\/gian\/217\/meisai\//));
  });
  it("賛成者の行は「賛同」の判（提出とは別の文言、同じ act 色）", () => {
    renderPage();
    const row = screen.getByText(/国民の祝日に関する法律/).closest("li")!;
    const stamp = within(row).getByLabelText("賛同");
    expect(stamp).toHaveAttribute("data-tone", "act");
    expect(within(row).getByText(/賛成者/)).toBeInTheDocument();
  });
  it("表紙の提出法案の数は提出者・賛成者の両方を含む", () => {
    renderPage();
    const dt = within(screen.getByRole("banner")).getByText("提出法案");
    expect(dt.nextElementSibling).toHaveTextContent("2");
  });
});

describe("MemberPage 提出法案タブ", () => {
  it("日付／件名／付託委員会／立場／審議状況／出典の表になる", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^提出法案/ }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["日付", "件名", "付託委員会", "立場", "審議状況", "出典"]);
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByLabelText("提出")).toBeInTheDocument();
    // 件名セルには畳んだ 1 行（下の it）にも同じ原文が入るので、立場の列（4 列目）で見る
    expect(within(within(rows[1]).getAllByRole("cell")[3]).getByText(/藤川政人君 外3名/)).toBeInTheDocument();
    expect(within(rows[1]).getByText("審査未了")).toBeInTheDocument();
    expect(within(rows[2]).getByLabelText("賛同")).toBeInTheDocument();
    expect(within(rows[2]).getByText("—")).toBeInTheDocument();
    expect(screen.queryByLabelText("発言")).not.toBeInTheDocument();
  });
  it("件名セルに、スマホ幅で隠す列（日付・立場・審議状況・出典）を 1 行に畳んだものがある（#1381。見せ分けは CSS）", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^提出法案/ }));
    const [, first, second] = within(screen.getByRole("table")).getAllByRole("row");
    const fold = (row: HTMLElement) => within(row).getAllByRole("cell")[1]!.querySelector(".member-fold")!;
    expect(fold(first!)).toHaveTextContent("2025.03.14 ・ 提出者 ・ 藤川政人君 外3名 ・ 審査未了 ・ 議案情報");
    expect(within(fold(first!) as HTMLElement).getByRole("link", { name: "議案情報" })).toHaveAttribute("href", expect.stringMatching(/kousei\/gian\/217\/meisai\//));
    // 審議状況の無い行は「—」を畳まない（「すべて」タブの行と同じく、無い事実は並べない）
    expect(fold(second!)).toHaveTextContent("2025.02.20 ・ 賛成者 ・ 議案情報");
  });
});

describe("MemberPage 質問主意書（#106）", () => {
  it("question 行は「質問」の判（act 色）、提出者の原文・答弁書受領日を出し、出典（詳細ページ）と答弁本文へのリンクがある", () => {
    renderPage();
    const row = screen.getByText(/高額療養費制度の見直しに関する質問主意書/).closest("li")!;
    const stamp = within(row).getByLabelText("質問");
    expect(stamp).toHaveAttribute("data-tone", "act");
    expect(within(row).getByText(/藤川 政人君/)).toBeInTheDocument();
    expect(within(row).getByText(/答弁書受領 2025\.04\.08/)).toBeInTheDocument();
    expect(within(row).getByRole("link", { name: "質問主意書" })).toHaveAttribute("href", expect.stringMatching(/kousei\/syuisyo\/217\/meisai\//));
    expect(within(row).getByRole("link", { name: "答弁本文" })).toHaveAttribute("href", expect.stringMatching(/syuisyo\/217\/touh\//));
  });
  it("表紙の件数帯に「質問主意書」の数を出す", () => {
    renderPage();
    const dt = within(screen.getByRole("banner")).getByText("質問主意書");
    expect(dt.nextElementSibling).toHaveTextContent("1");
  });
  it("「質問主意書」タブは 日付／件名／答弁書／出典 の表になる", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^質問主意書/ }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual(["日付", "件名", "答弁書", "出典"]);
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(2);
    expect(within(rows[1]).getByText(/高額療養費制度/)).toBeInTheDocument();
    // 件名セルの畳んだ 1 行（スマホ幅用）にも同じリンクが入るので、答弁書と出典の列で見る
    const cells = within(rows[1]).getAllByRole("cell");
    expect(within(cells[2]).getByRole("link", { name: "答弁本文" })).toHaveAttribute("href", expect.stringMatching(/touh/));
    expect(within(cells[3]).getByRole("link", { name: "質問主意書" })).toHaveAttribute("href", expect.stringMatching(/meisai/));
    expect(screen.queryByLabelText("発言")).not.toBeInTheDocument();
  });
});

describe("MemberPage 採決タブ", () => {
  it("本人／会派／結果の表になる", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^採決/ }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "日付",
      "案件",
      "本人",
      "会派",
      "結果",
      "出典",
    ]);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(screen.queryByLabelText("発言")).not.toBeInTheDocument();
  });
  it("案件セルに、スマホ幅で隠す列（日付・会派・結果・出典）を 1 行に畳んだものがある（#1381。見せ分けは CSS）", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("tab", { name: /^採決/ }));
    const [, first] = within(screen.getByRole("table")).getAllByRole("row");
    const fold = within(first!).getAllByRole("cell")[1]!.querySelector(".member-fold")!;
    expect(fold).toHaveTextContent("2025.03.28 ・ 会派は賛成 ・ 可決 ・ 参院投票結果");
    expect(within(fold as HTMLElement).getByRole("link", { name: "参院投票結果" })).toHaveAttribute("href", "https://www.sangiin.go.jp/japanese/joho1/kousei/vote/217/217-0328-v001.htm");
  });
});

describe("MemberPage フッター", () => {
  // #339: 出典は「そのページが実際に使ったもの」だけ。この fixture は参院議員で
  // vote / question / bill と発言を持つので、出るべき集合は一意に決まる。
  // 集合そのものを完全一致で見る（denylist では絞り込みの劣化を素通しするため。#333 の学び）
  it("出典はこの議員が実際に使ったものだけを、取得日時とともに出す", () => {
    renderPage();
    const footer = screen.getByText(/^出典/).closest("footer") as HTMLElement;
    const names = within(footer).getAllByRole("link").map((a) => a.textContent);
    expect([...names].sort()).toEqual(
      [
        "参議院 本会議投票結果",
        "参議院 議員一覧",
        "参議院 議案情報",
        "参議院 質問主意書",
        "国会会議録検索システム（参議院 本会議・委員会）",
      ].sort(),
    );
    expect(within(footer).getByRole("link", { name: "参議院 議員一覧" })).toHaveAttribute("href", "https://www.sangiin.go.jp/");
    expect(within(footer).getByText(/2025\.04\.01/)).toBeInTheDocument();
  });

  it("衆院の出典は1件も出ない（参院議員のページなので、引いていない資料）", () => {
    renderPage();
    const footer = screen.getByText(/^出典/).closest("footer") as HTMLElement;
    const hrefs = within(footer).getAllByRole("link").map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.filter((h) => h.includes("shugiin.go.jp"))).toEqual([]);
  });
});

describe("meta()", () => {
  const args = { data: { detail, meta }, location: { pathname: "/members/m_1" } } as unknown as Parameters<typeof routeMeta>[0];
  it("title は「{氏名}（{院}・{選挙区}）の賛否（投票記録） ・ 議員レコード」（検索語を含み、評価語なし）", () => {
    const tags = routeMeta(args);
    expect(tags).toContainEqual({ title: "藤川 政人（参議院・愛知）の賛否（投票記録） ・ 議員レコード" });
    expect(tags).toContainEqual({
      name: "description",
      content: expect.stringMatching(/^藤川 政人（参議院 ・ 愛知 ・ 自由民主党・無所属の会.*採決ごとの賛否/),
    });
  });
  it("canonical と OGP（article）を持つ", () => {
    const tags = routeMeta(args);
    expect(tags).toContainEqual({ tagName: "link", rel: "canonical", href: "/members/m_1" });
    expect(tags).toContainEqual({ property: "og:type", content: "article" });
    expect(tags).toContainEqual({ property: "og:url", content: "/members/m_1" });
  });
  it("data が無ければサイト名だけ", () => {
    expect(routeMeta({ data: undefined, location: { pathname: "/members/x" } } as unknown as Parameters<typeof routeMeta>[0])).toEqual([
      { title: "議員レコード" },
    ]);
  });
});

describe("MemberPage 比較に追加（#104）", () => {
  it("表紙に「比較に追加」ボタンがある", () => {
    renderPage();
    expect(screen.getByRole("button", { name: "比較に追加" })).toBeInTheDocument();
  });
});
