import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import type { Assembly, LocalAssemblyMeta, LocalRollCall } from "../lib/data-contract";
import mapped from "../test-fixtures/assemblies/data/assemblies/pref-31/rollcalls/2026-06/pref-31-2026-06-20260629-知事提案-第10号.json";
import unmapped from "../test-fixtures/assemblies/data/assemblies/pref-31/rollcalls/2026-06/pref-31-2026-06-20260629-陳情-8年-11.json";
import resultPresentFixture from "../test-fixtures/assemblies/data/assemblies/pref-25/rollcalls/2025-04-rinji/pref-25-2025-04-rinji-20250425-議第97号を承認すべきものとする総務・企画・公室常任委員長報告.json";
import resultAbsentFixture from "../test-fixtures/assemblies/data/assemblies/pref-25/rollcalls/2025-04-rinji/pref-25-2025-04-rinji-20250425-議長辞職の件.json";
import { LocalRollCallPage, meta as routeMeta } from "./local-rollcall";

const assembly: Assembly = { id: "pref-31", kind: "prefectural", name: "鳥取県議会", prefCode: "31", sourceUrl: "https://www.pref.tottori.lg.jp/gikai/" };
const assemblyMeta: LocalAssemblyMeta = {
  assemblyId: "pref-31",
  fetchedAt: "2026-09-01T00:00:00Z",
  sources: [{ name: "鳥取県議会", url: "https://www.pref.tottori.lg.jp/gikai/", fetchedAt: "2026-09-01T00:00:00Z" }],
  rosterAsOf: "2026-08-01",
  sessions: [{ sessionId: "2026-06", sessionLabel: "令和8年6月定例会", sourceUrl: "https://www.pref.tottori.lg.jp/gikai/", pdfUrl: "https://www.pref.tottori.lg.jp/secure/1422217/R8.6giketsukekka0629.pdf", rollcalls: 3, unknownCells: 0 }],
  counts: { members: 34, rollcalls: 3, cells: 102, unknownCells: 0, unmatchedNames: 0 },
  countChecked: { rows: 10, checked: 10, noCounts: 0, unreadableCells: 0 },
  // #951: `sessionRosterCoverage` は必須（会期が 1 つでも、入れ替わりが 0 でも必ず出る欄）
  sessionRosterCoverage: [],
};
const withCounts = mapped as unknown as LocalRollCall;
const withoutCounts = unmapped as unknown as LocalRollCall;

function renderPage(rollCall: LocalRollCall = withCounts) {
  return render(
    <MemoryRouter>
      <LocalRollCallPage rollCall={rollCall} assembly={assembly} meta={assemblyMeta} />
    </MemoryRouter>,
  );
}

describe("LocalRollCallPage 見出し（事実だけ）", () => {
  it("議案名・議決日・会期・議案番号・議決結果を原文のまま出す", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("損害賠償に係る和解及び損害賠償の額の決定について");
    expect(screen.getByText("2026.06.29")).toBeInTheDocument();
    expect(screen.getByText(/令和8年6月定例会/)).toBeInTheDocument();
    expect(screen.getByText(/第10号/)).toBeInTheDocument();
    expect(screen.getByText(/可決/)).toBeInTheDocument();
  });

  it("票に選挙区は付けず（名簿は今のものしか無い）、選挙区の載っている議会のページへの道を出す", () => {
    renderPage();
    expect(screen.getByRole("link", { name: "鳥取県議会のページ" })).toHaveAttribute("href", "/assemblies/pref-31#assembly-members-heading");
    expect(document.querySelector(".rollcall-vote-note")).toBeNull();
  });

  /** #791 の絶対原則。一次資料へのリンクが無い行は出せない。 */
  it("一次資料（表決結果 PDF）への外部リンクを出す", () => {
    renderPage();
    const link = screen.getByRole("link", { name: /出典：鳥取県議会 表決結果/ });
    expect(link).toHaveAttribute("href", "https://www.pref.tottori.lg.jp/secure/1422217/R8.6giketsukekka0629.pdf");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toMatch(/noopener/);
  });

  /** #757: 「公表値が 0 件」と「公表値が無い」を同じ出力にしない。 */
  it("公表された人数（counts）があるときは公表値をそのまま出す（votes から数え直さない）", () => {
    renderPage();
    const tally = screen.getByTestId("local-rollcall-counts");
    expect(tally).toHaveTextContent("賛成 34");
    expect(tally).toHaveTextContent("反対 0");
    expect(tally).toHaveTextContent("表決者数 34");
  });
  it("counts が無い議会では「公表されていません」と書き、自分で数えた値を出さない", () => {
    renderPage(withoutCounts);
    expect(screen.getByTestId("local-rollcall-counts")).toHaveTextContent("人数は公表記録にありません");
    expect(screen.queryByText(/賛成 1/)).not.toBeInTheDocument();
    expect(screen.queryByText(/賛成 2/)).not.toBeInTheDocument();
  });
  /** 熊本（#781）。継続の人数を出さないと「賛成 0 ・ 反対 0」だけが並び、誰も賛否を示さなかったように読める。 */
  it("継続審査の人数が公表されていれば、賛成・反対と並べて出す", () => {
    renderPage({ ...withoutCounts, counts: { present: 47, voting: 46, yes: 0, no: 0, continued: 46 } });
    expect(screen.getByTestId("local-rollcall-counts")).toHaveTextContent("出席者数 47 ・ 表決者数 46 ・ 賛成 0 ・ 反対 0 ・ 継続審査 46");
  });
  /** 鳥取 令和5年6月の請願 05-19（#1273）。人数は公表されているので「公表記録にありません」は嘘になる。 */
  it("人数の欄が数字だけでない採決は、賛成・反対に読み替えず原文を出す", () => {
    const countsRaw = "賛成者数「不採択24」、反対者数「採択・趣旨採択9」、表決者数「33」";
    renderPage({ ...withoutCounts, countsRaw });
    expect(screen.getByTestId("local-rollcall-counts").textContent).toBe(countsRaw);
  });

  /** 検索から直接着く人には、判の「議」「棄」の意味が分からない。 */
  it("判に出る記号の意味を、その議会の凡例の原文で、同じ記号は 1 度だけ出す", () => {
    const [yes, ...rest] = withCounts.votes;
    renderPage({ ...withCounts, votes: [yes!, yes!, ...rest] });
    const legend = [...screen.getByTestId("local-rollcall-legend").children].map((e) => e.textContent);
    expect(legend).toEqual(["凡例", "○＝賛成", "×＝反対", "議＝議長", "棄＝棄権"]);
  });
  it("個人別の表決が無ければ、凡例も出さない", () => {
    renderPage({ ...withCounts, votes: [] });
    expect(screen.queryByTestId("local-rollcall-legend")).not.toBeInTheDocument();
  });

  const petition = (over: Partial<LocalRollCall>): LocalRollCall => ({ ...withCounts, kind: "請願", result: "不採択", voteSubject: undefined, committeeReport: undefined, ...over });
  const REPORT = "「不採択」とする委員長報告に対する賛否";
  const targets = () => [...document.querySelectorAll(".rollcall-target")].map((e) => `${e.textContent}→${e.nextElementSibling?.textContent}`);

  it("#204: 何への賛否かを、公表人数の前・会派の表の前・記号ごとの一覧の見出しの下に書く。議長の一覧には書かない", () => {
    renderPage(petition({ voteSubject: "委員長報告に対する賛否", committeeReport: "不採択", counts: { yes: 21, no: 12 } }));
    expect(targets()).toEqual([
      `${REPORT}→賛成 21 ・ 反対 12`,
      expect.stringContaining(`${REPORT}→会派人数`),
      `${REPORT}→4名のうち1名`,
      `${REPORT}→4名のうち1名`,
      `${REPORT}→4名のうち1名`,
    ]);
    expect(screen.getByRole("region", { name: "議＝議長" })).not.toHaveTextContent(REPORT);
  });
  it("徳島の請願は、○ が何への賛成かを、委員会審査結果の原文で書く", () => {
    renderPage(petition({ committeeResult: "不採択" }));
    expect(targets()[0]).toMatch(/^「不採択」とする委員会審査結果に対する賛否→/);
  });
  it("滋賀の請願は、件名に書かれた報告の中身で書く", () => {
    renderPage(petition({ kind: "議案等", title: "請願第12号を不採択とすべきものとする総務・企画・公室常任委員長報告" }));
    expect(targets()[0]).toMatch(new RegExp(`^${REPORT}→`));
  });
  it("記号の説明が無い採決でも、○ の一覧に、何への賛否かを書く", () => {
    const votes = withCounts.votes.map((v) => ({ ...v, value: { raw: v.value.raw, legend: "抽出不能" } }));
    renderPage(petition({ votes, voteSubject: "委員長報告に対する賛否", committeeReport: "不採択" }));
    expect(screen.getByRole("region", { name: "○＝元の記録に記号の説明なし" })).toHaveTextContent(REPORT);
  });
  it("請願のほかの議案には、委員会審査結果があっても書かない", () => {
    renderPage(petition({ kind: "知事提出議案", committeeResult: "可決" }));
    expect(targets()).toEqual([]);
  });
  it("「議案に対する賛否」は、表紙に 1 度だけ原文で出す", () => {
    renderPage(petition({ kind: "知事提案", voteSubject: "議案に対する賛否" }));
    expect(targets()).toHaveLength(1);
  });
  it.each([
    ["知事提出議案", "棄却すべきものと答申", "棄却すべきものと答申"],
    ["知事提出議案", "本件審査請求については、棄却すべきである。", "本件審査請求については、棄却すべきである"],
    ["請願", "継続審査", "継続審査"],
    ["請願", "取下承認", "取下承認"],
  ])("何への賛否かの欄が無い%sが「%s」なら、件名の案件への賛成とは限らないと、人数の前に書く", (kind, result, quoted) => {
    renderPage(petition({ kind, result, counts: { yes: 45, no: 2 } }));
    expect(targets()[0]).toBe(`「${quoted}」とすることへの賛否か、件名の案件そのものへの賛否かは、元の記録に書かれていません→賛成 45 ・ 反対 2`);
  });
  it("賛否の対象の欄があれば、その原文だけで書く", () => {
    renderPage(petition({ kind: "議案等", result: "棄却すべき", voteSubject: "委員長報告に対する賛否", committeeReport: "棄却すべき" }));
    expect(targets()[0]).toMatch(/^「棄却すべき」とする委員長報告に対する賛否→/);
    expect(document.body.textContent).not.toContain("元の記録に書かれていません");
  });
  it("奈良の「否決(廃案)※」は、表の欄外にある ※ の説明を原文で書く。読んでいない PDF の ※ には書かない", () => {
    const nara = { kind: "議員提出議案", result: "否決(廃案)※", counts: undefined };
    const { unmount } = renderPage(petition({ ...nara, sourceUrl: "https://www.pref.nara.lg.jp/documents/13382/r060325giinbetsuhyoketsu.pdf" }));
    expect(targets()).toEqual(["表決結果の欄外の注記：※再議に付されたもの→人数は公表記録にありません"]);
    unmount();
    renderPage(petition(nara));
    expect(targets()).toEqual([]);
  });
  it("何への賛否かが一次資料に無ければ、書かれていないと書く", () => {
    renderPage(petition({ voteSubject: "請願への賛否か、委員会の報告への賛否かは PDF に記載なし" }));
    expect(targets()[0]).toMatch(/^請願への賛否か、委員会の報告への賛否かは、元の記録に書かれていません→/);
  });

  it("表決方法は、凡例の原文で出す", () => {
    renderPage(petition({ method: { raw: "簡易", legend: "簡易表決(異議の有無を諮る)" } }));
    expect(screen.getByText(/表決方法 簡易表決\(異議の有無を諮る\)/)).toBeInTheDocument();
  });
  it("表決結果の人数が、いまの名簿の人数と違うときだけ、両方の人数と日付を書く", () => {
    renderPage();
    expect(screen.getByText(/いまの議員名簿/, { selector: "p.num" })).toHaveTextContent("この表決結果にあるのは、2026.06.29の4名です。いまの議員名簿（2026.09.01に取得）は34名です。人数が違う理由は、表決結果に書かれていません。");
  });
  it("人数が同じなら、名簿の人数を書かない", () => {
    render(<MemoryRouter><LocalRollCallPage rollCall={withCounts} assembly={assembly} meta={{ ...assemblyMeta, counts: { ...assemblyMeta.counts, members: 4 } }} /></MemoryRouter>);
    expect(screen.queryByText(/いまの議員名簿/)).not.toBeInTheDocument();
  });
});

const voteRows = () => [...document.querySelectorAll<HTMLElement>(".rollcall-vote")];

describe("LocalRollCallPage 議員ごとの表決", () => {
  const counts = () => within(screen.getByRole("table")).getAllByRole("row").map((r) => [...r.children].map((c) => c.textContent));
  const sides = () => screen.getAllByRole("heading", { level: 2 }).slice(1).map((h) => h.textContent);
  const [yes, no, chair, abstained] = withCounts.votes;
  const many = (...votes: LocalRollCall["votes"][]) => ({ ...withCounts, votes: votes.flat() });

  it("会派ごとの人数を、記号ごとの列で、公表記録の順に出す", () => {
    renderPage();
    expect(counts()).toEqual([
      ["会派", "人数", "○賛成", "×反対", "棄棄権", "議議長"],
      ["自由民主党", "2", "1", "1", "0", "0"],
      ["公明党", "2", "0", "0", "1", "1"],
    ]);
    expect(screen.getByRole("columnheader", { name: "×＝反対" })).toBeInTheDocument();
  });
  it("列は、記録で × が先に出てきても ○ から並べる。長い凡例は見出しに添えず、目次に出す", () => {
    const long = "反対（起立採決において、起立しなかった議員）";
    renderPage(many([chair!, { ...no!, value: { ...no!.value, legend: long } }, yes!]));
    expect(counts()[0]).toEqual(["会派", "人数", "○賛成", "×", "議議長"]);
    expect(screen.getByRole("link", { name: `×＝${long}` })).toBeInTheDocument();
  });
  it("一覧を数えた人数であって、議会が公表した人数ではないと書く", () => {
    renderPage();
    expect(screen.getByRole("region", { name: "会派ごとの人数" })).toHaveTextContent("議会が公表した人数ではありません");
  });
  it("記号ごとの一覧を人数の少ない側から並べ、議長は最後に置き、決まりを書く", () => {
    renderPage(many([yes!, yes!, chair!, no!]));
    expect(sides()).toEqual(["×＝反対", "○＝賛成", "議＝議長"]);
    expect(screen.getByText("4名の一覧へ（人数の少ない側から、「議」は最後）")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "×＝反対" })).getByRole("link", { name: "鈴木 花子" })).toHaveAttribute("href", "/members/p_31_002");
  });
  it("意味を読めなかった記号は、人数が少なくても先に出さない", () => {
    const unread = { ...abstained!, value: { raw: "－", legend: "抽出不能" } };
    renderPage(many([unread, yes!, yes!, no!]));
    expect(sides()).toEqual(["×＝反対", "○＝賛成", "－＝元の記録に記号の説明なし"]);
  });
  it("全部の記号の意味を読めなかった採決は、並べ替えず、決まりも書かない", () => {
    renderPage(many([yes!, yes!, no!].map((v) => ({ ...v, value: { raw: v.value.raw, legend: "抽出不能" } }))));
    expect(sides()).toEqual(["○＝元の記録に記号の説明なし", "×＝元の記録に記号の説明なし"]);
    expect(screen.getByText("3名の一覧へ")).toBeInTheDocument();
  });
  it("同じ意味で文字だけ違う丸（○ と 〇）を、2 つに割らない。判の字は原文のまま", () => {
    renderPage(many([yes!, { ...yes!, value: { ...yes!.value, raw: "〇" } }, no!]));
    expect(sides()).toEqual(["×＝反対", "○＝賛成"]);
    expect(within(screen.getByRole("region", { name: "○＝賛成" })).getAllByRole("img").map((i) => i.textContent)).toEqual(["○", "〇"]);
  });
  const withGroups = (...groups: string[]) => many(groups.map((group, i) => ({ ...withCounts.votes[i]!, group })));
  const withoutTable = () => {
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("heading", { level: 3 })).toEqual([]);
    return screen.getByRole("region", { name: "賛否ごとの一覧" });
  };
  it("会派の記載が無い採決には、会派の表を出さず、記載が無いと書く", () => {
    renderPage(withGroups("", "", "", ""));
    expect(withoutTable()).toHaveTextContent("表決結果に会派の記載がありません。");
  });
  it("会派の書かれている人が半分以下なら、会派の人数を数えず、書かれている人の横に会派を出す", () => {
    renderPage(withGroups("甲党", "", "乙党", ""));
    expect(withoutTable()).toHaveTextContent("会派は、表決結果に書かれている人だけ、氏名の横に出しています。");
    expect(voteRows().map((r) => r.textContent)).toEqual(["○山田 太郎甲党", "×鈴木 花子", "棄高橋 三郎", "議佐藤 次郎乙党"]);
  });
  it("一部の人だけ会派の記載が無ければ、そう書いた行にして表に入れる", () => {
    renderPage(withGroups("甲党", "甲党", "", "甲党"));
    expect(counts().slice(1)).toEqual([
      ["甲党", "3", "1", "1", "1", "0"],
      ["会派の記載がありません", "1", "0", "0", "0", "1"],
    ]);
    expect(voteRows().at(-1)).toHaveTextContent(/^議佐藤 次郎$/);
  });

  /**
   * **順序不変でない検算**（#791 の検査 3）。判の文字と議員名が 1 つずれたら落ちる。
   * 名前 → 判 の対応を、行ごとに名指しで確かめる。
   */
  it("判の文字は各議員のセルの原文で、氏名と 1 対 1 に対応する", () => {
    renderPage();
    // 判（role=img）と氏名（判の次の要素）を、**同じ行の中で**取り出して突き合わせる。
    // 行をまたいで集めた 2 本の配列を比べる形にすると、1 つずらす変異で落ちない（#791 検査 3）。
    const pairs = voteRows().map((li) => {
      const stamp = li.querySelector("[role=img]");
      return [stamp?.getAttribute("aria-label"), stamp?.nextElementSibling?.textContent];
    });
    expect(pairs).toEqual([
      ["○（賛成）", "山田 太郎"],
      ["×（反対）", "鈴木 花子"],
      ["棄（棄権）", "高橋 三郎"],
      ["議（議長）", "佐藤 次郎"],
    ]);
  });

  it("名寄せできなかった議員（memberId が空）はリンクにしない", () => {
    renderPage();
    expect(screen.getByText("佐藤 次郎")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "佐藤 次郎" })).not.toBeInTheDocument();
  });

  /**
   * 凡例から国会の値に読める票だけ色を使う（`localVoteTone`）。
   * 変異テストで気づいた穴: mapped のある票の色を確かめていなかったので、
   * 「全部 raw」にする変異がこのファイルでは落ちなかった（assemblies.test.ts では落ちた）。
   */
  it("mapped のある票は凡例どおりの色（賛成／反対／投票なし）で、raw に潰れない", () => {
    renderPage();
    const rows = voteRows();
    expect(rows.map((r) => within(r).getByRole("img").getAttribute("data-tone"))).toEqual(["yes", "no", "raw", "none"]);
  });

  /** 絶対原則: 凡例から読めない票を「賛成」「反対」に丸めない。 */
  it("mapped の無い票は原文と凡例だけを出し、賛成／反対に丸めない", () => {
    renderPage(withoutCounts);
    const rows = voteRows();
    expect(within(rows[0]).getByRole("img").getAttribute("aria-label")).toBe("○（委員会審査結果又は議長宣告に起立（賛成）した者）");
    expect(within(rows[0]).getByRole("img")).toHaveAttribute("data-tone", "raw");
    expect(within(rows[1]).getByRole("img")).toHaveAttribute("data-tone", "raw");
  });

  it("会派の見出しに、会派の何名のうち何名かを出すが、賛成率のような集計は出さない", () => {
    renderPage();
    expect(within(screen.getByRole("region", { name: "○＝賛成" })).getByRole("heading", { level: 3 })).toHaveTextContent("自由民主党2名のうち1名");
    expect(document.querySelector("main")!.textContent).not.toMatch(/%|％|率/);
  });
});

describe("LocalRollCallPage 行き先", () => {
  it("その議会の採決一覧と議会ページへ戻れる", () => {
    renderPage();
    expect(screen.getByRole("link", { name: /鳥取県議会の採決/ })).toHaveAttribute("href", "/assemblies/pref-31/rollcalls");
  });
});

describe("LocalRollCallPage meta", () => {
  const titleOf = (over: Partial<LocalRollCall>) =>
    (routeMeta({ data: { rollCall: { ...withCounts, kind: "知事提出議案", title: "条例の一部改正について", sessionLabel: "令和8年6月定例会", ...over }, assembly, meta: assemblyMeta } } as never).find((t) => "title" in t) as { title: string }).title;

  it.each([
    ["番号の原文を議会名の次に置く", { number: "第15号" }, "鳥取県議会 第15号 条例の一部改正について"],
    ["数字だけの番号には種別を添える", { number: "92" }, "鳥取県議会 知事提出議案92 条例の一部改正について"],
    ["注記つきの種別は番号に添えない", { number: "120", kind: "知事提出議案（※は議員提出）" }, "鳥取県議会 120 条例の一部改正について"],
    ["番号が空なら落とす", { number: "" }, "鳥取県議会 条例の一部改正について"],
    ["番号が「〃」なら落とす", { number: "〃" }, "鳥取県議会 条例の一部改正について"],
    ["案件名が番号そのものなら 2 度書かない", { number: "会第３号", title: "会第３号" }, "鳥取県議会 会第３号"],
  ])("title: %s", (_, over, head) => {
    expect(titleOf(over)).toBe(`${head} ・ 令和8年6月定例会 採決の賛否 ・ 議員レコード`);
  });

  it("title は議案名、description は評価を含まない事実だけ", () => {
    const tags = routeMeta({ data: { rollCall: withCounts, assembly, meta: assemblyMeta }, location: { pathname: "/assemblies/pref-31/rollcalls/x" } } as never);
    const title = tags.find((t) => "title" in t) as { title: string };
    expect(title.title).toContain("損害賠償に係る和解及び損害賠償の額の決定について");
    const desc = tags.find((t) => (t as { name?: string }).name === "description") as { content: string };
    expect(desc.content).toContain("鳥取県議会");
    expect(desc.content).not.toMatch(/評価|おすすめ|ランキング|率/);
  });
});

/**
 * #1003: **`resultAbsent: true`（一次資料の議決結果の欄が空）が画面で消えていた。**
 *
 * ETL（#901）は **`counts` から「可決」を埋めない**という判断をして、
 * 「**書かれていない**」（`resultAbsent: true`）と「**読めなかった**」（今までどおり契約違反で弾く）を
 * 分けた。**その区別が web に 1 件も届いていなかった**（`git grep -c resultAbsent apps/web` が 0）。
 *
 * fixture は**本番の実データ**（滋賀 `Kg835_0425sanpi2.pdf`、`2025-04-rinji` の 4 行中 3 行。votes だけ 4 人に詰めた）。
 */
describe("LocalRollCallPage 前の URL（#1024）", () => {
  it("どの URL で開いても、canonical はいまの id の URL", () => {
    const tags = routeMeta({ data: { rollCall: withCounts, assembly, meta: assemblyMeta }, location: { pathname: "/assemblies/pref-31/rollcalls/old" } } as never);
    expect(tags).toContainEqual({ tagName: "link", rel: "canonical", href: `/assemblies/pref-31/rollcalls/${encodeURIComponent(withCounts.id)}` });
  });
});

describe("LocalRollCallPage 議決結果が一次資料に無いとき（#1003）", () => {
  const absent = resultAbsentFixture as unknown as LocalRollCall;
  const present = resultPresentFixture as unknown as LocalRollCall;
  const shiga: Assembly = { id: "pref-25", kind: "prefectural", name: "滋賀県議会", prefCode: "25", sourceUrl: "https://www.shigaken-gikai.jp/" };
  const shigaMeta: LocalAssemblyMeta = { ...assemblyMeta, assemblyId: "pref-25" };

  function renderShiga(rollCall: LocalRollCall) {
    return render(
      <MemoryRouter>
        <LocalRollCallPage rollCall={rollCall} assembly={shiga} meta={shigaMeta} />
      </MemoryRouter>,
    );
  }

  /** **「書かれていない」を事実として書く。** 「可決と思われる」のような推測は書かない。 */
  it("resultAbsent: true のときは、議決結果の欄が一次資料で空だったという事実を出す", () => {
    renderShiga(absent);
    const note = screen.getByTestId("local-rollcall-result-absent");
    expect(note).toHaveTextContent(/議決結果.*一次資料.*空/);
    // **推論した可否を県の公表値として出さない**（counts は賛成 40・反対 0 だが「可決」と書かない）
    expect(note.textContent).not.toMatch(/可決|否決|承認|不承認|採択|推定|思われ|みられ/);
  });

  /** **「読めなかった」と混ざらないこと。** 空セルのままだと利用者にはサイトのバグにしか見えない。 */
  it("resultAbsent が無い（＝結果が読めている）採決には、その注記を出さない", () => {
    renderShiga(present);
    expect(screen.queryByTestId("local-rollcall-result-absent")).not.toBeInTheDocument();
    // 議決結果の原文がそのまま出る（`resultAbsent` の注記に置き換わらない）
    expect(document.querySelector(".rollcall-result")).toHaveTextContent(/^承認$/);
  });

  /** `number` も空（滋賀は 163 件すべて空）。`.filter(Boolean)` で落ちた結果、見出しが「議案等」だけになっていた。 */
  it("number も result も空でも、見出しの区切りが崩れない（・が 2 つ続かない）", () => {
    renderShiga(absent);
    const notes = screen.getAllByText(/議案等/);
    expect(notes.length).toBeGreaterThan(0);
    for (const n of notes) expect(n.textContent).not.toMatch(/・\s*・|・\s*$|^\s*・/);
  });

  /**
   * **ここがこの PBI の要**（#569）。**`resultAbsent` の無い空の `result`** は
   * **ETL が今までどおり違反として弾く形**（読み取りが壊れた場合）。
   * **そこに「県が書いていない」と書けば、こちらの事故を県のせいにする虚偽になる。**
   * 画面には**何も足さない**（空のまま）——利用者が「出ていない」と気づける側に倒す。
   *
   * この行は本番の `data/` には **1 件も無い**（11 議会 4,599 採決のうち空 `result` は
   * `resultAbsent` 付きの 3 件だけ。実測）。**起こりうる形なので手で作る。**
   */
  it("resultAbsent が無い空の result（読み取り事故）には「記載なし」と書かない", () => {
    const broken = { ...absent } as Record<string, unknown>;
    delete broken.resultAbsent;
    renderShiga(broken as unknown as LocalRollCall);
    expect(screen.queryByTestId("local-rollcall-result-absent")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/記載がありません|記載なし/);
  });

  it("resultAbsent が無い空の result は meta description にも「記載なし」と書かない", () => {
    const broken = { ...absent } as Record<string, unknown>;
    delete broken.resultAbsent;
    const tags = routeMeta({ data: { rollCall: broken, assembly: shiga, meta: shigaMeta }, location: { pathname: "/assemblies/pref-25/rollcalls/x" } } as never);
    const desc = tags.find((t) => (t as { name?: string }).name === "description") as { content: string };
    expect(desc.content).not.toMatch(/記載なし|記載がありません/);
    expect(desc.content).not.toMatch(/・・|（・|・）/);
    expect(desc.content).toContain("令和7年 4月招集会議");
  });

  /** 本番の `<meta name="description">` に `・・` が入っていた（PO が curl で確認）。 */
  it("meta description に空欄由来の `・・` が出ない", () => {
    const tags = routeMeta({ data: { rollCall: absent, assembly: shiga, meta: shigaMeta }, location: { pathname: "/assemblies/pref-25/rollcalls/x" } } as never);
    const desc = tags.find((t) => (t as { name?: string }).name === "description") as { content: string };
    expect(desc.content).not.toMatch(/・・/);
    expect(desc.content).not.toMatch(/（・|・）/);
    expect(desc.content).toContain("令和7年 4月招集会議");
    // **「書かれていない」ことを description にも書く**（空欄を黙って落とすだけにしない）
    expect(desc.content).toMatch(/議決結果の記載なし/);
    // <title> には議案名が入る（description とは別の欄）
    expect((tags.find((t) => "title" in t) as { title: string }).title).toContain("議長辞職の件");
    // 結果を推論して埋めない
    expect(desc.content).not.toMatch(/可決|否決|承認/);
  });

  /** 結果が読めている採決の description は今までどおり原文を含む（注記で置き換えない）。 */
  it("結果が読めている採決の meta description は原文の議決結果を含む", () => {
    const tags = routeMeta({ data: { rollCall: present, assembly: shiga, meta: shigaMeta }, location: { pathname: "/assemblies/pref-25/rollcalls/y" } } as never);
    const desc = tags.find((t) => (t as { name?: string }).name === "description") as { content: string };
    expect(desc.content).toContain("承認");
    expect(desc.content).not.toMatch(/・・/);
  });
});

describe("LocalRollCallPage 議決結果の欄が「〃」の採決（#1609）", () => {
  const dittoNote = () => screen.queryByTestId("local-rollcall-result-ditto");

  it("上の行から継いだ結果を出し、一次資料の欄が「〃」であることを添える", () => {
    renderPage({ ...withCounts, result: "原案可決", resultRaw: "〃" });
    expect(document.querySelector(".rollcall-result")).toHaveTextContent(/^原案可決$/);
    expect(dittoNote()).toHaveTextContent("議決結果の欄は、一次資料では「〃」（上の行と同じ）です。上の行の「原案可決」を書いています。");
  });

  it("継がなかった採決は「〃」のまま出し、置き換えていない理由を書く", () => {
    renderPage({ ...withCounts, result: "〃", resultRaw: "〃" });
    expect(dittoNote()).toHaveTextContent("上の行の結果がこの議案の件名と合わないため、置き換えていません。");
  });

  it("欄に結果が書かれている採決には添えない", () => {
    renderPage();
    expect(dittoNote()).not.toBeInTheDocument();
  });
});
