import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CabinetRoleEntry, Member, MemberDetail, MemberSummary } from "@seiji-kiroku/shared";
import { buildDataset } from "../src/aggregate.ts";
import { dietAssemblies, validateDataset, writeDataset } from "../src/dataset.ts";
import { assertPastTally, matchPastCabinets, pastCabinetRoles, type CabinetHistory, type PastRoleRow } from "../src/match-past-cabinets.ts";
import { parsePastCabinetPage, pastRoleDate, pastRoleViolations, type PastCabinetTerm } from "../src/sources/kantei-past-cabinets.ts";
import { mentionsPost, parseSangiinProfile, parseShugiinProfile, wasSeated, type MemberProfile } from "../src/sources/member-profiles.ts";

const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}-20261229.html`, import.meta.url), "utf8");
const DATA = new URL("../../../data/", import.meta.url);
const readData = <T>(rel: string): T => JSON.parse(readFileSync(new URL(rel, DATA), "utf8")) as T;

const page = (cabinet: number): PastCabinetTerm[] => parsePastCabinetPage(fixture(`kantei-rekidai-${String(cabinet).padStart(3, "0")}`), cabinet);
/** 最後の内閣は現職の名簿が覆うので数えるだけになる。検査したい内閣の後ろに置く。 */
const current: PastCabinetTerm = { cabinet: 999, name: "現職", startText: "令和8年9月17日発足", sourceUrl: "", lists: [] };
const term = (over: Partial<PastCabinetTerm>, name: string, role: string, kana?: string): PastCabinetTerm => ({
  cabinet: 100, name: "試験内閣", startText: "令和3年10月4日発足", sourceUrl: "https://www.kantei.go.jp/jp/rekidainaikaku/100.html",
  lists: [{ kind: "副大臣", posts: [{ roles: [role], name, ...(kana ? { kana } : {}) }] }], ...over,
});

const member = (id: string, name: string, kana: string): Member =>
  ({ id, name, kana, house: id.startsWith("m_") ? "sangiin" : "shugiin", terms: [], sourceUrl: "" });
const ONIKI_SHU = member("h_0faae804b4", "鬼木 誠", "おにき まこと");
const ONIKI_SAN = member("m_022009", "鬼木 誠", "おにき まこと");
const SUZUKI = member("h_4f6de87a9a", "鈴木 俊一", "すずき しゅんいち");
const AOYAMA_SHU = member("h_9aeb820ec0", "青山 繁晴", "あおやま しげはる");
const AOYAMA_SAN = member("m_016002", "青山 繁晴", "あおやま しげはる");
const ROSTER = [ONIKI_SAN, ONIKI_SHU, SUZUKI, AOYAMA_SAN, AOYAMA_SHU];

const PROFILES = new Map<string, MemberProfile>([
  [ONIKI_SHU.id, parseShugiinProfile(fixture("shugiin-profile-oniki"), "https://www.shugiin.go.jp/103")],
  [ONIKI_SAN.id, parseSangiinProfile(fixture("sangiin-profile-oniki"), "https://www.sangiin.go.jp/7022009")],
  [SUZUKI.id, parseShugiinProfile(fixture("shugiin-profile-suzuki-shunichi"), "https://www.shugiin.go.jp/213")],
  // 青山 繁晴 の参院側のプロフィールは 404 なので無い。
  [AOYAMA_SHU.id, parseShugiinProfile(fixture("shugiin-profile-aoyama"), "https://www.shugiin.go.jp/004")],
]);
const match = (terms: PastCabinetTerm[], profiles = PROFILES) => matchPastCabinets([...terms, current], ROSTER, profiles);

describe("歴代内閣のページを読む（#1141）", () => {
  test("改造ごとに内閣を分け、発足日・「現在」の日・ふりがなを原文で持つ", () => {
    const [t] = page(100);
    assert.equal(t.name, "第1次岸田内閣");
    assert.equal(t.startText, "令和3年10月4日発足");
    assert.equal(t.asOfText, "令和3年11月4日現在");
    const vice = t.lists.find((l) => l.kind === "副大臣")!.posts.find((p) => p.name === "鬼木 誠");
    assert.deepEqual(vice, { roles: ["防衛副大臣", "兼内閣府副大臣"], name: "鬼木 誠", kana: "おにき まこと" });
    assert.deepEqual(page(95).map((x) => x.name), ["野田内閣", "野田内閣 第1次改造内閣", "野田内閣 第2次改造内閣", "野田内閣 第3次改造内閣"]);
  });

  test("本人の在任期間は役職名と分け、備考の記号は氏名に含めない", () => {
    const posts = page(57).flatMap((t) => t.lists[0].posts);
    assert.deepEqual(posts.find((p) => p.name === "鈴木 俊一"), { roles: ["内閣官房副長官"], periodText: "昭和33年6月14日～昭和34年6月9日", name: "鈴木 俊一" });
    assert.ok(posts.some((p) => p.name === "益谷 秀次"), "「※益谷 秀次」の記号が残っている");
    assert.ok(posts.every((p) => !/[※＊*（(]/.test(p.name ?? "")));
  });

  test("「副大臣が 0 人」と「副大臣の名簿が無い」を区別する", () => {
    assert.deepEqual(page(95)[0].lists.map((l) => l.kind), ["閣僚等"]);
    const empty = term({ lists: [{ kind: "閣僚等", posts: [] }, { kind: "副大臣", posts: [] }] }, "", "");
    const [noList, zero] = match([page(95)[0], empty]).cabinets;
    assert.equal(noList.listed.副大臣, null, "名簿が無い");
    assert.equal(zero.listed.副大臣, 0, "名簿は在るが 0 人");
  });

  test("知らない名簿・空の閣僚名簿・URL と違う代は例外（黙って 0 件にしない）", () => {
    const html = fixture("kantei-rekidai-100");
    assert.throws(() => parsePastCabinetPage(html.replaceAll("副大臣名簿", "副大臣一覧"), 100), /知らない名簿/);
    assert.throws(() => parsePastCabinetPage(html.replaceAll('scope="row"', ""), 100), /閣僚名簿が空/);
    assert.throws(() => parsePastCabinetPage(html, 101), /第N代/);
  });
});

describe("日付は名簿に書いてあるものだけ", () => {
  const base = { startText: "平成24年12月26日発足", asOfText: "平成26年8月18日現在" };
  test("途中で交代した人を発足日に就任したことにしない（日付が無ければ「現在」の日を使う）", () => {
    assert.equal(pastRoleDate(base), "2014-08-18");
    assert.equal(pastRoleDate({ startText: base.startText }), "2012-12-26");
    assert.equal(pastRoleDate({ ...base, periodText: "令和４年８月１０日～令和４年１１月１１日" }), "2022-08-10");
  });

  test("出典に無い日付の行・別の代のページを指す行は契約違反になる", () => {
    const row: CabinetRoleEntry = {
      kind: "cabinetRole", estimated: false, date: "2014-08-18", section: "副大臣", role: "総務副大臣", effectiveDateText: base.startText,
      cabinet: 96, sourceUrl: "https://www.kantei.go.jp/jp/rekidainaikaku/096.html", past: { cabinetName: "第2次安倍内閣", asOfText: base.asOfText },
    };
    assert.deepEqual(pastRoleViolations(row), []);
    assert.match(pastRoleViolations({ ...row, date: "2014-09-02" }).join(), /is not the date written/);
    assert.match(pastRoleViolations({ ...row, cabinet: 97 }).join(), /of cabinet 97/);
    assert.match(pastRoleViolations({ ...row, sourceUrl: "https://www.kantei.go.jp/jp/96/meibo/index.html" }).join(), /must be rekidainaikaku/);
  });
});

describe("いまの議員に結びつける規則", () => {
  test("鬼木 誠: 同姓同名・同じふりがなの 2 人のうち、衆院の本人だけに付く", () => {
    const { resolved, unresolved } = match(page(100));
    assert.deepEqual(resolved.filter((r) => r.name === "鬼木 誠").map((r) => r.memberId), [ONIKI_SHU.id]);
    assert.equal(unresolved.filter((r) => r.name === "鬼木 誠").length, 0);
  });

  test("鬼木 誠: 衆院の本人のプロフィールが無ければ、残った別人に付けずに unresolved", () => {
    const { resolved, unresolved } = match(page(100), new Map([...PROFILES].filter(([id]) => id !== ONIKI_SHU.id)));
    assert.equal(resolved.filter((r) => r.name === "鬼木 誠").length, 0);
    assert.deepEqual(unresolved.find((r) => r.name === "鬼木 誠")!.candidates, [
      { memberId: ONIKI_SAN.id, reason: "not-seated" }, { memberId: ONIKI_SHU.id, reason: "no-profile" },
    ]);
  });

  test("鈴木 俊一: 氏名が名簿で 1 人でも、昭和33年の別人は付かない", () => {
    const { resolved, unresolved } = match([page(57)[0]]);
    assert.equal(resolved.length, 0);
    assert.deepEqual(unresolved.map((r) => [r.name, r.candidates]), [["鈴木 俊一", [{ memberId: SUZUKI.id, reason: "not-seated" }]]]);
  });

  test("院を移った同じ人（青山 繁晴）は、参院にいた頃の役職も本人のページに 1 回だけ付く", () => {
    const { resolved, unresolved } = match([term({ startText: "令和7年10月21日発足" }, "青山 繁晴", "環境副大臣", "あおやま しげはる")]);
    assert.deepEqual(resolved.map((r) => r.memberId), [AOYAMA_SHU.id]);
    assert.equal(unresolved.length, 0);
  });

  test("ふりがなが違う・略歴に役職が無い・2 人とも確かめられた行は unresolved", () => {
    const oniki = { kana: "おにき まこと", role: "防衛副大臣" };
    const reasons = (t: PastCabinetTerm, profiles = PROFILES) => match([t], profiles).unresolved.flatMap((u) => u.candidates.map((c) => c.reason));
    assert.deepEqual(reasons(term({}, "鈴木 俊一", "財務大臣", "すずき としかず")), ["kana-mismatch"]);
    assert.deepEqual(reasons(term({}, "鈴木 俊一", "法務副大臣", "すずき しゅんいち")), ["post-not-in-profile"]);
    const both = new Map(PROFILES).set(ONIKI_SAN.id, PROFILES.get(ONIKI_SHU.id)!);
    assert.deepEqual(reasons(term({}, "鬼木 誠", oniki.role, oniki.kana), both), ["also-confirmed", "also-confirmed"]);
  });

  test("氏名が画像で読めない行は、ふりがなだけで結びつけずに unresolved", () => {
    const lists: PastCabinetTerm["lists"] = [{ kind: "副大臣", posts: [{ roles: ["防衛副大臣"], kana: "おにき まこと" }] }];
    const { resolved, unresolved } = match([term({ lists }, "", "")]);
    assert.equal(resolved.length, 0);
    assert.deepEqual(unresolved[0].candidates, []);
  });

  test("略歴の役職名は、名前の続く別の職や野党の「次の内閣」に当てない", () => {
    const p = (text: string): MemberProfile => ({ sourceUrl: "", seated: [], text });
    assert.equal(mentionsPost(p("○財務大臣政務官○"), ["財務大臣"]), false);
    assert.equal(mentionsPost(p("○環境大臣秘書官、党環境部会長○"), ["環境大臣"]), false);
    assert.equal(mentionsPost(p("○民主党次の内閣総務大臣、党幹事長○"), ["総務大臣"]), false);
    assert.equal(mentionsPost(p("○財務大臣政務官、財務大臣○"), ["財務大臣"]), true);
    assert.equal(mentionsPost(p("○環境政務官○"), ["兼環境大臣政務官"]), true);
  });

  test("在職は当選回から決める。始まりの日が分からない補欠・繰上当選は在職と数えない", () => {
    const shu = parseShugiinProfile('<div id="contents">選出○当選二回（48繰49）</div>', "");
    assert.equal(wasSeated(shu, "2019-09-11"), false);
    assert.equal(wasSeated(shu, "2021-11-10"), true);
    assert.equal(wasSeated(PROFILES.get(ONIKI_SAN.id)!, "2021-10-04"), false, "参院の鬼木 誠 は令和4年が初当選");
    assert.equal(wasSeated(PROFILES.get(ONIKI_SAN.id)!, "2024-10-01"), true);
  });
});

describe("内訳", () => {
  test("合計が合わなければ例外", () => {
    const ok = { total: 6, resolved: 1, unresolved: 2, notOnRoster: 1, outOfScope: 1, current: 1 };
    assert.doesNotThrow(() => assertPastTally(ok));
    assert.throws(() => assertPastTally({ ...ok, unresolved: 1 }), /tally mismatch/);
  });

  test("ページの行が 1 つも漏れずにどれかへ数えられる", () => {
    const terms = [...page(57), ...page(95), ...page(100)];
    const rows = terms.flatMap((t) => t.lists).reduce((n, l) => n + l.posts.length, 0);
    const { tally } = matchPastCabinets(terms, ROSTER, PROFILES);
    assert.equal(tally.total, rows);
    assert.equal(tally.current, terms.at(-1)!.lists.reduce((n, l) => n + l.posts.length, 0));
  });
});

describe("data/cabinets/history.json（実物）", () => {
  const history = readData<CabinetHistory>("cabinets/history.json");
  const keyOf = (r: PastRoleRow) => `${r.cabinet}|${r.cabinetName}|${r.section}|${r.name ?? r.kana}|${r.roles.join()}|${r.periodText ?? ""}`;

  test("第1代から欠けずに読めていて、内訳の合計が載っていた人数と一致する", () => {
    const { tally, cabinets } = history;
    const numbers = [...new Set(cabinets.map((c) => c.cabinet))];
    assert.deepEqual(numbers, numbers.map((_, i) => i + 1));
    assert.ok(numbers.length >= 105);
    assertPastTally(tally);
    assert.equal(cabinets.flatMap((c) => Object.values(c.listed)).reduce<number>((n, x) => n + (x ?? 0), 0), tally.total);
    assert.equal(history.resolved.length, tally.resolved);
    assert.equal(history.unresolved.length, tally.unresolved);
  });

  test("副大臣・大臣政務官は第95代まで「載っていない」、第96代から載っている", () => {
    for (const c of history.cabinets) {
      for (const kind of ["副大臣", "大臣政務官"] as const) {
        assert.equal(c.listed[kind] === null, c.cabinet <= 95, `第${c.cabinet}代 ${kind}`);
      }
    }
  });

  test("鬼木 誠 の 5 件はすべて衆院の本人に付き、参院の別人には 1 件も付かない", () => {
    const rows = history.resolved.filter((r) => r.name === "鬼木 誠");
    assert.deepEqual(rows.map((r) => [r.cabinet, r.memberId]), [97, 100, 101, 101, 102].map((n) => [n, ONIKI_SHU.id]));
    assert.equal(history.resolved.filter((r) => r.memberId === ONIKI_SAN.id).length, 0);
  });

  test("書き出した data/ は違反 0 件。名簿に書かれていない日付の行は validateDataset が止める", async () => {
    const oniki = readData<Member>(`members/${ONIKI_SHU.id}.json`);
    const roles = pastCabinetRoles(history, [oniki]);
    const violations = async (rows: typeof roles): Promise<string[]> => {
      const dir = await mkdtemp(join(tmpdir(), "past-cabinets-"));
      try {
        await writeDataset(dir, {
          ...buildDataset([oniki], [], new Map(), [], [], [], [], [], [], [], rows),
          assemblies: dietAssemblies(221), rollCallDetails: [], bills: [], unmatched: [], unmatchedBills: [], unmatchedGroups: [], groupMismatch: [], dietSessions: [], misfiledRollCalls: [], nominations: [],
          meta: { fetchedAt: history.fetchedAt, sessions: [221], sources: [] },
        } as never);
        return await validateDataset(dir);
      } finally { await rm(dir, { recursive: true }); }
    };
    assert.equal(roles.length, 9, "5 件の行を兼任ごとに分けた数");
    assert.deepEqual(await violations(roles), []);
    const moved = await violations(roles.map((r, i) => (i === 0 ? { ...r, effectiveDate: "2020-01-01" } : r)));
    assert.equal(moved.length, 1);
    assert.match(moved[0], /is not the date written/);
  });

  test("日次の ETL は歴代のページを取りに行かず、書かれたファイルを読んで buildDataset に渡す", () => {
    const cli = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
    assert.doesNotMatch(cli, /fetchPastCabinets|cabinet-history-cli/);
    assert.match(cli, /await readCabinetHistory\(DATA\)[\s\S]*cabinetRoles\.push\(\.\.\.past\)[\s\S]*buildDataset\([^;]*cabinetRoles\)/);
  });

  test("unresolved の行は議員ページに出ない", () => {
    const members = readData<MemberSummary[]>("members/index.json").filter((m) => m.house).map((m) => readData<Member>(`members/${m.id}.json`));
    const roles = pastCabinetRoles(history, members);
    const built = buildDataset(members, [], new Map(), [], [], [], [], [], [], [], roles).details;
    const shown = built.flatMap((d: MemberDetail) => d.timeline).filter((e): e is CabinetRoleEntry => e.kind === "cabinetRole");
    assert.equal(shown.length, history.resolved.filter((r) => members.some((m) => m.id === r.memberId)).reduce((n, r) => n + r.roles.length, 0));
    assert.deepEqual(shown.flatMap(pastRoleViolations), []);

    const resolved = new Set(history.resolved.map(keyOf));
    assert.ok(history.unresolved.length > 0);
    assert.deepEqual(history.unresolved.map(keyOf).filter((k) => resolved.has(k)), []);
    const suzuki = built.find((d) => d.id === SUZUKI.id)!.timeline.filter((e) => e.kind === "cabinetRole");
    assert.ok(suzuki.length > 0 && suzuki.every((e) => e.date > "1980"), "昭和33年の別人の役職が付いている");
  });
});

test("#1045 元職になってプロフィールへのリンクが消えても、在職中に確かめた役職は残る", () => {
  const terms = [...page(100), current];
  const before = matchPastCabinets(terms, ROSTER, PROFILES).resolved;
  assert.ok(before.some((r) => r.memberId === ONIKI_SHU.id));
  const left = ROSTER.map((m) => (m === ONIKI_SHU ? { ...m, current: false } : m));
  const unlinked = new Map([...PROFILES].filter(([id]) => id !== ONIKI_SHU.id));
  assert.deepEqual(matchPastCabinets(terms, left, unlinked, before).resolved, before);
  assert.ok(matchPastCabinets(terms, left, unlinked).resolved.every((r) => r.memberId !== ONIKI_SHU.id), "確かめたことの無い結びつきは作らない");
  assert.ok(matchPastCabinets(terms, ROSTER, unlinked, before).resolved.every((r) => r.memberId !== ONIKI_SHU.id), "現職は毎回プロフィールで確かめる");
});
