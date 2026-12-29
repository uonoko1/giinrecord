import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Fetcher } from "../src/sources/local/okinawa/index.ts";
import { runKumamoto } from "../src/sources/local/kumamoto/index.ts";
import { countsOf, toLocalRollCalls } from "../src/sources/local/kumamoto/rollcalls.ts";
import { parseRoster } from "../src/sources/local/kumamoto/roster.ts";
import { parseIndex, parseSessionPage } from "../src/sources/local/kumamoto/sessions.ts";
import { parseVotePdf } from "../src/sources/local/kumamoto/votes-pdf.ts";
import { KUMAMOTO_INDEX_URL, KUMAMOTO_ROSTER_URL } from "../src/sources/local/kumamoto/site.ts";
import { matchByExact } from "../src/sources/local/name-match.ts";
import { SessionTally } from "../src/sources/local/session-tally.ts";

/** 熊本県議会の名簿・索引・取得部（#781）。HTML は県のページの本文だけを残したもの。ネットワークには出ない */
const bytes = (name: string): Buffer => readFileSync(new URL(`fixtures/kumamoto/${name}`, import.meta.url));
const html = (name: string): string => bytes(`${name}.html`).toString("utf-8");
const page = (n: number): string => `https://www.pref.kumamoto.jp/site/gikai/${n}.html`;
const pdf = (n: number): string => `https://www.pref.kumamoto.jp/uploaded/attachment/${n}.pdf`;

test("#781 名簿: 46 人。注記の番号は氏名に混ぜず、かなはひらがなにする", () => {
  const { members, asOf } = parseRoster(html("roster"));
  assert.deepEqual([asOf, members.length], ["2026-12-26", 46]);
  const takano = members.find((m) => m.id === "p_43_8055");
  assert.deepEqual([takano?.name, takano?.kana, takano?.group, takano?.profileUrl], ["高野洋介", "たかの ようすけ", "自由民主党", page(8055)]);
  assert.deepEqual(members.filter((m) => /[（(注]/.test(m.name + m.kana + m.district)), []);
});

test("#781 名簿: 表の列が入れ替わったら、会派と選挙区を取り違えずに止まる", () => {
  assert.throws(() => parseRoster(html("roster").replace("選挙区", "期数")), /表の見出し/);
});

test("#781 名簿と PDF で字の違う 6 人は、県の注記のとおり同じ人に寄せる。別の姓には寄せない", () => {
  const { members } = parseRoster(html("roster"));
  const nameOf = (nameText: string): string | undefined => members.find((m) => m.id === matchByExact(nameText, members).memberId)?.name;
  assert.deepEqual(["藤川\uf9dc夫", "髙野洋介", "髙木健次", "髙島和男", "髙井千歳", "竹﨑和虎"].map(nameOf), ["藤川隆夫", "高野洋介", "高木健次", "高島和男", "高井千歳", "竹崎和虎"]);
  assert.deepEqual(["星野愛斗", "末松直洋", "鎌田聡", "前田"].map(nameOf), [undefined, undefined, undefined, undefined]);
});

test("#781 索引: 新しい順。会期の名前で始まらないリンクは、落とした数に残す", () => {
  const tally = new SessionTally();
  const sessions = parseIndex(html("index"), tally);
  assert.deepEqual(sessions.slice(0, 5).map((s) => [s.sessionId, s.sessionUrl]), [
    ["2026-11", page(284769)], ["2026-08", page(278301)], ["2026-06", page(269212)], ["2026-02", page(257839)], ["2026-01-rinji", page(255248)],
  ]);
  assert.deepEqual([sessions[17].sessionId, sessions[17].sessionLabel, sessions[18].sessionId], ["2023-05-rinji", "令和5年5月臨時会", "2023-02"]);
  assert.deepEqual([tally.taken, tally.reasons()], [60, { "not-a-session": 5 }]);
});

const february = () => parseIndex(html("index"), new SessionTally())[3];

test("#781 会期ページ: 60 本を超える PDF から、賛否の 2 本だけを選ぶ", () => {
  assert.deepEqual(parseSessionPage(html("session-r8-02"), february()), [pdf(302534), pdf(304871)]);
  const reworded = html("session-r8-02").replaceAll("採決結果表", "採択結果表");
  assert.equal(parseSessionPage(reworded, february()).length, 2, "令和4年9月の書き方");
  assert.deepEqual(parseSessionPage(html("session-r8-02").replaceAll("採決結果", "調査結果"), february()), [], "まだ公表していない会期");
});

/** 令和8年2月定例会だけに賛否 PDF がある県のサイト */
function stub(files: Record<string, string>): Fetcher {
  const pages: Record<string, string> = { [KUMAMOTO_ROSTER_URL]: "roster", [KUMAMOTO_INDEX_URL]: "index", [page(257839)]: "session-r8-02" };
  return {
    text: async (url) => (pages[url] ? html(pages[url]) : `<div id="main_body"></div>`),
    bytes: async (url) => {
      if (!files[url]) throw new Error(`HTTP 404 ${url}`);
      return bytes(files[url]);
    },
  };
}

test("#781 取得部: 別の会期の PDF は理由を残して出さない。名簿に居ない議員は未照合で残す", async () => {
  const run = await runKumamoto({ sessions: 4, fetchedAt: "2026-12-29T00:00:00Z", fetcher: stub({ [pdf(302534)]: "302534.pdf", [pdf(304871)]: "283049.pdf" }) });
  assert.deepEqual(run.sessions.map((s) => [s.sessionId, s.rollcalls, s.unknownCells]), [["2026-02", 45, 0]]);
  assert.deepEqual(run.unreadableSources.map((u) => [u.url, u.reason]), [[pdf(304871), "PDF の表題（2025年6月定例会）が会期「令和8年2月定例会」と違う"]]);
  const rc = run.rollCalls.find((r) => r.number === "第23号");
  assert.deepEqual([rc?.id, rc?.date, rc?.kind, rc?.title, rc?.result, rc?.counts, rc?.voteSubject], [
    "pref-43-2026-02-20260226-知事提出議案第23号", "2026-02-26", "知事提出議案", "工事請負契約の締結について", "可決", { present: 45, voting: 43, yes: 43, no: 0 }, undefined,
  ]);
  assert.deepEqual(rc?.votes.filter((v) => v.memberId === "").map((v) => v.nameText), ["星野愛斗"]);
  assert.deepEqual(rc?.votes.filter((v) => ["髙野洋介", "緒方勇二"].includes(v.nameText)).map((v) => v.value), [{ raw: "徐", legend: "抽出不能" }, { raw: "議", legend: "議長", mapped: "投票なし" }]);
});

test("#781 取得部: PDF の無い会期も数に入れ、任期より前の会期まで下りない", async () => {
  await assert.rejects(runKumamoto({ sessions: 3, fetchedAt: "2026-12-29T00:00:00Z", fetcher: stub({ [pdf(302534)]: "302534.pdf" }) }), /no roll calls/);
});

test("#781 人数: 継続審査は 0 でない行だけに出す。原本で両立しない PDF だけ、欄の原文にする", () => {
  const texts = { present: "49", voting: "47", yes: "48", no: "0", continued: "0" };
  assert.deepEqual(countsOf({ ...texts, yes: "0", continued: "47" }, pdf(1)), { counts: { present: 49, voting: 47, yes: 0, no: 0, continued: 47 } });
  assert.deepEqual(countsOf({ ...texts, yes: "47" }, pdf(253016)), { counts: { present: 49, voting: 47, yes: 47, no: 0 } });
  assert.deepEqual(countsOf(texts, pdf(253016)), { countsRaw: "出席者数「49」、議決者数「47」、賛成「48」、反対「0」、継続審査「0」" });
  assert.deepEqual(countsOf(texts, pdf(1)), { counts: { present: 49, voting: 47, yes: 48, no: 0 } }, "ほかの PDF では、公開前の検査が止める");
  assert.throws(() => countsOf({ ...texts, no: "" }, pdf(1)), /人数の欄が数字でない/);
});

test("#781 請願だけに、何への賛否かを付ける。凡例は ○ を「採択」、× を「不採択」と書く", async () => {
  const session = { sessionId: "2023-06", sessionLabel: "令和5年6月定例会", sessionUrl: "", year: 2023, month: 6, kind: "定例会" as const };
  const rcs = toLocalRollCalls([{ url: pdf(223458), pdf: await parseVotePdf(bytes("223458.pdf")) }], [], session);
  const petitions = rcs.filter((r) => r.voteSubject !== undefined);
  assert.deepEqual(petitions.map((r) => r.number), rcs.filter((r) => r.kind === "請願").map((r) => r.number));
  assert.deepEqual([petitions[0].id, petitions[0].voteSubject], ["pref-43-2023-06-20230626-請第１号", "請願への賛否（凡例は ○ を「採択」、× を「不採択」と書く）"]);
});
