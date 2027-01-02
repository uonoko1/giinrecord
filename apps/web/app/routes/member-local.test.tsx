import { fireEvent, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Assembly } from "@seiji-kiroku/shared";
import type { LocalVoteEntry, MemberDetail } from "../lib/data-contract";
import assembliesFixture from "../test-fixtures/assemblies/index.json";
import localMember from "../test-fixtures/assemblies/member-local.json";
import meta from "../test-fixtures/meta";
import { ALL_FOLD, LOCAL_VOTE_FOLD, MemberPage, meta as routeMeta, pageTitle } from "./member";
import { renderInRouter as render } from "../test-tools/render-in-router";

const detail = localMember as MemberDetail;
const miyagi = (assembliesFixture as Assembly[])[2]!;
const EVALUATIVE_WORDS = ["おすすめ", "ランキング", "一致率", "造反", "裏切"];

function renderPage(assembly: Assembly | null = miyagi) {
  return render(<MemberPage detail={detail} meta={meta} assembly={assembly} />);
}

describe("地方議員の議員ページ（#158）: 表紙と注記", () => {
  it("氏名・ふりがな・所属（議会名 ・ 選挙区 ・ 会派）と表決の件数", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("宮城 太郎");
    expect(screen.getByText("みやぎ たろう")).toBeInTheDocument();
    expect(document.querySelector(".member-affil")).toHaveTextContent("宮城県議会 ・ 仙台市青葉区 ・ 自由民主党・県民会議");
    expect(screen.getByText("表決", { selector: "dt" }).nextElementSibling).toHaveTextContent("4");
  });

  it("公式へのリンクは、個人のページが名簿にあればそこへ、無ければ「議員一覧」と書いて一覧へ", () => {
    const profileUrl = "https://www.pref.miyagi.jp/site/kengikai/miyagi.html";
    const { rerender } = render(<MemberPage detail={{ ...detail, profileUrl }} meta={meta} assembly={miyagi} />);
    expect(screen.getByRole("link", { name: "議員プロフィール（公式）" })).toHaveAttribute("href", profileUrl);
    rerender(<MemberPage detail={{ ...detail, profileUrl: detail.sourceUrl }} meta={meta} assembly={miyagi} />);
    expect(screen.queryByRole("link", { name: "議員プロフィール（公式）" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "議員一覧（公式）" })).toHaveAttribute("href", detail.sourceUrl);
  });

  it("元職は、名簿に載っていた日と載っていなかった日を出し、理由は書かない。本人の載っていない一覧へは送らない", () => {
    const { rerender } = render(<MemberPage detail={{ ...detail, current: false, lastListedOn: "2026-12-28", unlistedOn: "2027-01-05" }} meta={meta} assembly={miyagi} />);
    expect(document.querySelector(".member-affil")).toHaveTextContent("自由民主党・県民会議 ・ 元職");
    const note = screen.getByTestId("member-former");
    expect(note).toHaveTextContent("いまの宮城県議会の議員名簿には載っていません。");
    expect(note).toHaveTextContent("2026.12.28 までは載っていて、2027.01.05 には載っていませんでした。");
    expect(note).toHaveTextContent("理由と日は確かめていないので、出していません。");
    expect(screen.queryByRole("link", { name: /議員(プロフィール|一覧)（公式）/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["すべて4件", "表決4件"]);
    rerender(<MemberPage detail={detail} meta={meta} assembly={miyagi} />);
    expect(screen.queryByTestId("member-former")).not.toBeInTheDocument();
  });

  it("冒頭に議会名と出典（議会の公式ページ・議会ページへのリンク）を1文で示し、評価語を含まない", () => {
    const { container } = renderPage();
    const notice = screen.getByText(/宮城県議会の記録です/);
    expect(notice).toHaveTextContent("凡例");
    // 「提出法案」の欄が無いだけだと、何も出していないと読まれる（2027-01 の初見テスト）
    expect(notice).toHaveTextContent("表決だけを、議会の原文と凡例（○＝賛成 など）のまま載せています。議案の提出や発言は載せていません。");
    expect(document.querySelector(".member-since")).not.toBeInTheDocument();
    expect(within(notice).getByRole("link", { name: /宮城県議会（公式）/ })).toHaveAttribute("href", miyagi.sourceUrl);
    expect(within(notice).getByRole("link", { name: /議会ページ/ })).toHaveAttribute("href", "/assemblies/pref-04");
    for (const word of EVALUATIVE_WORDS) expect(container.textContent).not.toContain(word);
  });

  it("assemblies/index.json に議会が無くても落ちず、assemblyId を議会名の代わりに出す", () => {
    renderPage(null);
    expect(screen.getByText(/pref-04 ・/)).toHaveTextContent("pref-04 ・ 仙台市青葉区");
  });

  it("タブは「すべて」と「表決」だけ（国会の採決・提出法案・質問主意書は出さない）", () => {
    renderPage();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["すべて4件", "表決4件"]);
  });
});

describe("地方議員の議員ページ: 表決の行は凡例付きの原文", () => {
  it("判の文字は原文（○×棄欠）、読み上げは「原文（凡例）」。凡例を必ず添える", () => {
    renderPage();
    expect(screen.getByLabelText("○（賛成）")).toHaveTextContent("○");
    expect(screen.getByLabelText("×（反対）")).toHaveTextContent("×");
    expect(screen.getByLabelText("棄（棄権）")).toHaveTextContent("棄");
    expect(screen.getByLabelText("欠（欠席）")).toHaveTextContent("欠");
    const row = screen.getByText(/手数料条例/).closest("li")!;
    expect(within(row).getByText(/凡例 棄＝棄権/)).toBeInTheDocument();
  });

  it("色は mapped がある値だけ（○→yes、×→no、欠→none）。mapped の無い 棄 は中立（raw）", () => {
    renderPage();
    expect(screen.getByLabelText("○（賛成）")).toHaveAttribute("data-tone", "yes");
    expect(screen.getByLabelText("×（反対）")).toHaveAttribute("data-tone", "no");
    expect(screen.getByLabelText("欠（欠席）")).toHaveAttribute("data-tone", "none");
    expect(screen.getByLabelText("棄（棄権）")).toHaveAttribute("data-tone", "raw");
  });

  it("会期・表決方法・議決結果の原文と、表決結果（公式）へのリンク（新規タブ・noopener）", () => {
    renderPage();
    const row = screen.getByText(/一般会計予算/).closest("li")!;
    expect(row).toHaveTextContent("第399回（令和8年2月定例会）");
    expect(row).toHaveTextContent("起立");
    expect(row).toHaveTextContent("可決");
    const a = within(row).getByRole("link", { name: /表決結果/ });
    expect(a).toHaveAttribute("href", "https://www.pref.miyagi.jp/documents/63622/syuusei_hyouketsu080318.pdf");
    expect(a).toHaveAttribute("target", "_blank");
    expect(a.getAttribute("rel")).toMatch(/noopener/);
  });

  it("案件名が、その議会の表決 1 件のページへのリンクになっている（「すべて」と「表決」の両方）", async () => {
    renderPage();
    const hrefs = () => within(screen.getByRole("tabpanel")).getAllByRole("link").map((a) => a.getAttribute("href")!).filter((h) => h.startsWith("/"));
    const expected = detail.timeline.map((e) => `/assemblies/pref-04/rollcalls/${(e as LocalVoteEntry).rollCallId}`);
    expect(expected).toHaveLength(4);
    expect(hrefs()).toEqual(expected);
    await userEvent.setup().click(screen.getByRole("tab", { name: /^表決/ }));
    expect(hrefs()).toEqual(expected);
  });

  it("「投票なし」に丸めた文言を出さない（欠席と棄権の区別を消さない）", () => {
    const { container } = renderPage();
    expect(container.textContent).not.toContain("投票なし");
    expect(container.textContent).not.toContain("理由は記録されない");
  });

  it("表決タブは表で、日付・案件・表決（原文＋凡例）・方法・結果・出典", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole("tab", { name: /^表決/ }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["日付", "案件", "表決", "方法", "結果", "出典"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    expect(rows[3]).toHaveTextContent("2025.12.16");
    expect(rows[3]).toHaveTextContent("欠");
    expect(rows[3]).toHaveTextContent("欠席");
    expect(rows[3]).toHaveTextContent("簡易");
  });
});

describe("地方議員の議員ページ: meta", () => {
  it("pageTitle は「{氏名}（{議会}・{選挙区}）の賛否（表決記録）」", () => {
    expect(pageTitle(detail, miyagi)).toBe("宮城 太郎（宮城県議会・仙台市青葉区）の賛否（表決記録）");
  });
  it("description に議会名を含み、評価語を含まない", () => {
    const tags = routeMeta({ data: { detail, meta, assembly: miyagi }, location: { pathname: "/members/p_04_000001" } } as unknown as Parameters<typeof routeMeta>[0]);
    expect(tags).toContainEqual({ title: "宮城 太郎（宮城県議会・仙台市青葉区）の賛否（表決記録） ・ 議員レコード" });
    const desc = (tags.find((t) => "name" in t && t.name === "description") as { content: string }).content;
    expect(desc).toContain("宮城県議会");
    expect(desc).toContain("凡例");
  });
});

/**
 * #346: 地方議員の出典は**その議会自身のもの**。国会の出典（data/meta.json）はこの議員のものではない。
 * #339 で国会議員の出典を絞ったとき、地方議員は house も一致する種別も無いので
 * **出典が空**になっていた（実データで285名）。ここはその続き。
 */
describe("地方議員の出典（#346）", () => {
  const localSources = [
    { name: "宮城県議会 議員名簿（会派別）", url: "https://www.pref.miyagi.jp/site/kengikai/18meibo-kaiha.html", fetchedAt: "2026-08-24T12:12:38.778Z" },
    { name: "宮城県議会 会議録", url: "https://www.pref.miyagi.jp/site/kengikai/kaigiroku.html", fetchedAt: "2026-08-24T12:12:38.778Z" },
  ];
  const footer = () => screen.getByText(/^出典/).closest("footer") as HTMLElement;

  it("その議会の出典だけを出す（集合の完全一致）", () => {
    render(<MemberPage detail={detail} meta={meta} assembly={miyagi} localSources={localSources} />);
    expect(within(footer()).getAllByRole("link").map((a) => a.textContent)).toEqual(
      ["宮城県議会 議員名簿（会派別）", "宮城県議会 会議録"],
    );
  });

  it("取得日時は、国会のものではなくその議会のものを日本時間で出す", () => {
    render(<MemberPage detail={detail} meta={meta} assembly={miyagi} localSources={localSources} />);
    expect(footer()).toHaveTextContent("取得 2026.08.24 21:12");
  });

  it("国会の出典は1件も出ない", () => {
    render(<MemberPage detail={detail} meta={meta} assembly={miyagi} localSources={localSources} />);
    const hrefs = within(footer()).getAllByRole("link").map((a) => a.getAttribute("href") ?? "");
    expect(hrefs.filter((h) => h.includes("sangiin.go.jp") || h.includes("shugiin.go.jp") || h.includes("ndl.go.jp"))).toEqual([]);
  });

  it("議会の出典が取れないときは出典を空にしない（国会の出典に落ちる）", () => {
    // 空にするのは「無関係な出典が並ぶ」より悪い（#339 の学び）
    render(<MemberPage detail={detail} meta={meta} assembly={miyagi} localSources={null} />);
    expect(within(footer()).getAllByRole("link").length).toBeGreaterThan(0);
  });
});

/**
 * #361: 地方議員の表決タブは折りたたまれていなかった。実データの最大は 365 件で、
 * 本番のスマホ幅で **40 画面**ぶんスクロールしていた（DOM 2,407）。
 * `speech` と同じ 200 件で折りたたむ（`localVote` は本人の表決＝事実なので、
 * 推定である `stance` の 20 件ではなく事実である `speech` に合わせる）。
 */
describe("地方議員の表決タブの折りたたみ（#361）", () => {
  const withVotes = (n: number): MemberDetail => ({
    ...detail,
    timeline: Array.from({ length: n }, (_, i) => ({
      ...(detail.timeline[0] as object),
      rollCallId: `pref-04-2026-${String(i).padStart(4, "0")}`,
      title: `議案 ${i}`,
    })),
  }) as MemberDetail;

  // 「すべて」タブは Timeline（リスト）、「表決」タブは LocalVoteTable（表）で描画される。
  // 数える対象が違うので分ける（listitem で数えると表決タブが常に 0 になり、検査にならない）
  const listRows = () => screen.getAllByRole("listitem").length;
  const tableRows = () => screen.getAllByRole("row").length - 1; // ヘッダ行を除く
  // Issue 400: 件数は **定数から導く**。以前は 365 を直に書いていて、
  // 数百行の描画が 5 秒のタイムアウト境界に乗り、不定期に落ちていた（実測 4.5〜8.0 秒）。
  // 「すべて」と「表決」で閾値が別なので、**両方を超える**件数にする
  const TOTAL = Math.max(ALL_FOLD, LOCAL_VOTE_FOLD) + 6;
  // 等価変異の記録: `LOCAL_VOTE_FOLD` を `ALL_FOLD` に差し替えても落ちない——**いまは両方 200** だから。
  // 片方を変えれば落ちるので、「2つが別の定数である」ことは守られている。

  it("既定の「すべて」タブでも FOLD 件で折りたたむ", () => {
    render(<MemberPage detail={withVotes(TOTAL)} meta={meta} assembly={miyagi} />);
    expect(listRows()).toBe(ALL_FOLD);
    expect(screen.getByRole("button", { name: `さらに表示（残り${TOTAL - ALL_FOLD}件）` })).toBeInTheDocument();
  });

  it("FOLD 件を超えたら折りたたみ、残り件数を出す", async () => {
    render(<MemberPage detail={withVotes(TOTAL)} meta={meta} assembly={miyagi} />);
    // 「すべて」タブのままだと ALL_FOLD（#361）が効くので、表決タブを開いて localVote 側を検査する
    fireEvent.click(screen.getByRole("tab", { name: /表決/ }));
    expect(tableRows()).toBe(LOCAL_VOTE_FOLD);
    expect(screen.getByRole("button", { name: `さらに表示（残り${TOTAL - LOCAL_VOTE_FOLD}件）` })).toBeInTheDocument();
  });

  it("「さらに表示」で全件出る", async () => {
    render(<MemberPage detail={withVotes(TOTAL)} meta={meta} assembly={miyagi} />);
    fireEvent.click(screen.getByRole("tab", { name: /表決/ }));
    fireEvent.click(screen.getByRole("button", { name: /さらに表示/ }));
    expect(tableRows()).toBe(TOTAL);
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });

  it("200 件以下なら折りたたまない（中央値 118 件の議員は従来どおり）", async () => {
    render(<MemberPage detail={withVotes(118)} meta={meta} assembly={miyagi} />);
    fireEvent.click(screen.getByRole("tab", { name: /表決/ }));
    expect(tableRows()).toBe(118);
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });

  it("ちょうど FOLD 件なら折りたたまない（境界）", async () => {
    render(<MemberPage detail={withVotes(LOCAL_VOTE_FOLD)} meta={meta} assembly={miyagi} />);
    fireEvent.click(screen.getByRole("tab", { name: /表決/ }));
    expect(tableRows()).toBe(LOCAL_VOTE_FOLD);
    expect(screen.queryByRole("button", { name: /さらに表示/ })).not.toBeInTheDocument();
  });
});
