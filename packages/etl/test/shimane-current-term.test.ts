import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { LocalRollCall } from "@seiji-kiroku/shared";
import { runShimane, type Fetcher } from "../src/sources/local/shimane/index.ts";
import { PETITION_INDEX_URL } from "../src/sources/local/shimane/petitions.ts";
import { DISTRICT_PAGES } from "../src/sources/local/shimane/roster.ts";
import { parseVotePdf } from "../src/sources/local/shimane/votes-pdf.ts";
import { MEASURED, measuredCoverage, publishedMeta, publishedRollCalls, publishedUnmatched } from "./published-data.ts";
import { before, on, speakers, vices } from "./shimane-speakers.ts";

/**
 * 島根は、いまの任期（2023-04 の一般選挙の後）に議員別の表決を公表した 16 会期をすべて出す（#1273）。
 * 読めない会期が出たら `unreadableSources` に残す。
 */
const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/shimane/${name}`, import.meta.url));
const isChair = (raw: string): boolean => /^議[長⾧]$/.test(raw);

/* ---------- PDF の読み取り ---------- */

test("#1273 2023-06: 議長の結合セル（字の間隔が 18.5pt）は 27 行すべてで園山繁の 議長 になり、ページ番号を票と数えない", async () => {
  const pdf = await parseVotePdf(fixture("r0506_giinbetu_kekka.pdf"));
  assert.deepEqual([pdf.rows.length, pdf.members.length, pdf.unknownCells], [27, 36, 0]);
  assert.deepEqual(pdf.rows.map((r) => pdf.members.filter((_, i) => isChair(r.cells[i])).join()), Array(27).fill("園山繁"));
  assert.equal(pdf.legend.get("除斥"), "議案と一定の利害関係を有する議員");
});

test("#1273 2024-06: 正副議長の辞職の 4 行は、縦に隣り合う 議長・除斥 のセルを罫線で分けて読む", async () => {
  const pdf = await parseVotePdf(fixture("r0606_giinbetu_kekka.pdf"));
  const who = (cells: string[], want: (c: string) => boolean): string => pdf.members.filter((_, i) => want(cells[i])).join();
  assert.deepEqual(pdf.rows.filter((r) => r.page === 4).map((r) => [r.title, who(r.cells, isChair), who(r.cells, (c) => c === "除斥")]), [
    ["議長辞職の件（日程追加）", "山根成二", "園山繁"],
    ["議長辞職の許可", "山根成二", "園山繁"],
    ["副議長辞職の件（日程追加）", "中島謙二", "山根成二"],
    ["副議長辞職の許可", "中島謙二", "山根成二"],
  ]);
  assert.equal(pdf.unknownCells, 0);
});

test("#1273 2024-09: 原本が空欄のセルは、同じ列に 議長 があっても 不明 のまま残す", async () => {
  const pdf = await parseVotePdf(fixture("r0609_giinbetu_kekka.pdf"));
  const unknown = pdf.rows.flatMap((r) => r.cells.flatMap((c, i) => (c === "不明" ? [`${r.number} ${pdf.members[i]}`] : [])));
  assert.deepEqual(unknown, ["議員提出第12号 中島謙二", "議員提出第13号 中島謙二"]);
});

test("#1273 2024-11: 件名の途中で分かれた文字列を、件名の書き出しと取り違えない", async () => {
  const pdf = await parseVotePdf(fixture("r0611_giinbetu_kekka.pdf"));
  assert.deepEqual([pdf.rows.length, pdf.members.length, pdf.unknownCells], [61, 36, 0]);
  assert.deepEqual(pdf.rows.filter((r) => !/^(第\d+号|議員提出第14号|認定第[１-６]号|請願第1[89]号)$/.test(r.number)).map((r) => r.number), []);
  assert.deepEqual([pdf.rows[0].number, pdf.rows[0].title], ["第132号", "令和６年度島根県一般会計補正予算（第６号）"]);
  // 文字列が分かれている行（「…津和野田万川線」の前の空白）も、件名は 1 つにつながる
  assert.equal(pdf.rows.find((r) => r.number === "第180号")?.title, "変更契約の締結について《主要地方道津和野田万川線（田二穂工区）総合交付金（改築）（仮称）田二穂トンネル工事（山入）》");
});

/* ---------- 読めない会期の扱い ---------- */

const origin = "https://www.pref.shimane.lg.jp";
const archive = `${origin}/gikai/ugoki/gikai_kako/`;
const page = (body: string): string => `<div id="page-content">${body}</div>`;
const petitionPdf = `${PETITION_INDEX_URL}index.data/seigan.pdf`;
const sessionPage = (dir: string, label: string): string =>
  page(`<h1>${label}の概要</h1><a href="${archive}${dir}/vote.pdf">議員別採決結果一覧</a><a href="${archive}${dir}/results.pdf">議決結果一覧</a>`);

function fetcher(broken?: string): Fetcher {
  const html: Record<string, string> = {
    [`${origin}/gikai/gaido/meibo/tiku.html`]: fixture("meibo-tiku.html").toString("utf8"),
    [`${origin}/gikai/ugoki/saikin/`]: page(`<a href="${archive}r0705/">令和7年5月臨時会の概要</a>`),
    [archive]: page(`<a href="${archive}r0609/">令和6年9月定例会</a><a href="${archive}r0505/">令和5年5月臨時会</a>`),
    [`${archive}r0705/`]: sessionPage("r0705", "令和7年5月臨時会"),
    [`${archive}r0609/`]: sessionPage("r0609", "令和6年9月定例会"),
    [PETITION_INDEX_URL]: page(`<a href="${petitionPdf}">令和５年度から令和８年度の請願の議決結果</a>`),
  };
  for (const d of DISTRICT_PAGES) html[`${origin}${d.path}`] = fixture(`meibo-${d.slug}.html`).toString("utf8");
  const pdf: Record<string, string> = {
    // 日付を確かめていない会期に、委員長報告の採決がある形
    [`${archive}r0705/vote.pdf`]: "r0511_giinbetu_kekka.pdf",
    [`${archive}r0705/results.pdf`]: "r0511_giketsukekka.pdf",
    [petitionPdf]: "seigan_r5-r8.pdf",
    [`${archive}r0609/vote.pdf`]: "r0609_giinbetu_kekka.pdf",
    [`${archive}r0609/results.pdf`]: "r0609_giketu_kekka.pdf",
  };
  return {
    text: async (url) => html[url] ?? assert.fail(`unexpected fetch ${url}`),
    bytes: async (url) => {
      if (url === broken) throw new Error("connection reset");
      return fixture(pdf[url] ?? assert.fail(`unexpected fetch ${url}`));
    },
  };
}

test("#1273 runShimane: 読めない会期は URL・会期・理由を残して、その先の会期を読む", async () => {
  const run = await runShimane({ sessions: 1, fetchedAt: "2026-12-29T00:00:00.000Z", fetcher: fetcher() });
  assert.deepEqual(run.sessions.map((s) => [s.sessionLabel, s.rollcalls]), [["令和6年9月定例会", 35]]);
  assert.deepEqual(run.unreadableSources, [
    { url: `${archive}r0705/vote.pdf`, sessionLabel: "令和7年5月臨時会", reason: "page 4 委員長報告 所管事務の調査に関する常任委員長報告 島根原子力発電所１号機廃止措置計画の変更に係る事前了解に関する事項の調査: 議決日が分からない（県の資料で確かめて CONFIRMED_DATES に足す）" },
  ]);
});

test("#1273 runShimane: PDF の取得に失敗したら、読めない会期として記録せずに止まる", async () => {
  const run = runShimane({ sessions: 1, fetchedAt: "2026-12-29T00:00:00.000Z", fetcher: fetcher(`${archive}r0705/vote.pdf`) });
  await assert.rejects(run, /connection reset/);
});

/* ---------- 公表したデータ ---------- */

const added = publishedRollCalls("pref-32").filter((r) => r.date < MEASURED["pref-32"].from);

test("#1273 本番 pref-32: 足した 9 会期は 420 採決・15,116 票。最古は令和5年6月定例会で、選挙の前に届いていない", () => {
  const perSession = Object.fromEntries(["2023-06", "2023-09", "2023-11", "2024-02", "2024-06", "2024-09", "2024-11", "2025-02", "2025-05-rinji"].map((id) => [id, added.filter((r) => r.sessionId === id).length]));
  assert.deepEqual(perSession, {
    "2023-06": 27, "2023-09": 30, "2023-11": 45, "2024-02": 93, "2024-06": 36, "2024-09": 35, "2024-11": 61, "2025-02": 89, "2025-05-rinji": 4,
  });
  assert.deepEqual([added.length, added.flatMap((r) => r.votes).length], [420, 15_116]);
  // 測ったときの名簿の 35 人は全員、どの会期の表決にも出てくる。選挙をまたげば出てこない人が出る
  for (const c of measuredCoverage("pref-32").filter((c) => c.sessionId in perSession)) {
    assert.deepEqual([c.rosterSeen, c.rosterAbsent, c.unmatchedNames], [35, 0, c.sessionId === "2025-05-rinji" ? 0 : 1], c.sessionId);
  }
  assert.ok(added.every((r) => r.date > "2023-05-17"), "名簿の掲載日より後");
});

test("#1273 本番 pref-32: 足した採決の議長は、県が公表する歴代議長と一致する（空欄の 3 件を除く 417 件）", () => {
  // 辞職の日は、議長の辞職の行だけ前の副議長が議長席に着く
  const expected = (r: LocalRollCall): string =>
    /^議長辞職/.test(r.title) ? before(vices, "2024-06-10") : on(speakers, r.date);
  const wrong = added.flatMap((r) => {
    const seated = r.votes.filter((v) => isChair(v.value.raw)).map((v) => v.nameText);
    return seated.length === 1 && seated[0] === expected(r) ? [] : [`${r.number} ${seated.join()} / ${expected(r)}`];
  });
  assert.deepEqual(wrong.sort(), ["第105号  / 園山繁", "議員提出第12号  / 中島謙二", "議員提出第13号  / 中島謙二"]);
});

test("#1273 本番 pref-32: いまの名簿に居ない出川桃子の票は、誰にも寄せずに氏名のまま残す", () => {
  const votes = added.flatMap((r) => r.votes).filter((v) => v.memberId === "");
  assert.deepEqual([...new Set(votes.map((v) => v.nameText))], ["出川桃子"]);
  assert.equal(votes.length, 416);
  assert.deepEqual(publishedUnmatched("pref-32").map((u) => u.nameText), ["出川桃子"]);
});

test("#1273 本番 pref-32: 任期の内側の会期は、読めたか、読めないと記録されているかのどちらかである", () => {
  const meta = publishedMeta("pref-32");
  const month = (label: string): number => {
    const [, y, m] = label.normalize("NFKC").match(/^令和(\d+)年(\d+)月/)!;
    return (2018 + Number(y)) * 100 + Number(m);
  };
  const read = meta.sessions.map((s) => month(s.sessionLabel));
  const unread = (meta.unreadableSources ?? []).map((u) => month(u.sessionLabel!));
  // 2026-08-24 に取った index にある、令和5年6月〜令和8年6月の会期
  const index = fixture("gikai_kako.html").toString("utf8").normalize("NFKC");
  const listed = [...index.matchAll(/令和(\d+)年(\d+)月(?:定例会|臨時会)</g)].map((m) => month(m[0])).filter((ym) => ym >= 202306);
  assert.ok(listed.length >= 13, `index の会期 ${listed.length}`);
  assert.deepEqual(listed.filter((ym) => !read.includes(ym) && !unread.includes(ym)), []);
});

test("#1273 本番 pref-32: 欄の中で折り返された連合審査会の名前を、1 つの委員会として残す", () => {
  const first = added.find((r) => r.id === "pref-32-2024-02-20240214-議案-第1号");
  assert.deepEqual(first?.referredCommittees, ["防災地域建設委員会・農林水産商工委員会連合審査会"]);
  assert.deepEqual(added.flatMap((r) => r.referredCommittees ?? []).filter((c) => !/^[ー－]$|^[^・].*会$/.test(c)), []);
});
