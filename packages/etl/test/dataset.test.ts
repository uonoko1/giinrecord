import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import type { Nomination, Assembly, Bill, BillSessionCount, BillSummary, MemberAssemblyCount, MemberSummary, RollCall, RollCallSummary, Speech } from "@seiji-kiroku/shared";
import { buildDataset } from "../src/aggregate.ts";
import type { DatasetMeta } from "@seiji-kiroku/shared";
import { DIET_ASSEMBLY_IDS, billUnmatchedViolations, billsBySession, dietAssemblies, membersByAssembly, readSessionsOnDisk, writeDataset, validateDataset, type Dataset } from "../src/dataset.ts";
import { stableJson } from "../src/json.ts";
import { matchVotes } from "../src/match-votes.ts";
import { parseRollCall } from "../src/sources/sangiin-votes.ts";
import { parseMemberList } from "../src/sources/sangiin-members.ts";
import { parseShugiinBill } from "../src/sources/shugiin-bills.ts";
import { parseSpeechPage } from "../src/sources/kokkai-speeches.ts";
import { matchSpeeches } from "../src/match-speeches.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.htm`, import.meta.url), "utf-8");
const BASE = "https://www.sangiin.go.jp/japanese/touhyoulist/221";
const KEIKA = "https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika";
/** 実HTML（Shift_JIS）の衆院 経過ページから作る Bill。 */
const realBill = (id: string, status?: string): Bill =>
  parseShugiinBill(iconv.decode(readFileSync(new URL(`./fixtures/shugiin-keika-${id}.htm`, import.meta.url)), "Shift_JIS"), `${KEIKA}/${id}.htm`, { status });
const ROSTER = "https://www.sangiin.go.jp/japanese/joho1/kousei/giin/221/giin.htm";

/** 実在する議員（m_007006）と採決で作る group-mismatch の1行（Issue #24）。 */
const MISMATCH = { memberId: "m_007006", nameText: "テスト 太郎", voteGroup: "れいわ新選組", rosterGroup: "いのちの党", rollCallId: "221-0605-v001" };

/**
 * 実フィクスチャの発言（#242）。第221回 参院本会議の1ページ目を実データのままパースし、
 * 本番と同じ名寄せ（matchSpeeches）に通す。SPEAKER（m_003005 = 関口 昌一、議長）に 50 行紐づく。
 * 名簿 247 人のうち 222 人は 0 件のまま残るので、「speeches.json を作らない」ことも実データで検査できる。
 */
const SPEAKER = "m_003005";
function realSpeeches(members: ReturnType<typeof parseMemberList>): Speech[] {
  const page = parseSpeechPage(JSON.parse(readFileSync(new URL("./fixtures/kokkai-speech-221-p1.json", import.meta.url), "utf-8")) as unknown);
  return matchSpeeches(page.speeches, members).speeches;
}

function realDataset(): Dataset {
  const members = parseMemberList(fixture("sangiin-giin-221"), ROSTER, 221);
  const rollCalls = ["221-0605-v001", "221-0724-v001"].map((id) => matchVotes(parseRollCall(fixture(id), `${BASE}/${id}.htm`, 221), members).rollCall);
  return {
    ...buildDataset(members, rollCalls, new Map(), realSpeeches(members)),
    assemblies: dietAssemblies(221),
    rollCallDetails: rollCalls,
    bills: [realBill("1DE153E", "衆議院で閉会中審査"), realBill("1DE14D6", "成立"), realBill("1DE115E", "衆議院で閉会中審査")],
    nominations: [],
    unmatched: [],
    unmatchedBills: [{ rollCallId: "221-0724-v001", title: rollCalls[1].title, sourceUrl: rollCalls[1].sourceUrl }],
    unmatchedGroups: [{ group: "新党", memberIds: ["m_000001"], sourceUrl: ROSTER }],
    groupMismatch: [MISMATCH],
    dietSessions: [{ session: 221, convened: "2026-02-18" }, { session: 219, convened: "2025-10-21" }],
    misfiledRollCalls: [],
    meta: { fetchedAt: "2026-08-22T00:00:00.000Z", sessions: [221], sources: [{ name: "参議院 議員一覧", url: ROSTER, fetchedAt: "2026-08-22T00:00:00.000Z", house: "sangiin", kind: "roster" }] },
  };
}

const readJson = <T,>(dir: string, rel: string): T => JSON.parse(readFileSync(join(dir, rel), "utf-8")) as T;
const patch = <T,>(dir: string, rel: string, f: (v: T) => unknown) => writeFileSync(join(dir, rel), stableJson(f(readJson<T>(dir, rel))));

describe("writeDataset / validateDataset: docs/DATA_CONTRACT.md の不変条件", () => {
  let written: string;
  let dir: string;
  before(async () => {
    written = mkdtempSync(join(tmpdir(), "seiji-dataset-"));
    await writeDataset(written, realDataset());
  });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "seiji-dataset-"));
    cpSync(written, dir, { recursive: true });
  });
  after(() => rmSync(written, { recursive: true, force: true }));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });

  test("書き出した直後のデータセットは違反なし", async () => {
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("契約どおりのファイル一式を書く（キーソート・末尾改行）", () => {
    for (const rel of ["meta.json", "assemblies/index.json", "members/index.json", "members/m_007006.json", "rollcalls/index.json", "rollcalls/221/221-0605-v001.json", "bills/index.json", "bills/221/221-衆法-1.json", "bills/219/219-決算-1DE115E.json", "unmatched.json", "unmatched-bills.json", "unmatched-groups.json", "group-mismatch.json", "diet-sessions.json", "misfiled-rollcalls.json"]) {
      const text = readFileSync(join(dir, rel), "utf-8");
      assert.equal(text, stableJson(JSON.parse(text)), rel);
    }
    cleanup();
  });

  test("assemblies/index.json: 国会の2議会（diet-sangiin / diet-shugiin）を kind: national・出典付きで書く（#156）", () => {
    const list = readJson<Assembly[]>(dir, "assemblies/index.json");
    assert.deepEqual(list.map((a) => a.id), ["diet-sangiin", "diet-shugiin"]);
    assert.deepEqual(DIET_ASSEMBLY_IDS, { sangiin: "diet-sangiin", shugiin: "diet-shugiin" });
    for (const a of list) {
      assert.equal(a.kind, "national");
      assert.match(a.sourceUrl, /^https:\/\/www\.(sangiin|shugiin)\.go\.jp\//);
      assert.equal(a.prefCode, undefined);
    }
    assert.equal(list[0].name, "参議院");
    assert.equal(list[1].name, "衆議院");
    cleanup();
  });

  test("members/index.json と members/{id}.json の全員に assemblyId が付く（国会は diet-sangiin。既存項目はそのまま）", () => {
    const idx = readJson<MemberSummary[]>(dir, "members/index.json");
    assert.ok(idx.length > 0);
    for (const m of idx) assert.equal(m.assemblyId, "diet-sangiin", m.id);
    assert.equal(readJson<{ assemblyId: string }>(dir, "members/m_007006.json").assemblyId, "diet-sangiin");
    cleanup();
  });

  // #339: 出典の house / kind は議員ページの絞り込みが依存する。欠けたり不正だと
  // 絞り込みが黙って無効化される（あるいは全件落ちて出典が空になる）ので、ここで止める。
  // この検査ブロックを丸ごと消しても全テストが通る状態だった（レビュー指摘）
  test("meta.json の出典に house が無ければ違反", async () => {
    patch<DatasetMeta>(dir, "meta.json", (m) => ({ ...m, sources: m.sources.map(({ house: _h, ...rest }) => rest as never) }));
    assert.match((await validateDataset(dir)).join("\n"), /house must be sangiin\/shugiin\/both/);
    cleanup();
  });

  test("meta.json の出典に kind が無ければ違反", async () => {
    patch<DatasetMeta>(dir, "meta.json", (m) => ({ ...m, sources: m.sources.map(({ kind: _k, ...rest }) => rest as never) }));
    assert.match((await validateDataset(dir)).join("\n"), /kind must be one of/);
    cleanup();
  });

  test("meta.json の出典の house / kind が知らない値なら違反（typo・余分な空白を止める）", async () => {
    patch<DatasetMeta>(dir, "meta.json", (m) => ({ ...m, sources: m.sources.map((s) => ({ ...s, house: "sangiin " as never, kind: "bogus" as never })) }));
    const out = (await validateDataset(dir)).join("\n");
    assert.match(out, /house must be sangiin\/shugiin\/both, got sangiin /);
    assert.match(out, /kind must be one of .*got bogus/);
    cleanup();
  });

  test("meta.json の出典の house が URL と食い違えば違反（付け間違いは目で見つからない）", async () => {
    patch<DatasetMeta>(dir, "meta.json", (m) => ({
      ...m,
      sources: m.sources.map((s) => ({ ...s, house: "shugiin" as const, url: "https://www.sangiin.go.jp/japanese/joho1/kousei/giin/221/giin.htm" })),
    }));
    assert.match((await validateDataset(dir)).join("\n"), /house=shugiin but url is/);
    cleanup();
  });

  test("assemblies/index.json が無ければ違反", async () => {
    rmSync(join(dir, "assemblies/index.json"));
    assert.match((await validateDataset(dir)).join("\n"), /assemblies\/index\.json: missing/);
    cleanup();
  });

  test("assemblies/index.json の id が重複・kind が national|prefectural|municipal 以外・sourceUrl が不正なら違反", async () => {
    patch<Assembly[]>(dir, "assemblies/index.json", (list) => [...list, { ...list[0], kind: "regional" as never, sourceUrl: "http://example.com/" }]);
    const out = (await validateDataset(dir)).join("\n");
    assert.match(out, /assemblies\/index\.json.*duplicate id diet-sangiin/);
    assert.match(out, /assemblies\/index\.json.*kind.*regional/);
    assert.match(out, /assemblies\/index\.json.*sourceUrl.*example\.com/);
    cleanup();
  });

  test("prefectural / municipal の議会は prefCode が 2 桁の団体コードでなければ違反。国会は prefCode を持たない", async () => {
    patch<Assembly[]>(dir, "assemblies/index.json", (list) => [
      ...list.map((a) => (a.id === "diet-shugiin" ? { ...a, prefCode: "13" } : a)),
      { id: "pref-04", kind: "prefectural", name: "宮城県議会", sourceUrl: "https://www.pref.miyagi.jp/" },
      { id: "city-33100", kind: "municipal", name: "岡山市議会", prefCode: "033", sourceUrl: "https://www.city.okayama.jp/" },
    ]);
    const out = (await validateDataset(dir)).join("\n");
    assert.match(out, /diet-shugiin.*prefCode/);
    assert.match(out, /pref-04.*prefCode/);
    assert.match(out, /city-33100.*prefCode/);
    cleanup();
  });

  test("member の assemblyId が assemblies/index.json に無ければ違反", async () => {
    patch<MemberSummary[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, assemblyId: "pref-99" } : m)));
    patch<{ assemblyId: string }>(dir, "members/m_007006.json", (d) => ({ ...d, assemblyId: "pref-99" }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*assemblyId pref-99 not in assemblies\/index\.json/);
    cleanup();
  });

  test("国会議員の assemblyId は house と一致（sangiin → diet-sangiin）しなければ違反", async () => {
    patch<MemberSummary[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, assemblyId: "diet-shugiin" } : m)));
    patch<{ assemblyId: string }>(dir, "members/m_007006.json", (d) => ({ ...d, assemblyId: "diet-shugiin" }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*assemblyId diet-shugiin.*house sangiin/);
    cleanup();
  });

  test("index と detail の assemblyId が食い違えば違反。assemblyId を欠けば違反", async () => {
    patch<{ assemblyId?: string }>(dir, "members/m_007006.json", ({ assemblyId: _, ...d }) => d);
    assert.match((await validateDataset(dir)).join("\n"), /members\/m_007006\.json: assemblyId/);
    cleanup();
  });

  // #632: 氏名は名簿（PDF/HTML）から、かなは名簿の HTML から取る独立した2つの値。
  // 一方が静かに1文字消えると比（かな長 / 氏名長）が跳ねる。#617（大分）の実例の機序。
  test("かなに対して氏名が短すぎれば違反（氏名が1文字消えたのを、かなとの比で検出する。#632）", async () => {
    // m_007006 は「青木 愛」/「あおき あい」（比 2.5。正常範囲）。氏名から「木」が消えたと想定し「愛」1文字にする
    // → かな5文字/氏名1文字 = 5.0 になり、閾値 3.5 を超える。
    patch<MemberSummary[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, name: "愛" } : m)));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006: kana "あおき あい" is disproportionate to name "愛"/);
    cleanup();
  });

  test("かなが空の議員は、氏名が短くても違反にしない（HTML の名簿から取れていないだけで、氏名が壊れたわけではない）", async () => {
    patch<MemberSummary[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, name: "愛", kana: "" } : m)));
    assert.doesNotMatch((await validateDataset(dir)).join("\n"), /disproportionate/);
    cleanup();
  });

  test("meta.json は stableJson（キーソート・インデント1・末尾改行）で書かれる（Issue #24）", () => {
    const text = readFileSync(join(dir, "meta.json"), "utf-8");
    assert.equal(text, stableJson(realDataset().meta));
    assert.match(text, /^\{\n "fetchedAt"/);
    cleanup();
  });

  test("group-mismatch.json: 氏名だけで紐づき会派が食い違った票を永続化する（Issue #24）", () => {
    assert.deepEqual(readJson(dir, "group-mismatch.json"), [MISMATCH]);
    cleanup();
  });

  test("group-mismatch.json が無ければ違反", async () => {
    rmSync(join(dir, "group-mismatch.json"));
    assert.match((await validateDataset(dir)).join("\n"), /group-mismatch\.json: missing/);
    cleanup();
  });

  test("group-mismatch.json が配列でなければ違反", async () => {
    patch<unknown>(dir, "group-mismatch.json", () => ({}));
    assert.match((await validateDataset(dir)).join("\n"), /group-mismatch\.json: must be an array/);
    cleanup();
  });

  test("group-mismatch.json の行に memberId/nameText/voteGroup/rosterGroup/rollCallId が揃っていなければ違反", async () => {
    const { voteGroup: _, ...rest } = MISMATCH;
    patch<unknown[]>(dir, "group-mismatch.json", () => [rest]);
    assert.match((await validateDataset(dir)).join("\n"), /group-mismatch\.json\[0\]: voteGroup/);
    cleanup();
  });

  test("group-mismatch.json の memberId が members/index.json に無ければ違反", async () => {
    patch<unknown[]>(dir, "group-mismatch.json", () => [{ ...MISMATCH, memberId: "m_999999" }]);
    assert.match((await validateDataset(dir)).join("\n"), /group-mismatch\.json\[0\].*m_999999/);
    cleanup();
  });

  test("nominations.json: 首相の指名の投票も検査し、group-mismatch.json から指せる。無ければ 0 件", async () => {
    const id = "221-0218-v001";
    const nomination: Nomination = {
      id, house: "sangiin", session: 221, date: "2026-02-18", title: "内閣総理大臣の指名", total: 1, tallies: [{ ballot: "候補", count: 1 }],
      votes: [{ memberId: MISMATCH.memberId, nameText: "候補", group: "会派", ballot: "候補" }], sourceUrl: `${BASE}/${id}.pdf`,
    };
    assert.deepEqual(readJson(dir, "nominations.json"), []);
    writeFileSync(join(dir, "nominations.json"), stableJson([nomination]));
    patch<unknown[]>(dir, "group-mismatch.json", () => [{ ...MISMATCH, rollCallId: id }]);
    assert.deepEqual(await validateDataset(dir), []);
    writeFileSync(join(dir, "nominations.json"), stableJson([{ ...nomination, total: 2 }]));
    assert.match((await validateDataset(dir)).join("\n"), /nominations\.json 221-0218-v001: 投票総数 2/);
    rmSync(join(dir, "nominations.json"));
    assert.match((await validateDataset(dir)).join("\n"), /group-mismatch\.json\[0\].*221-0218-v001/);
    cleanup();
  });

  test("group-mismatch.json の rollCallId が rollcalls/index.json に無ければ違反", async () => {
    patch<unknown[]>(dir, "group-mismatch.json", () => [{ ...MISMATCH, rollCallId: "999-0101-v999" }]);
    assert.match((await validateDataset(dir)).join("\n"), /group-mismatch\.json\[0\].*999-0101-v999/);
    cleanup();
  });

  test("unmatched は回次別に分けて書く（#219）: 票は unmatched/{session}.json、回次の引けない行だけ unmatched.json", async () => {
    const rows = [
      { nameText: "阿部 正俊", group: "自由民主党", rollCallId: "142-0114-v001" },
      { nameText: "寺澤 芳男", group: "民友連", speechId: "114215254X00219980114_002", session: 221 },
    ];
    await writeDataset(dir, { ...realDataset(), unmatched: rows });
    assert.deepEqual(readJson(dir, "unmatched/142.json"), [rows[0]]);
    assert.deepEqual(readJson(dir, "unmatched.json"), [rows[1]]);
    cleanup();
  });

  test("回次別ファイル（unmatched/{session}.json）に載っている票は違反にならない（#219）", async () => {
    const rc = readJson<RollCall>(dir, "rollcalls/221/221-0605-v001.json");
    patch<RollCall>(dir, "rollcalls/221/221-0605-v001.json", (r) => ({ ...r, votes: [{ ...r.votes[0], memberId: "" }, ...r.votes.slice(1)] }));
    // unmatched.json ではなく回次別ファイルに載せる（分割後の既定の置き場所）
    writeFileSync(join(dir, "unmatched.json"), stableJson([]));
    mkdirSync(join(dir, "unmatched"), { recursive: true });
    writeFileSync(join(dir, "unmatched", "221.json"), stableJson([{ nameText: rc.votes[0].nameText, group: rc.votes[0].group, rollCallId: rc.id }]));
    // その票は timeline から消えるので、counts と timeline も合わせて更新してから検証する
    patch<{ id: string; counts: { rollcalls: number } }[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === rc.votes[0].memberId ? { ...m, counts: { ...m.counts, rollcalls: m.counts.rollcalls - 1 } } : m)));
    patch<{ timeline: { rollCallId?: string }[] }>(dir, `members/${rc.votes[0].memberId}.json`, (d) => ({ ...d, timeline: d.timeline.filter((e) => e.rollCallId !== rc.id) }));
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("unmatched-groups.json: 対応表に無い会派略称を原文のまま列挙する（Issue #36）", () => {
    assert.deepEqual(readJson(dir, "unmatched-groups.json"), [{ group: "新党", memberIds: ["m_000001"], sourceUrl: ROSTER }]);
    cleanup();
  });

  test("キーが未ソート or 末尾改行なしの JSON は違反", async () => {
    writeFileSync(join(dir, "meta.json"), JSON.stringify(readJson(dir, "meta.json")));
    assert.match((await validateDataset(dir)).join("\n"), /meta\.json.*stableJson/);
    cleanup();
  });

  /**
   * #1226: `text !== stableJson(JSON.parse(text))` だけだと、整数様キーの並びについては恒真だった
   * （`JSON.parse` も `Object.fromEntries` も整数様キーを数値昇順に並べ替えるので、両辺が同じ壊れ方を再生する）。
   * ここでは**逐語のテキスト**を置いて、キーの並びそのものを見ていることを確かめる。
   */
  test("整数様キーが数値昇順（辞書順ではない）に並んだ JSON は違反（#1226）", async () => {
    // "9" と "10": 数値昇順なら "9" が先、辞書順なら "10" が先。値は JSON として妥当なまま。
    writeFileSync(join(dir, "meta.json"), '{\n "9": 1,\n "10": 2\n}\n');
    const v = await validateDataset(dir);
    assert.ok(v.some((x) => x.includes("meta.json") && x.includes('keys out of order: "9" before "10"')), v.join("\n"));
    cleanup();
  });

  test("キーの並びの検査は data/ 相当の正常なファイルを誤検出しない（#1226）", async () => {
    // beforeEach が書いたばかりのデータセットは stableJson で書かれている＝違反 0
    assert.deepEqual((await validateDataset(dir)).filter((x) => x.includes("keys out of order")), []);
    cleanup();
  });

  test("result に得票（賛成 N・反対 N）が含まれていなければ違反（可否だけにしない）", async () => {
    patch<RollCallSummary[]>(dir, "rollcalls/index.json", (list) => list.map((s, i) => (i === 0 ? { ...s, result: "可決" } : s)));
    assert.match((await validateDataset(dir)).join("\n"), /rollcalls\/index\.json\[0\]: result/);
    cleanup();
  });

  test("result が「可決（賛成 N・反対 N）」「賛成 N・反対 N」の形なら違反ではない", async () => {
    patch<RollCallSummary[]>(dir, "rollcalls/index.json", (list) => list.map((s, i) => (i === 0 ? { ...s, result: `可決（${s.result}）` } : s)));
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("votes[].memberId が members/index.json にない id なら違反", async () => {
    patch<RollCall>(dir, "rollcalls/221/221-0605-v001.json", (rc) => ({ ...rc, votes: [{ ...rc.votes[0], memberId: "m_999999" }, ...rc.votes.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_999999/);
    cleanup();
  });

  test("memberId が空なのに unmatched.json に載っていなければ違反", async () => {
    patch<RollCall>(dir, "rollcalls/221/221-0605-v001.json", (rc) => ({ ...rc, votes: [{ ...rc.votes[0], memberId: "" }, ...rc.votes.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /unmatched/);
    cleanup();
  });

  test("memberId が空でも unmatched.json に載っていれば違反ではない", async () => {
    const rc = readJson<RollCall>(dir, "rollcalls/221/221-0605-v001.json");
    patch<RollCall>(dir, "rollcalls/221/221-0605-v001.json", (r) => ({ ...r, votes: [{ ...r.votes[0], memberId: "" }, ...r.votes.slice(1)] }));
    patch<unknown[]>(dir, "unmatched.json", () => [{ nameText: rc.votes[0].nameText, group: rc.votes[0].group, rollCallId: rc.id }]);
    // その票は timeline から消えるので、counts と timeline も合わせて更新してから検証する
    patch<{ id: string; counts: { rollcalls: number } }[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === rc.votes[0].memberId ? { ...m, counts: { ...m.counts, rollcalls: m.counts.rollcalls - 1 } } : m)));
    patch<{ timeline: { rollCallId?: string }[] }>(dir, `members/${rc.votes[0].memberId}.json`, (d) => ({ ...d, timeline: d.timeline.filter((e) => e.rollCallId !== rc.id) }));
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("Σ groups[].size !== votes.length なら違反", async () => {
    patch<RollCall>(dir, "rollcalls/221/221-0605-v001.json", (rc) => ({ ...rc, groups: [{ ...rc.groups[0], size: rc.groups[0].size + 1 }, ...rc.groups.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /groups.*size/);
    cleanup();
  });

  test("timeline が日付降順でなければ違反", async () => {
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [...d.timeline].reverse() }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline/);
    cleanup();
  });

  test("timeline の行に session が無ければ違反（#103）", async () => {
    patch<{ timeline: Record<string, unknown>[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: d.timeline.map((e, i) => (i === 0 ? { ...e, session: undefined } : e)) }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\]: session must be an integer/);
    cleanup();
  });

  test("vote 行の session が採決 id の回次と違えば違反（#103）", async () => {
    patch<{ timeline: Record<string, unknown>[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: d.timeline.map((e) => (e.kind === "vote" ? { ...e, session: 217 } : e)) }));
    assert.match((await validateDataset(dir)).join("\n"), /vote session 217 !== rollCallId 221-/);
    cleanup();
  });

  /* ---------- 閣僚等の役職（cabinetRole、#1152） ---------- */

  /**
   * **`cabinetRole` だけが `session` を持たない。**
   * 「全行が回次を持つ」（#103）の例外を 1 つ作ったので、**その穴が `cabinetRole` だけに閉じていること**を
   * ここで固定する。**他の種別の回次を消したら、今までどおり落ちなければならない。**
   */
  const CABINET_ROW = {
    kind: "cabinetRole", estimated: false, date: "2026-09-17",
    section: "閣僚等", role: "財務大臣", effectiveDateText: "令和８年９月１７日発足",
    cabinet: 105, sourceUrl: "https://www.kantei.go.jp/jp/105/meibo/index.html",
  };
  /** timeline の先頭に閣僚の行を置く（既存の行は 2026-07-24 以前なので、日付降順を壊さない）。 */
  const withCabinet = (over: Record<string, unknown> = {}) =>
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [{ ...CABINET_ROW, ...over }, ...d.timeline] }));

  test("cabinetRole 行は session を持たなくても違反にならない（大臣の任免は回次と結びつかない。#1152）", async () => {
    withCabinet();
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("cabinetRole に session を付けたら違反（一次資料に無い回次を作っている。#1152）", async () => {
    withCabinet({ session: 221 });
    assert.match((await validateDataset(dir)).join("\n"), /cabinetRole row must not have a session/);
    cleanup();
  });

  test("cabinetRole の sourceUrl は官邸の名簿ページでなければ違反（全行に一次資料。#1152）", async () => {
    withCabinet({ sourceUrl: "https://www.kantei.go.jp/jp/105/index.html" });
    assert.match((await validateDataset(dir)).join("\n"), /cabinetRole sourceUrl must be the 官邸の閣僚等名簿/);
    cleanup();
  });

  test("cabinetRole の sourceUrl のホストが官邸でなければ違反（別の出典に差し替えられていない）", async () => {
    withCabinet({ sourceUrl: "https://example.com/jp/105/meibo/index.html" });
    assert.match((await validateDataset(dir)).join("\n"), /sourceUrl host not allowed: example\.com/);
    cleanup();
  });

  test("cabinetRole の section が名簿の 3 区分でなければ違反（役職名から分類を作っていない）", async () => {
    withCabinet({ section: "大臣" });
    assert.match((await validateDataset(dir)).join("\n"), /cabinetRole section must be one of 閣僚等\/副大臣\/大臣政務官/);
    cleanup();
  });

  test("cabinetRole の role が空なら違反", async () => {
    withCabinet({ role: "" });
    assert.match((await validateDataset(dir)).join("\n"), /cabinetRole role must not be empty/);
    cleanup();
  });

  test("cabinetRole の estimated が false でなければ違反（事実の行に推定を混ぜない）", async () => {
    withCabinet({ estimated: true });
    assert.match((await validateDataset(dir)).join("\n"), /cabinetRole row must have estimated: false/);
    cleanup();
  });

  test("cabinetRole の cabinet（内閣の代）が sourceUrl の代と違えば違反（URL と値が食い違う）", async () => {
    withCabinet({ cabinet: 104 });
    assert.match((await validateDataset(dir)).join("\n"), /cabinetRole cabinet 104 !== sourceUrl/);
    cleanup();
  });

  test("cabinetRole の effectiveDateText が空なら違反（名簿の原文の日付表記を落としていない）", async () => {
    withCabinet({ effectiveDateText: "" });
    assert.match((await validateDataset(dir)).join("\n"), /cabinetRole effectiveDateText must not be empty/);
    cleanup();
  });

  test("cabinetRole に終了日の欄を付けたら違反（「いつまで」は名簿に書かれていない。#1141 / #1152）", async () => {
    for (const key of ["endDate", "untilDate", "lastDate", "toDate"]) {
      withCabinet({ [key]: "2026-10-01" });
      assert.match((await validateDataset(dir)).join("\n"), new RegExp(`cabinetRole row must not have ${key}`), key);
      patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: d.timeline.slice(1) }));
    }
    cleanup();
  });

  test("cabinetRole 以外の行の session を消したら今までどおり違反（例外が cabinetRole だけに閉じている。#103）", async () => {
    patch<{ timeline: Record<string, unknown>[] }>(dir, "members/m_007006.json", (d) => ({
      ...d, timeline: [{ ...CABINET_ROW }, ...d.timeline.map((e, i) => (i === 0 ? { ...e, session: undefined } : e))],
    }));
    assert.match((await validateDataset(dir)).join("\n"), /timeline\[1\]: session must be an integer/);
    cleanup();
  });

  /* ---------- 発言（members/{id}/speeches.json、#242） ---------- */

  test("発言は members/{id}/speeches.json に書き、timeline には speech 行を置かない（#242）", () => {
    const detail = readJson<{ timeline: { kind: string }[] }>(dir, `members/${SPEAKER}.json`);
    assert.ok(detail.timeline.every((e) => e.kind !== "speech"));
    const file = readJson<{ id: string; speeches: { kind: string; speechId: string }[] }>(dir, `members/${SPEAKER}/speeches.json`);
    assert.equal(file.id, SPEAKER);
    assert.ok(file.speeches.length > 0);
    assert.ok(file.speeches.every((e) => e.kind === "speech"));
    // stableJson で書く（キーソート・インデント1・末尾改行）
    const text = readFileSync(join(dir, "members", SPEAKER, "speeches.json"), "utf-8");
    assert.equal(text, stableJson(JSON.parse(text)));
    cleanup();
  });

  test("発言 0 件の議員は speeches.json を作らない（無い＝0 件。空ファイルを置かない。#242）", () => {
    const idx = readJson<MemberSummary[]>(dir, "members/index.json");
    const zero = idx.find((m) => m.counts.speeches === 0)!;
    assert.ok(zero, "発言 0 件の議員がフィクスチャにいること");
    assert.equal(existsSync(join(dir, "members", zero.id, "speeches.json")), false);
    cleanup();
  });

  test("同じ speechId の speech 行が1人の speeches.json に2度あれば違反（#103 レビュー: carried と取得の重複）", async () => {
    const speech = { kind: "speech", session: 221, date: "2026-06-05", speechId: "122115254X00120260605_001", meeting: "本会議 第1号", excerpt: "抜粋", chars: 3, sourceUrl: "https://kokkai.ndl.go.jp/txt/122115254X00120260605/1" };
    patch<{ id: string; speeches: Record<string, unknown>[] }>(dir, `members/${SPEAKER}/speeches.json`, (f) => ({ ...f, speeches: [speech, { ...speech }] }));
    patch<MemberSummary[]>(dir, "members/index.json", (rows) => rows.map((m) => (m.id === SPEAKER ? { ...m, counts: { ...m.counts, speeches: 2 } } : m)));
    assert.match((await validateDataset(dir)).join("\n"), new RegExp(`${SPEAKER}.*duplicate speechId 122115254X00120260605_001`));
    cleanup();
  });

  test("speeches.json の id が members/index.json の id と違えば違反（#242）", async () => {
    patch<{ id: string }>(dir, `members/${SPEAKER}/speeches.json`, (f) => ({ ...f, id: "m_000000" }));
    assert.match((await validateDataset(dir)).join("\n"), new RegExp(`members/${SPEAKER}/speeches\\.json: id`));
    cleanup();
  });

  test("speeches.json が日付降順でなければ違反（timeline と同じ不変条件。#242）", async () => {
    patch<{ speeches: { date: string }[] }>(dir, `members/${SPEAKER}/speeches.json`, (f) => ({ ...f, speeches: [...f.speeches].reverse() }));
    const out = (await validateDataset(dir)).join("\n");
    assert.match(out, new RegExp(`members/${SPEAKER}/speeches\\.json: not in descending date order`));
    cleanup();
  });

  test("speech 行の sourceUrl が会議録（kokkai.ndl.go.jp/txt/）でなければ違反（#242）", async () => {
    patch<{ speeches: { sourceUrl: string }[] }>(dir, `members/${SPEAKER}/speeches.json`, (f) => ({ ...f, speeches: f.speeches.map((e) => ({ ...e, sourceUrl: "https://www.sangiin.go.jp/x.htm" })) }));
    assert.match((await validateDataset(dir)).join("\n"), new RegExp(`members/${SPEAKER}/speeches\\.json.*sourceUrl must be the 会議録`));
    cleanup();
  });

  test("members/index.json に無い議員の speeches.json は前回実行の残骸として違反（#242）", async () => {
    mkdirSync(join(dir, "members/m_999999"), { recursive: true });
    writeFileSync(join(dir, "members/m_999999/speeches.json"), stableJson({ id: "m_999999", speeches: [] }));
    assert.match((await validateDataset(dir)).join("\n"), /members\/m_999999\/speeches\.json: not in members\/index\.json/);
    cleanup();
  });

  test("sourceUrl が衆参・NDL 以外のドメインなら違反", async () => {
    patch<{ sourceUrl: string }>(dir, "members/m_007006.json", (d) => ({ ...d, sourceUrl: "https://example.com/x" }));
    assert.match((await validateDataset(dir)).join("\n"), /example\.com/);
    cleanup();
  });

  test("sourceUrl を欠くレコードは違反", async () => {
    patch<{ sourceUrl?: string }[]>(dir, "rollcalls/index.json", (rows) => rows.map(({ sourceUrl: _, ...r }) => r));
    assert.match((await validateDataset(dir)).join("\n"), /rollcalls\/index\.json.*sourceUrl/);
    cleanup();
  });

  test("票の値が 賛成/反対/投票なし 以外（欠席・棄権の区別）なら違反", async () => {
    patch<RollCall>(dir, "rollcalls/221/221-0605-v001.json", (rc) => ({ ...rc, votes: [{ ...rc.votes[0], value: "欠席" as never }, ...rc.votes.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /欠席/);
    cleanup();
  });

  test("members/index.json の id に対応する members/{id}.json が無ければ違反", async () => {
    rmSync(join(dir, "members/m_007006.json"));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006\.json/);
    cleanup();
  });

  test("counts.speeches が speeches.json の行数と食い違えば違反（/coverage の件数が嘘にならないように。#242 / #251）", async () => {
    patch<{ id: string; counts: { speeches: number } }[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === SPEAKER ? { ...m, counts: { ...m.counts, speeches: 99 } } : m)));
    assert.match((await validateDataset(dir)).join("\n"), new RegExp(`${SPEAKER}.*counts\\.speeches`));
    cleanup();
  });

  test("counts.rollcalls が timeline の vote 数と食い違えば違反", async () => {
    patch<{ id: string; counts: { rollcalls: number } }[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, counts: { ...m.counts, rollcalls: 99 } } : m)));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*counts/);
    cleanup();
  });

  test("counts.bills が timeline の bill 数と食い違えば違反", async () => {
    patch<{ id: string; counts: { bills: number } }[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, counts: { ...m.counts, bills: 99 } } : m)));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*counts\.bills/);
    cleanup();
  });

  test("bill 行の sourceUrl が参院 議案ページ（kousei/gian/{回次}/meisai/）でなければ違反", async () => {
    const bill = (sourceUrl: string) => ({ kind: "bill", session: 221, date: "2026-07-30", billId: "221-参法-16", title: "法案", role: "提出者", sourceUrl });
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [bill(`${BASE}/221-0605-v001.htm`), ...d.timeline] }));
    patch<{ id: string; counts: { bills: number } }[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, counts: { ...m.counts, bills: 1 } } : m)));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*議案/);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [bill("https://www.sangiin.go.jp/japanese/joho1/kousei/gian/221/meisai/m221100221016.htm"), ...d.timeline.slice(1)] }));
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("bill 行の sourceUrl は衆院 経過ページ（gian/keika/）でもよい（#73。衆院議員の提出・賛同）", async () => {
    const bill = { kind: "bill", session: 221, date: "2026-07-30", billId: "221-衆法-1", title: "法案", role: "賛成者", sourceUrl: `${KEIKA}/1DE153E.htm` };
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [bill, ...d.timeline] }));
    patch<{ id: string; counts: { bills: number } }[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, counts: { ...m.counts, bills: 1 } } : m)));
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("stance 行（会派態度の推定）は estimated: true・stance は 賛成/反対・sourceUrl は衆院 経過ページ。counts には数えない", async () => {
    const stance = (extra: Record<string, unknown> = {}) => ({ kind: "stance", estimated: true, session: 221, date: "2026-07-30", billId: "221-閣法-3", title: "法案", group: "日本共産党", stance: "反対", stanceText: "多数", sourceUrl: `${KEIKA}/1DE14D6.htm`, ...extra });
    // stance 行は衆院議員（house=shugiin）にだけ付く。フィクスチャは参院名簿なので house を衆院に差し替えて検証する
    patch<{ house: string; timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, house: "shugiin", timeline: [stance(), ...d.timeline] }));
    assert.deepEqual(await validateDataset(dir), []);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [stance({ estimated: false }), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*estimated/);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [stance({ stance: "投票なし" }), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*stance/);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [stance({ sourceUrl: `${BASE}/221-0605-v001.htm` }), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*経過/);
    cleanup();
  });

  test("会派の変更の記録（groupChanges）は、順が崩れていれば違反にする", async () => {
    const change = { from: "日本共産党", to: "無所属", lastSeen: "2026-07-01", firstSeen: "2026-07-30" };
    patch<{ house: string }>(dir, "members/m_007006.json", (d) => ({ ...d, house: "shugiin", groupChanges: [change] }));
    assert.deepEqual(await validateDataset(dir), []);
    patch<{ house: string }>(dir, "members/m_007006.json", (d) => ({ ...d, groupChanges: [{ ...change, lastSeen: "2026-07-31" }] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*groupChanges/);
    cleanup();
  });

  test("stance 行は house=shugiin の議員にだけ許される（参院議員に会派態度の推定は付けない、#88）", async () => {
    const stance = { kind: "stance", estimated: true, session: 221, date: "2026-07-30", billId: "221-閣法-3", title: "法案", group: "日本共産党", stance: "反対", stanceText: "多数", sourceUrl: `${KEIKA}/1DE14D6.htm` };
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [stance, ...d.timeline] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*house=shugiin/);
    cleanup();
  });

  test("question 行（質問主意書、#106）: sourceUrl は衆院 経過ページか参院 詳細ページ。counts.questions は timeline の question 数", async () => {
    const SYUISYO = "https://www.sangiin.go.jp/japanese/joho1/kousei/syuisyo/221";
    const question = (extra: Record<string, unknown> = {}) => ({ kind: "question", session: 221, date: "2026-07-30", questionId: "221-sangiin-1", title: "質問主意書", submitterText: "テスト 太郎君", answerDate: "2026-08-05", answerUrl: `${SYUISYO}/touh/t221001.htm`, sourceUrl: `${SYUISYO}/meisai/m221001.htm`, ...extra });
    const setCounts = (questions: number) => patch<{ id: string; counts: Record<string, number> }[]>(dir, "members/index.json", (idx) => idx.map((m) => (m.id === "m_007006" ? { ...m, counts: { ...m.counts, questions } } : m)));
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [question(), ...d.timeline] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*counts\.questions/);
    setCounts(1);
    assert.deepEqual(await validateDataset(dir), []);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [question({ sourceUrl: "https://www.shugiin.go.jp/internet/itdb_shitsumon.nsf/html/shitsumon/221001.htm" }), ...d.timeline.slice(1)] }));
    assert.deepEqual(await validateDataset(dir), []);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [question({ sourceUrl: `${BASE}/221-0605-v001.htm` }), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*question sourceUrl/);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [question({ answerUrl: "https://example.com/x" }), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*answerUrl/);
    cleanup();
  });

  test("attendance 行（委員会出席の発議者、#109）: estimated は false・role は 発議者・sourceUrl は会議録（kokkai.ndl.go.jp/txt/）・参院議員だけ。counts には数えない", async () => {
    const attendance = (extra: Record<string, unknown> = {}) => ({ kind: "attendance", estimated: false, session: 221, date: "2026-07-30", meetingId: "122115007X01420260709_000", meeting: "農林水産委員会 第14号", role: "発議者", bills: [{ billId: "221-参法-11", title: "法律案" }], sourceUrl: "https://kokkai.ndl.go.jp/txt/122115007X01420260709/0", ...extra });
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [attendance(), ...d.timeline] }));
    assert.deepEqual(await validateDataset(dir), []);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [attendance({ estimated: true }), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*estimated: false/);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [attendance({ role: "提出者" }), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*role/);
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [attendance({ sourceUrl: `${BASE}/221-0605-v001.htm` }), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*attendance sourceUrl/);
    patch<{ house: string; timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, house: "shugiin", timeline: [attendance(), ...d.timeline.slice(1)] }));
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*house=sangiin/);
    cleanup();
  });

  test("committeeRole 行（委員会の役職、#244）: estimated は false・委員会名は号を含まない・meetings は 1 以上・firstDate <= lastDate・date は firstDate・sourceUrl は会議録。counts には数えない", async () => {
    const role = (extra: Record<string, unknown> = {}) => ({
      kind: "committeeRole", estimated: false, session: 221, date: "2026-07-30", committee: "内閣委員会", role: "委員長",
      meetings: 12, firstDate: "2026-07-30", lastDate: "2026-07-30", meetingId: "121714889X02520250620_000",
      sourceUrl: "https://kokkai.ndl.go.jp/txt/121714889X02520250620/0", ...extra,
    });
    patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [role(), ...d.timeline] }));
    assert.deepEqual(await validateDataset(dir), []);
    const first = (extra: Record<string, unknown>) =>
      patch<{ timeline: unknown[] }>(dir, "members/m_007006.json", (d) => ({ ...d, timeline: [role(extra), ...d.timeline.slice(1)] }));
    first({ estimated: true });
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*estimated: false/);
    // 会議名の号を落とし忘れた（「内閣委員会 第25号」のまま）ら違反。委員会名は号を含まない原文
    first({ committee: "内閣委員会 第25号" });
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*committeeRole committee/);
    first({ role: "" });
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*committeeRole role/);
    first({ meetings: 0 });
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*committeeRole meetings/);
    // 出席日を逆に入れた（期間として組み立てようとした）ら違反
    first({ firstDate: "2026-07-30", lastDate: "2026-02-10", date: "2026-07-30" });
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*firstDate .* must not be after lastDate/);
    // date は「出席した最初の会議の日」でなければならない（並びに使う日を最新の出席日にしない）
    first({ date: "2026-07-30", firstDate: "2026-02-10", lastDate: "2026-07-30" });
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*committeeRole date must equal firstDate/);
    first({ sourceUrl: `${BASE}/221-0605-v001.htm` });
    assert.match((await validateDataset(dir)).join("\n"), /m_007006.*timeline\[0\].*committeeRole sourceUrl/);
    cleanup();
  });

  test("rollcalls/index.json の行に対応する採決ファイルが無ければ違反", async () => {
    rmSync(join(dir, "rollcalls/221/221-0724-v001.json"));
    assert.match((await validateDataset(dir)).join("\n"), /221-0724-v001\.json/);
    cleanup();
  });

  test("members/index.json に載っていない members/{id}.json（前回実行の残骸）は違反", async () => {
    const d = readJson<{ id: string; sourceUrl: string }>(dir, "members/m_007006.json");
    writeFileSync(join(dir, "members/m_999999.json"), stableJson({ ...d, id: "m_999999", sourceUrl: "https://example.com/x" }));
    assert.match((await validateDataset(dir)).join("\n"), /members\/m_999999\.json.*not in members\/index\.json/);
    cleanup();
  });

  test("rollcalls/index.json に載っていない rollcalls/{session}/{id}.json（前回実行の残骸）は違反", async () => {
    const rc = readJson<RollCall>(dir, "rollcalls/221/221-0605-v001.json");
    writeFileSync(join(dir, "rollcalls/221/221-0101-v999.json"), stableJson({ ...rc, id: "221-0101-v999", votes: [{ ...rc.votes[0], memberId: "m_999999" }] }));
    assert.match((await validateDataset(dir)).join("\n"), /rollcalls\/221\/221-0101-v999\.json.*not in rollcalls\/index\.json/);
    cleanup();
  });

  test("writeDataset は前回の members/ と、今回対象の回次の rollcalls/{session}/ を消してから書く", async () => {
    writeFileSync(join(dir, "members/m_999999.json"), "{}\n");
    writeFileSync(join(dir, "rollcalls/221/221-0101-v999.json"), "{}\n");
    await writeDataset(dir, realDataset());
    assert.equal(existsSync(join(dir, "members/m_999999.json")), false);
    assert.equal(existsSync(join(dir, "rollcalls/221/221-0101-v999.json")), false);
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("writeDataset は対象外の回次の rollcalls/{session}/ を消さない（#4 レビュー指摘）", async () => {
    const ds = realDataset();
    const rc217 = { ...ds.rollCallDetails[0], id: "217-0620-v001", session: 217 };
    await writeDataset(dir, { ...ds, rollCallDetails: [rc217], rollCalls: [], meta: { ...ds.meta, sessions: [217] } });
    await writeDataset(dir, realDataset());
    assert.equal(existsSync(join(dir, "rollcalls/217/217-0620-v001.json")), true);
    assert.equal(existsSync(join(dir, "rollcalls/221/221-0605-v001.json")), true);
    cleanup();
  });

  test("採決 0 件の回次（第218回）は rollcalls/{session}/ を作らず、違反にもならない", async () => {
    const ds = realDataset();
    await writeDataset(dir, { ...ds, meta: { ...ds.meta, sessions: [218, 221] } });
    assert.equal(existsSync(join(dir, "rollcalls/218")), false);
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("bills/index.json は軽量な行（id・回次・種別・院・件名・状況・出典）で、回次降順・id 昇順", () => {
    const index = readJson<BillSummary[]>(dir, "bills/index.json");
    assert.deepEqual(index.map((b) => b.id), ["221-衆法-1", "221-閣法-3", "219-決算-1DE115E"]);
    // referredCommittees は経過ページの付託欄の原文（#1133）。「委員会」を足さず、分野に言い換えない
    assert.deepEqual(index[0], { id: "221-衆法-1", session: 221, kind: "衆法", house: "shugiin", title: "政治資金規正法の一部を改正する法律案", status: "衆議院で閉会中審査", referredCommittees: [{ house: "shugiin", committee: "政治改革に関する特別" }], sourceUrl: `${KEIKA}/1DE153E.htm` });
    cleanup();
  });

  test("bills/{提出回次}/{id}.json は Bill そのもの（会派態度は shugiinGroupStance にだけあり、rollcalls/ には無い）", () => {
    const bill = readJson<Bill>(dir, "bills/221/221-閣法-3.json");
    assert.equal(bill.shugiinGroupStance?.stanceText, "多数");
    const rc = readFileSync(join(dir, "rollcalls/221/221-0605-v001.json"), "utf-8");
    assert.doesNotMatch(rc, /shugiinGroupStance|会派態度/);
    cleanup();
  });

  test("bills/index.json の行に対応する bills/{session}/{id}.json が無ければ違反", async () => {
    rmSync(join(dir, "bills/221/221-閣法-3.json"));
    assert.match((await validateDataset(dir)).join("\n"), /bills\/221\/221-閣法-3\.json: missing/);
    cleanup();
  });

  test("まとめた id（mergedIds）が別の議案の id でもあれば違反。以前の id からどの議案か決まらない（#1644）", async () => {
    patch<Bill>(dir, "bills/221/221-閣法-3.json", (b) => ({ ...b, mergedIds: ["221-決算-1DE0001"] }));
    assert.deepEqual(await validateDataset(dir), []);
    patch<Bill>(dir, "bills/221/221-閣法-3.json", (b) => ({ ...b, mergedIds: ["221-衆法-1"] }));
    assert.match((await validateDataset(dir)).join("\n"), /mergedIds has 221-衆法-1,/);
  });

  test("bills/index.json に載っていない bills/{session}/{id}.json（前回実行の残骸）は違反", async () => {
    const b = readJson<Bill>(dir, "bills/221/221-閣法-3.json");
    writeFileSync(join(dir, "bills/221/221-閣法-99.json"), stableJson({ ...b, id: "221-閣法-99" }));
    assert.match((await validateDataset(dir)).join("\n"), /bills\/221\/221-閣法-99\.json.*not in bills\/index\.json/);
    cleanup();
  });

  test("bills の id が重複していれば違反", async () => {
    patch<BillSummary[]>(dir, "bills/index.json", (idx) => [...idx, idx[0]]);
    assert.match((await validateDataset(dir)).join("\n"), /bills\/index\.json: duplicate id 221-衆法-1/);
    cleanup();
  });

  test("bills の sourceUrl が衆参の議案ページでなければ違反、id・回次が index と食い違えば違反", async () => {
    patch<Bill>(dir, "bills/221/221-閣法-3.json", (b) => ({ ...b, sourceUrl: "https://example.com/x", session: 220 }));
    const v = (await validateDataset(dir)).join("\n");
    assert.match(v, /bills\/221\/221-閣法-3\.json: sourceUrl host not allowed/);
    assert.match(v, /bills\/221\/221-閣法-3\.json: session 220 !== 221/);
    cleanup();
  });

  test("shugiinGroupStance の unanimous は stanceText が「全会一致」のときだけ true（反対会派が空でも推論しない）", async () => {
    patch<Bill>(dir, "bills/221/221-閣法-3.json", (b) => ({ ...b, shugiinGroupStance: { stanceText: "多数", yes: ["A"], no: [], unanimous: true } }));
    assert.match((await validateDataset(dir)).join("\n"), /bills\/221\/221-閣法-3\.json: unanimous/);
    cleanup();
  });

  test("writeDataset は前回の bills/ を消してから書く", async () => {
    writeFileSync(join(dir, "bills/221/221-閣法-99.json"), "{}\n");
    await writeDataset(dir, realDataset());
    assert.equal(existsSync(join(dir, "bills/221/221-閣法-99.json")), false);
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("議案 0 件なら bills/index.json は [] で、bills/{session}/ は作らず、違反にもならない", async () => {
    await writeDataset(dir, { ...realDataset(), bills: [] });
    assert.equal(readFileSync(join(dir, "bills/index.json"), "utf-8"), "[]\n");
    assert.equal(existsSync(join(dir, "bills/221")), false);
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  /*
   * #411: /coverage は議案の house と session しか使わないのに bills/index.json 全件（gzip 55KB）を読んでいた。
   * ETL が (house, session, count) の集計を bills/by-session.json に書き、/coverage はそれだけを読む。
   * **集計が index.json から機械的に導けること**をここで固定する。期待値は billsBySession を通さず、
   * 書かれた index.json をテスト側で素朴に数えて作る（同じ関数で期待値を作ると、関数の誤りが両側に出て検出できない）。
   */
  test("bills/by-session.json: 院・回次ごとの件数を書き、bills/index.json をそのまま数えた結果と一致する（#411）", () => {
    const index = readJson<BillSummary[]>(dir, "bills/index.json");
    const expected = new Map<string, number>();
    for (const b of index) expected.set(`${b.house}\t${b.session}`, (expected.get(`${b.house}\t${b.session}`) ?? 0) + 1);
    const rows = readJson<BillSessionCount[]>(dir, "bills/by-session.json");
    assert.deepEqual(new Map(rows.map((r) => [`${r.house}\t${r.session}`, r.count])), expected);
    // 合計は index.json の行数（1 件も取りこぼさない）
    assert.equal(rows.reduce((t, r) => t + r.count, 0), index.length);
    // 実フィクスチャの内訳: 第221回 2 件（衆法-1・閣法-3）、第219回 1 件（決算）。house 昇順・回次昇順
    assert.deepEqual(rows, [
      { house: "shugiin", session: 219, count: 1 },
      { house: "shugiin", session: 221, count: 2 },
    ]);
    const text = readFileSync(join(dir, "bills/by-session.json"), "utf-8");
    assert.equal(text, stableJson(JSON.parse(text)));
    cleanup();
  });

  test("billsBySession: 院ごと・回次ごとに数え、house 昇順・回次昇順で並べる。0 件の行は作らない", () => {
    const row = (house: "sangiin" | "shugiin", session: number) => ({ house, session });
    assert.deepEqual(billsBySession([row("shugiin", 221), row("sangiin", 221), row("shugiin", 219), row("shugiin", 221), row("sangiin", 200)]), [
      { house: "sangiin", session: 200, count: 1 },
      { house: "sangiin", session: 221, count: 1 },
      { house: "shugiin", session: 219, count: 1 },
      { house: "shugiin", session: 221, count: 2 },
    ]);
    assert.deepEqual(billsBySession([]), []);
  });

  test("bills/by-session.json が無ければ違反（無いと /coverage が黙って 0 件になる。#411）", async () => {
    rmSync(join(dir, "bills/by-session.json"));
    assert.match((await validateDataset(dir)).join("\n"), /bills\/by-session\.json: missing/);
    cleanup();
  });

  test("bills/by-session.json の件数が index.json と食い違えば違反（多くても少なくても、行が欠けても余っても）", async () => {
    const original = readFileSync(join(dir, "bills/by-session.json"), "utf-8");
    const mutations: [string, (rows: BillSessionCount[]) => BillSessionCount[]][] = [
      ["件数が 1 多い", (rows) => rows.map((r) => (r.session === 221 ? { ...r, count: r.count + 1 } : r))],
      ["件数が 1 少ない", (rows) => rows.map((r) => (r.session === 221 ? { ...r, count: r.count - 1 } : r))],
      ["回次の行が欠ける", (rows) => rows.filter((r) => r.session !== 219)],
      ["無い回次の行が余る", (rows) => [...rows, { house: "shugiin", session: 220, count: 1 }]],
      ["院が違う", (rows) => rows.map((r) => (r.session === 219 ? { ...r, house: "sangiin" } : r))],
      ["並びが違う（回次降順）", (rows) => [...rows].reverse()],
    ];
    for (const [label, mutate] of mutations) {
      patch<BillSessionCount[]>(dir, "bills/by-session.json", mutate);
      assert.match((await validateDataset(dir)).join("\n"), /bills\/by-session\.json: does not match bills\/index\.json/, label);
      writeFileSync(join(dir, "bills/by-session.json"), original);
    }
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  test("議案 0 件なら bills/by-session.json も [] で、違反にならない（#411）", async () => {
    await writeDataset(dir, { ...realDataset(), bills: [] });
    assert.equal(readFileSync(join(dir, "bills/by-session.json"), "utf-8"), "[]\n");
    assert.deepEqual(await validateDataset(dir), []);
    cleanup();
  });

  /*
   * #441: /・/assemblies・/coverage は「議会ごとに何人か」しか使わないのに members/index.json 全件
   * （1,057 行・gzip 40KB）を読んでいた。ETL が (assemblyId, current, total) の集計を
   * members/by-assembly.json に書き、3 ページはそれだけを読む。
   * **集計が index.json から機械的に導けること**をここで固定する。期待値は membersByAssembly を通さず、
   * 書かれた index.json をテスト側で素朴に数えて作る（同じ関数で期待値を作ると、関数の誤りが両側に出て検出できない）。
   */
  test("members/by-assembly.json: 議会ごとの人数を書き、members/index.json をそのまま数えた結果と一致する（#441）", () => {
    const index = readJson<MemberSummary[]>(dir, "members/index.json");
    const expected = new Map<string, { current: number; total: number }>();
    for (const m of index) {
      const id = m.assemblyId ?? `diet-${m.house}`;
      const row = expected.get(id) ?? { current: 0, total: 0 };
      row.total++;
      if (m.current !== false) row.current++;
      expected.set(id, row);
    }
    const rows = readJson<MemberAssemblyCount[]>(dir, "members/by-assembly.json");
    assert.deepEqual(new Map(rows.map((r) => [r.assemblyId, { current: r.current, total: r.total }])), expected);
    // total の合計は index.json の行数（1 人も取りこぼさない）
    assert.equal(rows.reduce((t, r) => t + r.total, 0), index.length);
    // 実フィクスチャ（参院 第221回 名簿 247 人。元職なし）
    assert.deepEqual(rows, [{ assemblyId: "diet-sangiin", current: 247, total: 247 }]);
    const text = readFileSync(join(dir, "members/by-assembly.json"), "utf-8");
    assert.equal(text, stableJson(JSON.parse(text)));
    cleanup();
  });

  test("membersByAssembly: 議会ごとに数え、current は current !== false・total は全行。assemblyId 昇順で、0 人の行は作らない（#441）", () => {
    const m = (assemblyId: string, current?: boolean) => ({ assemblyId, house: "sangiin", ...(current === undefined ? {} : { current }) });
    assert.deepEqual(
      membersByAssembly([m("pref-04"), m("diet-sangiin"), m("diet-sangiin", false), m("diet-shugiin", true), m("pref-04", false), m("diet-sangiin", true)]),
      [
        { assemblyId: "diet-sangiin", current: 2, total: 3 },
        { assemblyId: "diet-shugiin", current: 1, total: 1 },
        { assemblyId: "pref-04", current: 1, total: 2 },
      ],
    );
    assert.deepEqual(membersByAssembly([]), []);
    // assemblyId が無い古い行は diet-{house}（Web の memberAssemblyId と同じ規則）
    assert.deepEqual(membersByAssembly([{ house: "shugiin" }]), [{ assemblyId: "diet-shugiin", current: 1, total: 1 }]);
  });

  test("members/by-assembly.json が無ければ違反（無いと /・/assemblies・/coverage が黙って 0 名になる。#441）", async () => {
    rmSync(join(dir, "members/by-assembly.json"));
    assert.match((await validateDataset(dir)).join("\n"), /members\/by-assembly\.json: missing/);
    cleanup();
  });

  test("members/by-assembly.json の人数が index.json と食い違えば違反（合計が変わらない議会間の入れ替えも。#441/#435）", async () => {
    // 議会が 1 つだけのフィクスチャでは「入れ替え」が作れないので、地方議会の行を足した index.json で試す。
    // 地方の行は house を持たない（LocalMember）ので、集計側の diet-{house} 補完には落ちない
    const original = readJson<MemberSummary[]>(dir, "members/index.json");
    const local = (id: string, assemblyId: string, current: boolean) => ({
      id, assemblyId, name: `テスト ${id}`, kana: "てすと", group: "会派", district: "選挙区",
      profileUrl: "https://www.pref.miyagi.jp/x.html", current, asOf: "2026-01-01",
      sourceUrl: "https://www.pref.miyagi.jp/x.html", counts: { rollcalls: 0 },
    });
    // pref-04 に 3 人（うち現職 2）、pref-24 に 1 人（現職 1）
    const withLocal = [...original, local("p_04_a", "pref-04", true), local("p_04_b", "pref-04", true), local("p_04_c", "pref-04", false), local("p_24_a", "pref-24", true)];
    writeFileSync(join(dir, "members/index.json"), stableJson(withLocal));
    writeFileSync(join(dir, "members/by-assembly.json"), stableJson(membersByAssembly(withLocal)));
    const baseline = readFileSync(join(dir, "members/by-assembly.json"), "utf-8");
    // 地方の行は assemblies/index.json と members/{id}.json を持たないので、そちら由来の違反は出る。
    // ここで見たいのは by-assembly の検査なので、その1行が出るか出ないかだけを見る
    const MSG = /members\/by-assembly\.json: does not match members\/index\.json/;
    assert.doesNotMatch((await validateDataset(dir)).join("\n"), MSG, "食い違いが無いときは出ない");

    const mutations: [string, (rows: MemberAssemblyCount[]) => MemberAssemblyCount[]][] = [
      ["current が 1 多い", (rows) => rows.map((r) => (r.assemblyId === "pref-04" ? { ...r, current: r.current + 1 } : r))],
      ["current が 1 少ない", (rows) => rows.map((r) => (r.assemblyId === "pref-04" ? { ...r, current: r.current - 1 } : r))],
      ["total が 1 多い", (rows) => rows.map((r) => (r.assemblyId === "pref-04" ? { ...r, total: r.total + 1 } : r))],
      ["total が 1 少ない", (rows) => rows.map((r) => (r.assemblyId === "pref-04" ? { ...r, total: r.total - 1 } : r))],
      ["議会の行が欠ける", (rows) => rows.filter((r) => r.assemblyId !== "pref-24")],
      ["無い議会の行が余る", (rows) => [...rows, { assemblyId: "pref-99" as MemberAssemblyCount["assemblyId"], current: 1, total: 1 }]],
      // #435 と同じ穴（合計は変わらないのに中身が入れ替わる）を作らない
      ["議会間で人数を入れ替える（合計不変）", (rows) => rows.map((r) => (r.assemblyId === "pref-04" ? { ...r, current: 1, total: 1 } : r.assemblyId === "pref-24" ? { ...r, current: 2, total: 3 } : r))],
      ["current と total を入れ替える（合計不変）", (rows) => rows.map((r) => (r.assemblyId === "pref-04" ? { ...r, current: r.total, total: r.current } : r))],
      ["並びが違う（assemblyId 降順）", (rows) => [...rows].reverse()],
      ["空", () => []],
    ];
    for (const [label, mutate] of mutations) {
      patch<MemberAssemblyCount[]>(dir, "members/by-assembly.json", mutate);
      assert.match((await validateDataset(dir)).join("\n"), MSG, label);
      writeFileSync(join(dir, "members/by-assembly.json"), baseline);
    }
    cleanup();
  });

  test("readSessionsOnDisk は meta.json の sessions を返し、無ければ空", async () => {
    assert.deepEqual(await readSessionsOnDisk(dir), [221]);
    rmSync(join(dir, "meta.json"));
    assert.deepEqual(await readSessionsOnDisk(dir), []);
    cleanup();
  });

  test("meta.json が無ければ違反", async () => {
    rmSync(join(dir, "meta.json"));
    assert.match((await validateDataset(dir)).join("\n"), /meta\.json/);
    cleanup();
  });
});

/**
 * 衆院 議案の提出者・賛成者の未突合（#1229）。
 *
 * **票にはこの検査が在り、議案には無かった。** `unmatchedKeys` が 1 本の Set で
 * `"rollCallId" in u ? ... : ""` と書かれていたため、`rollCallId` を持たない行は
 * **すべて空文字 `""` に畳まれて鍵にならなかった**。
 *
 * **fixture は実物から採る。** 実 HTML（Shift_JIS）の衆院 経過ページ `1DE153E` = **221-衆法-1**
 * （提出者 5 名・賛成者 69 名）を使う。**実 `data/` の不足の形そのもの**である
 * （221-衆法-26 は賛成者 153 名中 152 名、221-衆法-27 は 59 名中 58 名が紐づき、残り 1 名が unmatched）。
 *
 * **参法の発議者はここでは検査しない。** 理由は `billUnmatchedViolations` の docblock に実測つきで在る
 * （`data/bills/` は carried の回次も保持するが `matchBills` は `targets` ぶんしか見ないので、
 * 「氏名が在るのに unmatched に無い」は正常に起こる。既定の run で 189 件誤検出した）。
 */
describe("billUnmatchedViolations: 衆院 議案の提出者・賛成者が unmatched に載っていない状態を捕まえる（#1229）", () => {
  const SHUGIIN = realBill("1DE153E");      // 221-衆法-1
  const rel = (b: Bill) => `bills/${b.session}/${b.id}.json`;
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `m_00700${i % 7}`) as never;
  const none = new Set<string>();

  test("fixture は実物の形をしている（これが崩れたら以下の検査は空回りする）", () => {
    assert.equal(SHUGIIN.id, "221-衆法-1");
    assert.equal(SHUGIIN.submitterNames?.length, 5);
    assert.equal(SHUGIIN.supporterNames?.length, 69);
    assert.equal(SHUGIIN.submitters, undefined);
    assert.equal(SHUGIIN.supporters, undefined);
  });

  test("名寄せが走ったのに紐づかなかった賛成者が unmatched に無ければ違反", () => {
    const b: Bill = { ...SHUGIIN, submitters: ids(5), supporters: ids(68) };
    const v = billUnmatchedViolations(rel(b), b, none);
    assert.equal(v.length, 1, v.join("\n"));
    assert.match(v[0], /1 of 69 supporterNames are not linked \(supporters has 68\) but only 0 are listed/);
  });

  test("紐づかなかった賛成者が unmatched に載っていれば違反ではない", () => {
    const b: Bill = { ...SHUGIIN, submitters: ids(5), supporters: ids(68) };
    const name = (b.supporterNames ?? [])[68];
    assert.deepEqual(billUnmatchedViolations(rel(b), b, new Set([`${b.id}\t${name}`])), []);
  });

  test("不足が 2 人なら 1 人載せただけでは足りない（数で突き合わせている）", () => {
    const b: Bill = { ...SHUGIIN, submitters: ids(5), supporters: ids(67) };
    const names = b.supporterNames ?? [];
    const one = billUnmatchedViolations(rel(b), b, new Set([`${b.id}\t${names[67]}`]));
    assert.equal(one.length, 1, one.join("\n"));
    assert.match(one[0], /2 of 69 supporterNames are not linked \(supporters has 67\) but only 1 are listed/);
    assert.deepEqual(billUnmatchedViolations(rel(b), b, new Set([`${b.id}\t${names[67]}`, `${b.id}\t${names[68]}`])), []);
  });

  test("提出者の側も見る（賛成者だけ数えて提出者を見逃さない）", () => {
    const b: Bill = { ...SHUGIIN, submitters: ids(4), supporters: ids(69) };
    const v = billUnmatchedViolations(rel(b), b, none);
    assert.equal(v.length, 1, v.join("\n"));
    assert.match(v[0], /1 of 5 submitterNames are not linked \(submitters has 4\)/);
  });

  test("名寄せを試みていない議案（submitters / supporters が両方無い）は対象外——名簿が覆わない回次の氏名を確認表に流さない", () => {
    assert.ok((SHUGIIN.submitterNames?.length ?? 0) > 0);
    assert.deepEqual(billUnmatchedViolations(rel(SHUGIIN), SHUGIIN, none), []);
  });

  test("提出者だけ紐づき 賛成者欄が空（実 data に 10 件ある形）は違反にしない", () => {
    const b: Bill = { ...SHUGIIN, submitterNames: ["国土交通委員長"], submitters: ids(1), supporterNames: [], supporters: undefined };
    assert.deepEqual(billUnmatchedViolations(rel(b), b, none), []);
  });

  test("鍵は種類ごとに分かれている: 票の形の鍵を議案の鍵として使えない（空文字に畳まない）", () => {
    // かつての 1 本の Set では `billId` の行が `""` に畳まれ、**鍵の空間が混ざっていた**
    const b: Bill = { ...SHUGIIN, submitters: ids(5), supporters: ids(68) };
    const name = (b.supporterNames ?? [])[68];
    const voteShaped = new Set([`221-0605-v001\t${name}`, "", `\t${name}`]);
    assert.equal(billUnmatchedViolations(rel(b), b, voteShaped).length, 1);
  });
});

/**
 * 上の純粋関数が `validateDataset` から実際に呼ばれ、**鍵が配線されている**こと（#1229）。
 * **関数が正しいだけでは `data/` は守られない**——呼ばれていなければ CI は緑のままになる。
 * ここは `writeDataset` + `validateDataset` の往復なので重い。**配線の数だけ置く（2 本）。**
 */
describe("validateDataset は衆院 議案の未突合の検査を実際に呼ぶ（#1229）", () => {
  let dir: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "seiji-unmatched-bill-"));
    await writeDataset(dir, realDataset());
  });
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  const linked = (n: number) => readJson<MemberSummary[]>(dir, "members/index.json").slice(0, n).map((m) => m.id) as never;

  test("紐づかなかった賛成者が unmatched に無い data/ は違反になる", async () => {
    patch<Bill>(dir, "bills/221/221-衆法-1.json", (x) => ({ ...x, submitters: linked(5), supporters: linked(68) }));
    const v = (await validateDataset(dir)).filter((x) => x.includes("#1229"));
    assert.equal(v.length, 1, v.join("\n"));
    assert.match(v[0], /bills\/221\/221-衆法-1\.json: 1 of 69 supporterNames are not linked/);
    cleanup();
  });

  test("氏名の鍵は billId まで含み、unmatched/{session}.json も読む（#219 の分割ファイル）", async () => {
    // **変異（`${u.billId}\t${u.nameText}` → `${u.nameText}`）は、純粋関数の検査だけでは 1 件も落ちない**
    // （鍵を直接渡していて構築側が通らない）。この検査が構築側を見る。
    const names = realBill("1DE153E").supporterNames ?? [];
    patch<Bill>(dir, "bills/221/221-衆法-1.json", (x) => ({ ...x, submitters: linked(5), supporters: linked(68) }));
    const row = { kind: "bill" as const, nameText: names[68], group: "" };
    mkdirSync(join(dir, "unmatched"), { recursive: true });
    // 氏名は合っているが billId が別の議案 → 不足は埋まらない
    writeFileSync(join(dir, "unmatched", "221.json"), stableJson([{ ...row, billId: "221-衆法-2" }]));
    const wrong = (await validateDataset(dir)).filter((x) => x.includes("#1229"));
    assert.equal(wrong.length, 1, wrong.join("\n"));
    // 正しい billId で、分割ファイル側に載せれば埋まる
    writeFileSync(join(dir, "unmatched", "221.json"), stableJson([{ ...row, billId: "221-衆法-1" }]));
    assert.deepEqual((await validateDataset(dir)).filter((x) => x.includes("#1229")), []);
    cleanup();
  });
});
