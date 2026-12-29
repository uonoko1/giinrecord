import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runYamanashi, type Fetcher } from "../src/sources/local/yamanashi/index.ts";
import { parseRoster } from "../src/sources/local/yamanashi/roster.ts";
import { parseIndex, parseSessionPage } from "../src/sources/local/yamanashi/sessions.ts";
import { resolveYamanashiUrl, YAMANASHI_DISTRICT_URL, YAMANASHI_INDEX_URL, YAMANASHI_ROSTER_URL } from "../src/sources/local/yamanashi/site.ts";

/** 県のページの本文だけを残した写し（2026-12-29 取得。選挙区別の表は住所と写真を消してある） */
const bytes = (name: string): Buffer => readFileSync(new URL(`./fixtures/yamanashi/${name}`, import.meta.url));
const html = (name: string): string => bytes(name).toString("utf-8");
const ORIGIN = "https://www.pref.yamanashi.jp";

test("山梨: 名簿 35 人。会派・ふりがな・選挙区がそろう", () => {
  const { members, asOf } = parseRoster(html("kaiha.html"), html("senkyo.html"));
  assert.equal(asOf, "2026-12-14");
  assert.equal(members.length, 35);
  assert.equal(new Set(members.map((m) => m.id)).size, 35);
  assert.deepEqual(members.filter((m) => !m.kana || !m.group || !m.district), []);
  const pick = (name: string) => { const m = members.find((x) => x.name === name)!; return [m.id, m.kana, m.group, m.district]; };
  assert.deepEqual(pick("望月 勝"), ["p_19_mochiduki_masaru", "もちづき まさる", "自由民主党 政風やまなし", "西八代郡・南巨摩郡"]);
  assert.deepEqual(pick("久嶋 成美"), ["p_19_r5_giinmeibo", "くしま しげみ", "自由民主党 政風やまなし", "上野原市・北都留郡"]);
  assert.deepEqual(pick("石原 政信"), ["p_19_r3_r5giinmeibo", "いしはら まさのぶ", "自由民主党 政風やまなし", "中巨摩郡"]);
});

test("山梨: 名簿の行が欠けたら、少ない人数のまま出さずに止める", () => {
  const kaiha = html("kaiha.html");
  const gone = kaiha.replace(/<a href="[^"]*mochiduki_masaru\.html">[^<]*<\/a>/, "&nbsp;");
  assert.notEqual(gone, kaiha);
  assert.throws(() => parseRoster(gone, html("senkyo.html")), /見出しは 14 人だが 13 人/);
  assert.throws(() => parseRoster(kaiha, html("senkyo.html").replace("欠員2名", "欠員1名")), /数が合わない/);
});

test("山梨: 会期は年月の新しい順に並べ直す。18 番目が改選後の最初の会期", () => {
  const index = parseIndex(html("index.html"), YAMANASHI_INDEX_URL);
  assert.deepEqual(index.slice(0, 7).map((s) => s.sessionId), ["2026-12", "2026-09", "2026-06", "2026-02", "2026-02-rinji", "2025-12", "2025-09"]);
  assert.equal(index[17].sessionLabel, "令和5年5月臨時会");
  assert.equal(index[18].sessionLabel, "令和5年2月定例会");
});

test("山梨: 会期ページからは賛否一覧の PDF だけを取る", () => {
  const feb = parseIndex(html("index.html"), YAMANASHI_INDEX_URL).find((s) => s.sessionId === "2026-02")!;
  assert.deepEqual(parseSessionPage(html("session-r8-02.html"), feb),
    [`${ORIGIN}/documents/124451/sanpiichiran_0305_2.pdf`, `${ORIGIN}/documents/124451/sanpiichiran_0323.pdf`]);
  assert.throws(() => parseSessionPage(html("session-r8-12.html"), feb), /見出し/);
  assert.throws(() => resolveYamanashiUrl("https://example.com/a.pdf", ORIGIN), /not on/);
});

function stub(override: Record<string, Buffer> = {}): Fetcher & { fetched: string[] } {
  const index = parseIndex(html("index.html"), YAMANASHI_INDEX_URL);
  const pages: Record<string, Buffer> = {
    [YAMANASHI_ROSTER_URL]: bytes("kaiha.html"), [YAMANASHI_DISTRICT_URL]: bytes("senkyo.html"), [YAMANASHI_INDEX_URL]: bytes("index.html"),
    [index[0].sessionUrl]: bytes("session-r8-12.html"),
    [`${ORIGIN}/documents/128311/sanpiichiran_1217.pdf`]: bytes("sanpiichiran_1217.pdf"),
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

test("山梨: 名簿 2 ページ → 一覧 → 会期ページ → PDF の 5 本だけを取り、58 採決を読む", async () => {
  const fetcher = stub();
  const run = await runYamanashi({ sessions: 1, fetchedAt: "2026-12-29T00:00:00.000Z", fetcher });
  assert.equal(fetcher.fetched.length, 5);
  assert.equal(run.rollCalls.length, 58);
  assert.deepEqual(run.rollCalls.flatMap((r) => r.votes).filter((v) => v.memberId === ""), [], "12 月は全員が名簿に居る");
  assert.deepEqual(run.sessions.map((s) => [s.sessionId, s.rollcalls, s.unknownCells]), [["2026-12", 58, 0]]);
});

test("山梨: 読めない PDF は理由を残して飛ばし、その分だけ古い会期へは下りない", async () => {
  const index = parseIndex(html("index.html"), YAMANASHI_INDEX_URL);
  const fetcher = stub({
    [`${ORIGIN}/documents/128311/sanpiichiran_1217.pdf`]: Buffer.from("not a pdf"),
    [index[1].sessionUrl]: Buffer.from(html("session-r8-12.html").replaceAll("12月定例会", "9月定例会").replaceAll("128311/sanpiichiran_1217", "x/r8_09")),
    [`${ORIGIN}/documents/x/r8_09.pdf`]: bytes("sanpiichiran_0323.pdf"),
  });
  await assert.rejects(runYamanashi({ sessions: 2, fetchedAt: "2026-12-29T00:00:00.000Z", fetcher }), /no roll calls/);
  assert.ok(!fetcher.fetched.includes(index[2].sessionUrl), "3 会期目は見に行かない");
});
