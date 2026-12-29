import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SessionTally } from "../src/sources/local/session-tally.ts";
import { runOkinawa, type Fetcher } from "../src/sources/local/okinawa/index.ts";
import { parseRoster } from "../src/sources/local/okinawa/roster.ts";
import { parseIndex, parseSessionPage, parseYearPage } from "../src/sources/local/okinawa/sessions.ts";
import { OKINAWA_INDEX_URL, OKINAWA_ROSTER_URL } from "../src/sources/local/okinawa/site.ts";

/** 沖縄県議会の名簿・索引・取得部（#774）。HTML は県のページの本文だけを残したもの。ネットワークには出ない */
const bytes = (name: string): Buffer => readFileSync(new URL(`fixtures/okinawa/${name}`, import.meta.url));
const html = (name: string): string => bytes(`${name}.html`).toString("utf-8");
const page = (path: string): string => `${OKINAWA_INDEX_URL.replace("index.html", "")}${path}`;
const R8 = page("1037683/index.html");
const R8_2 = page("1037683/1039367.html");

test("#774 名簿: 46 人。id は紹介ページの番号、役職は氏名に混ぜない", () => {
  const { members, asOf } = parseRoster(html("roster"));
  assert.equal(asOf, "2026-03-26");
  assert.equal(members.length, 46);
  const vice = members.find((m) => m.id === "p_47_1029841");
  assert.deepEqual([vice?.name, vice?.kana, vice?.group, vice?.district], ["上原 章", "うえはら あきら", "公明党", "那覇市・南部離島"]);
  assert.deepEqual(members.filter((m) => /[（()）]|議長/.test(m.name + m.kana)), []);
});

test("#774 名簿: 表の列が入れ替わったら、会派と選挙区を取り違えずに止まる", () => {
  const swapped = html("roster").replace(/(<th[^>]*>)会派(<\/th>\s*<th[^>]*>)選挙区/, "$1選挙区$2会派");
  assert.throws(() => parseRoster(swapped), /表の見出し/);
});

test("#774 索引: 年は新しい順。会期は回の番号まで id に入れる（同じ月に臨時会が 2 つある）", () => {
  assert.deepEqual(parseIndex(html("index")).slice(0, 3), [R8, page("1032258/index.html"), page("1029805/index.html")]);
  const tally = new SessionTally();
  const sessions = parseYearPage(html("year-r7"), page("1032258/index.html"), tally);
  assert.deepEqual(sessions.map((s) => s.sessionId), ["2025-11-7", "2025-10-6", "2025-09-5", "2025-06-4", "2025-05-3", "2025-05-2", "2025-02-1"]);
  assert.equal(sessions[3].sessionLabel, "令和7年第4回(6月定例会)", "括弧が半角の会期も読む");
  assert.deepEqual([tally.taken, tally.dropped.length], [7, 0]);
});

test("#774 会期ページ: 賛否 PDF は見出しで選ぶ。議案の一覧や議案の本文は拾わない", () => {
  const names = (name: string) => parseSessionPage(html(name), R8_2).map((l) => [l.kind, l.url.split("/").pop()]);
  assert.deepEqual(names("session-r8-2"), [["知事提出議案", "0624_sanpi.pdf"], ["知事提出議案", "0713_sanpi01.pdf"], ["議員提出議案", "0713_sanpi02.pdf"]]);
  assert.deepEqual(names("session-r7-2"), [["議案等", "250509giansanpikouhyou.pdf"]], "見出しの後に空の段落がある");
  // 令和6年第2回は見出しが h4 ではなく p。請願・陳情のリンクだけ議決日を書かない
  assert.deepEqual(names("session-r6-2").map(([kind]) => kind), ["知事提出議案", "議員提出議案", "知事提出議案", "議員提出議案", "請願・陳情"]);
  assert.deepEqual(parseSessionPage(html("session-r8-2").replace("議決状況（", "準備中（"), R8_2), [], "まだ公表していない会期");
});

const pdf = (name: string): string => `https://www.pref.okinawa.lg.jp/_res/projects/default_project/_page_/001/039/367/${name}.pdf`;

/** 令和8年第2回だけに賛否 PDF がある県のサイト */
function stub(files: Record<string, string>): Fetcher {
  const pages: Record<string, string> = { [OKINAWA_ROSTER_URL]: "roster", [OKINAWA_INDEX_URL]: "index", [R8]: "year-r8", [R8_2]: "session-r8-2" };
  return {
    text: async (url) => (pages[url] ? html(pages[url]) : `<article id="content"></article>`),
    bytes: async (url) => {
      if (!files[url]) throw new Error(`HTTP 404 ${url}`);
      return bytes(files[url]);
    },
  };
}

test("#774 取得部: 読めない PDF と別の会期の PDF は、理由を残して出さない", async () => {
  const run = await runOkinawa({
    sessions: 1, fetchedAt: "2026-12-29T00:00:00Z",
    fetcher: stub({ [pdf("0713_sanpi02")]: "0713_sanpi02.pdf", [pdf("0713_sanpi01")]: "1221_sanpi_fix.pdf" }),
  });
  assert.deepEqual(run.sessions.map((s) => [s.sessionId, s.rollcalls]), [["2026-06-2", 5]]);
  assert.deepEqual(run.unreadableSources.map((u) => [u.url, u.reason]), [
    [pdf("0624_sanpi"), `HTTP 404 ${pdf("0624_sanpi")}`],
    [pdf("0713_sanpi01"), "PDF の表題「令和８年第４回議会（定例会）」が会期「令和8年第2回（6月定例会）」と食い違う"],
  ]);
  const [first] = run.rollCalls;
  assert.deepEqual([first.id, first.date, first.kind, first.result, first.counts], [
    "pref-47-2026-06-2-20260713-議員提出議案第１号", "2026-07-13", "議員提出議案", "否決", { present: 46, voting: 41, yes: 20, no: 21 },
  ]);
  const nakagawa = first.votes.find((v) => v.nameText === "中川京貴");
  assert.deepEqual([nakagawa?.memberId.startsWith("p_47_"), nakagawa?.value.mapped], [true, "投票なし"]);
});

test("#774 取得部: 読めない会期も数に入れ、任期より前の会期まで下りない", async () => {
  const asked: string[] = [];
  const site = stub({});
  const fetcher: Fetcher = { ...site, text: (url) => { asked.push(url); return site.text(url); } };
  await assert.rejects(runOkinawa({ sessions: 1, fetchedAt: "2026-12-29T00:00:00Z", fetcher }), /no roll calls/);
  assert.deepEqual(asked.filter((url) => url.endsWith("1037684.html")), [], "1 つ前の会期は開かない");
});
