import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runOita, type Fetcher } from "../src/sources/local/oita/index.ts";
import { parseRoster } from "../src/sources/local/oita/roster.ts";
import { parseIndex, parseSessionPage } from "../src/sources/local/oita/sessions.ts";
import { OITA_INDEX_URL, OITA_PAST_INDEX_URL, OITA_ROSTER_URL, resolveOitaUrl } from "../src/sources/local/oita/site.ts";

/** 県のページの本文だけを残した写し（2026-12-29 取得。画像と問い合わせ先は消してある） */
const bytes = (name: string): Buffer => readFileSync(new URL(`./fixtures/oita/${name}`, import.meta.url));
const html = (name: string): string => bytes(name).toString("utf-8");
const index = () => parseIndex(html("index.html"), html("past-index.html"));
const pdfUrl = (n: number): string => `https://www.pref.oita.jp/uploaded/attachment/${n}.pdf`;

test("大分: 名簿 42 人。会派・ふりがな・選挙区がそろい、欠員の席は数えない", () => {
  const { members, asOf } = parseRoster(html("roster.html"));
  assert.equal(asOf, "2026-04-07");
  assert.equal(members.length, 42);
  assert.equal(new Set(members.map((m) => m.id)).size, 42);
  const pick = (name: string) => { const m = members.find((x) => x.name === name)!; return [m.id, m.kana, m.group, m.district, m.profileUrl]; };
  const giin = "https://www.pref.oita.jp/site/gikai/giin-";
  assert.deepEqual(pick("𠮷村 哲彦"), ["p_44_ooita_yoshimura", "よしむら あきひこ", "公明党", "大分市", `${giin}ooita.html#yoshimura`]);
  assert.deepEqual(pick("吉村 尚久"), ["p_44_nakatsu_yoshimura", "よしむら なおひさ", "県民クラブ", "中津市", `${giin}nakatsu.html#yoshimura`]);
  assert.equal(members.filter((m) => m.district === "日田市").length, 2, "定数 3 のうち 1 は欠員");
});

test("大分: 名簿の行が欠けたら、少ない人数のまま出さずに止める", () => {
  const roster = html("roster.html");
  const gone = roster.replace("日田市（３人）", "日田市（４人）");
  assert.notEqual(gone, roster);
  assert.throws(() => parseRoster(gone), /日田市 の定数は 4 人だが 3 行/);
});

test("大分: 2 ページの一覧を新しい順に並べる。16 番目が改選後の最初の会期", () => {
  const sessions = index();
  assert.deepEqual(sessions.slice(0, 5).map((s) => s.sessionId), ["2026-teirei-4", "2026-teirei-3", "2026-teirei-2", "2026-teirei-1", "2025-teirei-4"]);
  assert.deepEqual(sessions.slice(14, 17).map((s) => s.sessionLabel), ["令和5年第2回定例会", "令和5年第1回臨時会", "令和5年第1回定例会"]);
  assert.equal(new Set(sessions.map((s) => s.sessionUrl)).size, sessions.length, "2 つの会期が同じページを指さない");
});

test("大分: 会期ページからは賛否一覧表だけを、議決日と一緒に取る", () => {
  const session = index().find((s) => s.sessionId === "2025-teirei-4")!;
  assert.deepEqual(parseSessionPage(html("session-2025-4.html"), session), [
    { url: pdfUrl(2256084), month: 11, day: 26 },
    { url: pdfUrl(2256420), month: 12, day: 3 },
    { url: pdfUrl(2256895), month: 12, day: 12 },
  ]);
  assert.throws(() => parseSessionPage(html("session-2026-4.html"), session), /見出し/);
  assert.throws(() => parseSessionPage(html("session-2025-4.html").replace("（１１月２６日分）", ""), session), /議決日が無い/);
  assert.throws(() => resolveOitaUrl("https://example.com/a.pdf", OITA_INDEX_URL), /not on/);
});

function stub(override: Record<string, Buffer> = {}): Fetcher & { fetched: string[] } {
  const pages: Record<string, Buffer> = {
    [OITA_ROSTER_URL]: bytes("roster.html"), [OITA_INDEX_URL]: bytes("index.html"), [OITA_PAST_INDEX_URL]: bytes("past-index.html"),
    [index()[0].sessionUrl]: bytes("session-2026-4.html"),
    [pdfUrl(2283350)]: bytes("2283350.pdf"),
    ...override,
  };
  const fetched: string[] = [];
  const get = async (url: string): Promise<Buffer> => {
    fetched.push(url);
    if (!pages[url]) throw new Error(`HTTP 404 ${url}`);
    return pages[url];
  };
  return { fetched, bytes: get, text: async (url) => (await get(url)).toString("utf-8") };
}

test("大分: 読めない PDF は理由を残し、同じ会期の残りの PDF は読む", async () => {
  const fetcher = stub();
  const run = await runOita({ sessions: 1, fetchedAt: "2026-12-29T00:00:00.000Z", fetcher });
  assert.equal(fetcher.fetched.length, 6, "名簿・一覧 2・会期ページ・PDF 2");
  assert.deepEqual(run.sessions.map((s) => [s.sessionId, s.rollcalls, s.unknownCells, s.pdfUrls]), [["2026-teirei-4", 20, 0, [pdfUrl(2283350)]]]);
  assert.deepEqual(run.unreadableSources, [{ url: pdfUrl(2282540), reason: `HTTP 404 ${pdfUrl(2282540)}`, sessionLabel: "令和8年第4回定例会" }]);
  assert.deepEqual(run.rollCalls.flatMap((r) => r.votes).filter((v) => v.memberId === ""), [], "12 月は全員が名簿に居る");
});

test("大分: 読める PDF が無い会期も 1 会期と数え、その分だけ古い会期へは下りない", async () => {
  const fetcher = stub({ [pdfUrl(2283350)]: Buffer.from("not a pdf") });
  await assert.rejects(runOita({ sessions: 1, fetchedAt: "2026-12-29T00:00:00.000Z", fetcher }), /no roll calls/);
  assert.ok(!fetcher.fetched.includes(index()[1].sessionUrl));
});
