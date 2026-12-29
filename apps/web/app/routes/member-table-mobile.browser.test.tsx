import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { billReferralView } from "../lib/bill-referral";
import type { BillEntry, LocalVoteEntry, MemberDetail, QuestionEntry, VoteEntry } from "../lib/data-contract";
import localMember from "../test-fixtures/assemblies/member-local-tottori.json";
import member from "../test-fixtures/member.json";
import { BillTable, LocalVoteTable, MemberPage, QuestionTable, VoteTable } from "./member";

/**
 * スマホ幅（375px）で議員ページの提出法案・採決・質問主意書・地方議会の表決の表が読める（#1381 / 仕様 S-13）。
 *
 * 6 列のままだと 375px で件名の列に 13px × 3〜5 字しか残らなかった（#1378 のスクリーンショット）。
 * 480px 未満では `data-sp-keep` に書いた列だけを残し、残りの列の中身は件名の下に 1 行で畳む。
 * DOM は PC 幅と同じで、CSS で切り替える。
 *
 * jsdom は `@media` も幅も解かないので、`target-size.browser.test.tsx` と同じく Chromium に
 * 本番のコンポーネントの markup と `app/**\/*.css` の全部を当てて、computed style と箱の幅を読む。
 */

const app = join(__dirname, "..");
function allCss(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? allCss(join(dir, e.name)) : e.name.endsWith(".css") ? [join(dir, e.name)] : []))
    .sort();
}
const css = allCss(app).map((f) => readFileSync(f, "utf8")).join("\n");

const fixture = member as MemberDetail;
const votes = fixture.timeline.filter((e): e is VoteEntry => e.kind === "vote");
/**
 * 実データでいちばん長い部類の委員会名（28 字）を両院の予備付託と本付託に入れる（両院に出るので「衆・」「参・」が付き 4 行になる）。
 * 付託委員会の中身が長くても件名の列が 10 字を割らないことを見るために入れる
 */
const LONG_COMMITTEE = "地域活性化・こども政策・デジタル社会形成に関する特別委員会";
const longReferral: BillEntry["referral"] = {
  shugiinPreliminary: { committee: LONG_COMMITTEE, date: "2026-07-17" },
  shugiin: { committee: LONG_COMMITTEE, date: "2026-07-18" },
  sangiinPreliminary: { committee: LONG_COMMITTEE, date: "2026-07-17" },
  sangiin: { committee: LONG_COMMITTEE, date: "2026-07-19" },
};
const shugiinBill = (billId: string, title: string, referral: BillEntry["referral"] = longReferral): BillEntry => ({
  kind: "bill",
  session: 221,
  date: "2026-07-16",
  billId,
  title,
  role: "提出者",
  submitterText: "古川元久君 外5名",
  status: "衆議院で閉会中審査",
  referral,
  sourceUrl: `https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/${billId}.htm`,
});
const LONG_TITLE = "地域の公共交通の維持及び活性化に関する法律の一部を改正する法律案";
/**
 * 回次ごとに 1 つの表になる（本番と同じ）。2 つ目は件名が中くらい（14 字）の 1 件だけの回次。
 * 3 つ目は件名が長く委員会名が短い回次（付託委員会の列が件名に押されて細る形）
 */
const billSessions: BillEntry[][] = [
  [...fixture.timeline.filter((e): e is BillEntry => e.kind === "bill"), shugiinBill("221-衆法-1", LONG_TITLE)],
  [shugiinBill("221-衆法-2", "国会法の一部を改正する法律案")],
  [shugiinBill("220-衆法-1", LONG_TITLE, { shugiin: { committee: "国土交通", date: "2026-07-17" } })],
];
const allBills = billSessions.flat();

const LONG_QUESTION = "小泉防衛大臣が「格闘技イベント」と呼ぶ部外者主宰の格闘訓練等に関する質問主意書";
const question = fixture.timeline.find((e): e is QuestionEntry => e.kind === "question")!;
const questions: QuestionEntry[] = [
  question,
  { ...question, questionId: "long", title: LONG_QUESTION, status: "答弁受理" },
  { ...question, questionId: "unanswered", title: LONG_QUESTION, answerDate: undefined, answerUrl: undefined },
];
const localVote = (localMember as unknown as MemberDetail).timeline.find((e): e is LocalVoteEntry => e.kind === "localVote")!;
/** 2 つ目は、実データでいちばん長い部類の凡例。表決の列が凡例の長さに押されて広がり、件名の列が細る形 */
const localVotes: LocalVoteEntry[] = [
  { ...localVote, method: "起立", result: "原案可決" },
  { ...localVote, rollCallId: "long", title: LONG_TITLE, vote: { raw: "○", legend: "委員会審査結果又は議長宣告に起立（賛成）した者" }, voteSubject: "委員長報告に対する賛否", committeeReport: "不採択" },
];

const markup = renderToStaticMarkup(
  <main className="member">
    {billSessions.map((bills, i) => (
      <BillTable key={i} bills={bills} view={billReferralView(allBills)} />
    ))}
    <VoteTable votes={votes} />
    <QuestionTable questions={questions} />
    <LocalVoteTable votes={localVotes} />
  </main>,
);

const HEADERS = {
  bill: { keepAttr: "title referral", all: ["日付", "件名", "付託委員会", "立場", "審議状況", "出典"], keep: ["件名", "付託委員会"] },
  vote: { keepAttr: "title stance", all: ["日付", "案件", "本人", "会派", "結果", "出典"], keep: ["案件", "本人"] },
  question: { keepAttr: "title", all: ["日付", "件名", "答弁書", "出典"], keep: ["件名"] },
  localVote: { keepAttr: "title vote", all: ["日付", "案件", "表決", "方法", "結果", "出典"], keep: ["案件", "表決"] },
} as const;

interface Measured {
  /** `data-sp-keep` の値 */
  keep: string | null;
  visibleHeaders: string[];
  rows: number;
  /** 件名セルの中身の幅（padding を除く）÷ その font-size。1 行に入る字数のめやす */
  titleEms: number[];
  /** 付託委員会のセルの中身の幅 ÷ その font-size（提出法案の表だけ。採決の表は空） */
  referralEms: number[];
  /** 件名の下の畳んだ行が見えているか、とその中の出典のリンクが見えているか */
  foldVisible: boolean[];
  foldLinkVisible: boolean[];
  /** 残す列（件名と脇の 1 列）以外で見えているセルの数 */
  visibleFoldedCells: number;
  /** 行ごとの、見えている文字とリンク先 */
  text: string[];
  hrefs: string[][];
}

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** ページ上の `.member-table` を DOM の順にすべて測る */
async function measure(width: number): Promise<Measured[]> {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  try {
    await page.setContent(`<style>\n${css}\n</style>\n${markup}`, { waitUntil: "load" });
    return await page.evaluate(() => {
      const visible = (el: Element | null) => el !== null && el.checkVisibility() && el.getBoundingClientRect().width > 0;
      /** セルの中身の幅（padding を除く）÷ その font-size。1 行に入る字数のめやす */
      const ems = (td: Element) => {
        const s = getComputedStyle(td);
        const content = td.getBoundingClientRect().width - Number.parseFloat(s.paddingLeft) - Number.parseFloat(s.paddingRight);
        return content / Number.parseFloat(s.fontSize);
      };
      return [...document.querySelectorAll(".member-table")].map((table) => {
        const keep = table.getAttribute("data-sp-keep");
        const kept = (keep ?? "").split(" ");
        const titleIndex = [...table.querySelectorAll("th")].findIndex((th) => /件名|案件/.test(th.textContent ?? ""));
        const bodyRows = [...table.querySelectorAll("tbody tr")];
        return {
          keep,
          visibleHeaders: [...table.querySelectorAll("th")].filter(visible).map((th) => th.textContent ?? ""),
          rows: bodyRows.length,
          titleEms: bodyRows.map((tr) => ems(tr.children[titleIndex]!)),
          referralEms: bodyRows.flatMap((tr) => [...tr.querySelectorAll('[data-col="referral"]')].map(ems)),
          foldVisible: bodyRows.map((tr) => visible(tr.querySelector(".member-fold"))),
          foldLinkVisible: bodyRows.map((tr) => visible(tr.querySelector(".member-fold a"))),
          visibleFoldedCells: bodyRows
            .flatMap((tr) => [...tr.querySelectorAll("td")])
            .filter((td) => visible(td) && !kept.includes(td.getAttribute("data-col") ?? "")).length,
          text: bodyRows.map((tr) => (tr as HTMLElement).innerText),
          hrefs: bodyRows.map((tr) => [...tr.querySelectorAll("a")].filter(visible).map((a) => a.href).sort()),
        };
      });
    });
  } finally {
    await page.close();
  }
}

describe("スマホ幅（375px）で議員ページの表の列を畳む（#1381 / S-13）", () => {
  let sp: Measured[];
  let pc: Measured[];
  const of = (tables: Measured[], kind: keyof typeof HEADERS) => tables.filter((t) => t.keep === HEADERS[kind].keepAttr);
  beforeAll(async () => {
    [sp, pc] = await Promise.all([measure(375), measure(1280)]);
  }, 60_000);

  it("表が描けている（空振りしていない）", () => {
    expect(sp.map((t) => t.keep)).toEqual([...billSessions.map(() => HEADERS.bill.keepAttr), HEADERS.vote.keepAttr, HEADERS.question.keepAttr, HEADERS.localVote.keepAttr]);
    expect(of(sp, "bill").map((t) => t.rows)).toEqual(billSessions.map((b) => b.length));
    expect(of(sp, "vote")[0]!.rows).toBe(votes.length);
    expect(votes.length).toBeGreaterThan(0);
    expect(of(sp, "question")[0]!.rows).toBe(questions.length);
    expect(of(sp, "localVote")[0]!.rows).toBe(localVotes.length);
  });

  it("375px: 提出法案の表の見える列見出しは「件名」「付託委員会」の 2 つ", () => {
    for (const t of of(sp, "bill")) expect(t.visibleHeaders).toEqual(HEADERS.bill.keep);
  });

  it("375px: 採決の表の見える列見出しは「案件」「本人」の 2 つ", () => {
    for (const t of of(sp, "vote")) expect(t.visibleHeaders).toEqual(HEADERS.vote.keep);
  });

  it("375px: 質問主意書の表は「件名」だけ、地方議会の表決の表は「案件」「表決」の 2 つ", () => {
    expect(of(sp, "question").map((t) => t.visibleHeaders)).toEqual([HEADERS.question.keep]);
    expect(of(sp, "localVote").map((t) => t.visibleHeaders)).toEqual([HEADERS.localVote.keep]);
  });

  it("375px: どの行にも、1280px で見える文字（空欄の「—」を除く）とリンク先が全部ある", () => {
    for (const [i, t] of pc.entries()) {
      expect(sp[i]!.hrefs).toEqual(t.hrefs);
      if (t.keep === HEADERS.bill.keepAttr) continue; // 立場の判「賛同」は、畳むと「賛成者」と書く
      for (const [row, text] of t.text.entries()) {
        const words = text.split(/\s+/).filter((w) => w && w !== "—");
        expect(words.filter((w) => !sp[i]!.text[row]!.includes(w))).toEqual([]);
      }
    }
  });

  it("375px: 残す列以外のセルは見えず、その中身は件名の下の 1 行（出典のリンクを含む）に出る", () => {
    for (const t of sp) {
      expect(t.visibleFoldedCells).toBe(0);
      expect(t.foldVisible.every(Boolean)).toBe(true);
      expect(t.foldLinkVisible.every(Boolean)).toBe(true);
    }
  });

  it("375px: 件名セルの幅が font-size × 10 以上（長い委員会名・長い凡例の行でも）", () => {
    for (const t of sp) {
      for (const ems of t.titleEms) expect(ems).toBeGreaterThanOrEqual(10);
    }
  });

  it("375px: 付託委員会の列は 1 行に 6 字（院の前置きを含む「衆・経済産業」）入る。件名が長くても細らない", () => {
    const referral = of(sp, "bill").flatMap((t) => t.referralEms);
    expect(referral).toHaveLength(allBills.length);
    for (const ems of referral) expect(ems).toBeGreaterThanOrEqual(6);
  });

  it("1280px: 全部の列が見え、畳んだ行は隠れている", () => {
    for (const t of of(pc, "bill")) expect(t.visibleHeaders).toEqual(HEADERS.bill.all);
    for (const t of of(pc, "vote")) expect(t.visibleHeaders).toEqual(HEADERS.vote.all);
    for (const kind of ["question", "localVote"] as const) expect(of(pc, kind).map((t) => t.visibleHeaders)).toEqual([HEADERS[kind].all]);
    for (const t of pc) expect(t.foldVisible.some(Boolean)).toBe(false);
  });
});

describe("採決のページへ送る案件名のリンクは、1 行の件名でも高さ 24px 以上（WCAG 2.5.8）", () => {
  const short = <T extends { title: string }>(entries: T[]) => entries.map((e) => ({ ...e, title: "会期の件" }));
  const links = renderToStaticMarkup(
    <>
      <MemberPage detail={{ ...fixture, timeline: short(votes) }} meta={null} />
      <MemberPage detail={{ ...(localMember as unknown as MemberDetail), timeline: short(localVotes) }} meta={null} />
      <main className="member">
        <VoteTable votes={short(votes)} />
        <LocalVoteTable votes={short(localVotes)} />
      </main>
    </>,
  );
  for (const width of [375, 1280]) {
    it(`${width}px`, async () => {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      try {
        await page.setContent(`<style>\n${css}\n</style>\n${links}`, { waitUntil: "load" });
        const heights = await page.locator('a[href*="/rollcalls/"]').evaluateAll((as) => as.map((a) => a.getBoundingClientRect().height));
        expect(heights).toHaveLength(2 * (votes.length + localVotes.length));
        expect(heights.filter((h) => h < 24)).toEqual([]);
      } finally {
        await page.close();
      }
    }, 60_000);
  }
});
