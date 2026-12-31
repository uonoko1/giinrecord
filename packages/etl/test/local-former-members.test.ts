import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalMember, LocalMemberDetail, LocalRollCall } from "@seiji-kiroku/shared";
import { buildLocalAssembly, MIYAGI_ASSEMBLY, validateLocalAssemblies, writeLocalAssembly } from "../src/local-assemblies.ts";
import { keepFormerMembers, MAX_ROSTER_SHRINK, publishedRoster } from "../src/local-former-members.ts";
import { rosterBehind, termChanges } from "../src/local-term.ts";
import { dietAssemblies } from "../src/dataset.ts";

// 県の名簿は「いま」の 1 枚だけなので、辞めた人は公開済みの data/ にしか残っていない。
// ここでは本物の書き出しと検査を通して、名簿から消えた翌月の data/ を作る。

const KAIHA = "https://www.pref.miyagi.jp/site/kengikai/18meibo-kaiha.html";
const member = (id: string, name: string, kana = `かな${id}`): LocalMember => ({
  id: `p_04_${id}`, assemblyId: "pref-04", name, kana, group: "会派", district: "宮城", profileUrl: `https://www.pref.miyagi.jp/${id}.html`,
  current: true, asOf: "2026-11-01", sourceUrl: KAIHA, counts: { rollcalls: 0 },
});
const yes = { raw: "○", legend: "賛成", mapped: "賛成" as const };
const rollCall = (date: string, votes: Record<string, string>): LocalRollCall => ({
  id: `pref-04-398-${date.replaceAll("-", "")}-発議案-8`, assemblyId: "pref-04", sessionId: "398", sessionLabel: "令和8年11月定例会（第398回）", date, kind: "発議案", number: "8",
  title: "条例", method: { raw: "起立", legend: "起立採決" }, result: "可決", page: 1, sourceUrl: "https://www.pref.miyagi.jp/documents/1/a.pdf",
  votes: Object.entries(votes).map(([nameText, id]) => ({ memberId: id === "" ? "" : `p_04_${id}`, nameText, group: "会派", value: yes })),
});

const DECEMBER = "2026-12-27T20:30:00.000Z"; // 日本時間では 28 日
const JANUARY = "2027-01-04T20:30:00.000Z"; // 5 日
const FEBRUARY = "2027-02-04T20:30:00.000Z"; // 5 日
const A = member("a", "青葉 太郎");
const B = member("b", "泉 花子");

const newDir = () => mkdtemp(join(tmpdir(), "giinrecord-former-"));
/** 名簿と採決を取得したことにして、月次の ETL と同じ順に書く */
async function month(dir: string, fetchedAt: string, members: LocalMember[], rollCalls: LocalRollCall[], assembly = MIYAGI_ASSEMBLY) {
  const session = { sessionId: "398", sessionLabel: "令和8年11月定例会（第398回）", sourceUrl: assembly.sourceUrl, pdfUrl: "https://www.pref.miyagi.jp/documents/1/a.pdf", rollcalls: rollCalls.length, unknownCells: 0 };
  const run = keepFormerMembers(await publishedRoster(dir, assembly.id), { roster: { members, asOf: "2026-11-01" }, rollCalls }, fetchedAt);
  const built = buildLocalAssembly({ assembly, members: run.roster.members, rollCalls: run.rollCalls, fetchedAt, rosterAsOf: run.roster.asOf, sources: [], sessions: [session] });
  await writeLocalAssembly(dir, built, { national: dietAssemblies(221) });
  assert.deepEqual(await validateLocalAssemblies(dir), []);
  return built;
}
const detail = async (dir: string, id: string) => JSON.parse(await readFile(join(dir, "members", `p_04_${id}.json`), "utf8")) as LocalMemberDetail;
const dates = (d: LocalMemberDetail) => d.timeline.map((e) => e.date);

test("名簿から消えた議員のページと票が残り、載っていた日と載っていなかった日が付く。人数は現職だけで数える", async () => {
  const dir = await newDir();
  await month(dir, DECEMBER, [A, B], [rollCall("2026-12-17", { "青葉太郎": "a", "泉花子": "b" })]);
  const built = await month(dir, JANUARY, [A], [rollCall("2026-12-17", { "青葉太郎": "a", "泉花子": "" })]);

  const b = await detail(dir, "b");
  assert.deepEqual([b.current, b.lastListedOn, b.unlistedOn], [false, "2026-12-28", "2027-01-05"]);
  assert.deepEqual([b.name, b.group, b.district, b.asOf], [B.name, B.group, B.district, B.asOf]);
  assert.deepEqual(dates(b), ["2026-12-17"]);
  assert.deepEqual(built.unmatched, []);
  assert.equal(built.meta.counts.members, 1);
  assert.deepEqual(JSON.parse(await readFile(join(dir, "members", "by-assembly.json"), "utf8")), [{ assemblyId: "pref-04", current: 1, total: 2 }]);
  // 「いまの名簿をその会期に当てたときのずれ」は、元職を残しても見え方を変えない
  assert.deepEqual(built.meta.sessionRosterCoverage.map((s) => [s.rosterSeen, s.rosterAbsent, s.unmatchedNames, s.unmatchedVotes]), [[1, 0, 1, 1]]);

  await month(dir, FEBRUARY, [A], [rollCall("2026-12-17", { "青葉太郎": "a", "泉花子": "" })]);
  assert.deepEqual(await detail(dir, "b"), b, "次の月も、日付は最初に確かめたときのまま");
});

test("名簿に戻った人は現職に戻る", async () => {
  const dir = await newDir();
  const votes = { "青葉太郎": "a", "泉花子": "b" };
  await month(dir, DECEMBER, [A, B], [rollCall("2026-12-17", votes)]);
  await month(dir, JANUARY, [A], [rollCall("2026-12-17", { ...votes, "泉花子": "" })]);
  await month(dir, FEBRUARY, [A, B], [rollCall("2026-12-17", votes)]);
  const b = await detail(dir, "b");
  assert.deepEqual([b.current, b.lastListedOn, b.unlistedOn, b.timeline.length], [true, undefined, undefined, 1]);
});

test("辞めたあとに公表された採決も、名簿に無いと分かった日より前なら本人に付く。その日からは付けない", async () => {
  const dir = await newDir();
  await month(dir, DECEMBER, [A, B], [rollCall("2026-12-17", { "青葉太郎": "a", "泉花子": "b" })]);
  const built = await month(dir, JANUARY, [A], ["2026-12-17", "2027-01-04", "2027-01-05"].map((d) => rollCall(d, { "青葉太郎": "a", "泉花子": "" })));
  assert.deepEqual(dates(await detail(dir, "b")), ["2027-01-04", "2026-12-17"]);
  assert.deepEqual(built.unmatched.map((u) => [u.nameText, u.rollCallIds.length]), [["泉花子", 1]]);
});

test("表決 PDF に姓しか書かない県で同じ姓の新人が入っても、前の人の票は前の人に、新人の票は新人に付く。どちらか分からない票は誰にも付けない", async () => {
  const dir = await newDir();
  const [old, fresh] = [member("old", "平井 一郎"), member("new", "平井 二郎")];
  await month(dir, DECEMBER, [A, old], [rollCall("2026-12-28", { "青葉議員": "a", "平井議員": "old" })]);
  // 取得部は、いまの名簿だけを見て「平井議員」を全部新人に寄せる
  const rcs = ["2026-12-28", "2026-12-29", "2027-01-20"].map((d) => rollCall(d, { "青葉議員": "a", "平井議員": "new" }));
  for (const at of [JANUARY, FEBRUARY]) {
    const { unmatched } = await month(dir, at, [A, fresh], rcs);
    assert.deepEqual(dates(await detail(dir, "old")), ["2026-12-28"]);
    assert.deepEqual(dates(await detail(dir, "new")), ["2027-01-20"]);
    assert.deepEqual(unmatched.flatMap((u) => u.rollCallIds), ["pref-04-398-20261229-発議案-8"]);
  }
});

const crowd = (from: number, n: number) => Array.from({ length: n }, (_, i) => member(`m${from + i}`, `議員 ${String.fromCodePoint(0x4e00 + from + i)}`));

test("名簿が一度に大きく減ったら、読み落としとみなして止める。改選で同じ数だけ入れ替わったら通す", async () => {
  const dir = await newDir();
  const rcs = [rollCall("2026-12-17", {})];
  await month(dir, DECEMBER, crowd(0, 40), rcs);
  await assert.rejects(month(dir, JANUARY, crowd(0, 40 - MAX_ROSTER_SHRINK - 1), rcs), /名簿が一度に 6 人減った（40 人 → 34 人/);
  assert.equal((await publishedRoster(dir, "pref-04"))!.members.length, 40, "止めた月は公開データに触れない");
  const built = await month(dir, JANUARY, crowd(20, 40), rcs);
  assert.deepEqual([built.meta.counts.members, built.index.length], [40, 60]);
  await month(dir, FEBRUARY, crowd(20, 40), rcs); // 元職の 20 人を、また減った人に数えない
  await month(dir, FEBRUARY, crowd(20, 40 - MAX_ROSTER_SHRINK), rcs);
});

const seat = (n: number, name: string, kana: string, district = "高知市"): LocalMember => ({ ...member(String(n), name, kana), district });

test("改選で議席番号が別人のものになっても（高知の id は議席番号）、止まらず、前の人のページと票は前の人のまま。新人は別の id になる", async () => {
  const dir = await newDir();
  const [hama, imai, kane] = [seat(1, "浜口 卓也", "はまぐち たくや"), seat(2, "今城 誠司", "いまじょう せいし"), seat(3, "金岡 佳時", "かなおか よしとき")];
  await month(dir, DECEMBER, [hama, imai, kane], [rollCall("2026-12-17", { "浜口卓也": "1", "今城誠司": "2", "金岡佳時": "3" })]);

  // 1 番は新人、2 番は落選して 3 番だった金岡が入り、3 番には別の新人が入る
  const after = [seat(1, "新田 花", "にった はな"), seat(2, "金岡 佳時", "かなおか よしとき"), seat(3, "森 太郎", "もり たろう")];
  const old = rollCall("2026-12-17", { "浜口卓也": "", "今城誠司": "", "金岡佳時": "2" });
  const later = rollCall("2027-01-20", { "新田花": "1", "金岡佳時": "2", "森太郎": "3" });
  const pages = async () => Promise.all(["1", "2", "3", "1_20270105", "3_20270105"].map(async (id) => {
    const d = await detail(dir, id);
    return [d.name, d.current, d.rosterId, dates(d)];
  }));
  for (const at of [JANUARY, FEBRUARY]) {
    const built = await month(dir, at, after, [old, later]);
    assert.equal(built.index.length, 5, "再選された金岡は 1 人のまま");
    assert.deepEqual(built.unmatched, []);
    assert.deepEqual(await pages(), [
      ["浜口 卓也", false, undefined, ["2026-12-17"]],
      ["今城 誠司", false, undefined, ["2026-12-17"]],
      ["金岡 佳時", true, "p_04_2", ["2027-01-20", "2026-12-17"]],
      ["新田 花", true, "p_04_1", ["2027-01-20"]],
      ["森 太郎", true, "p_04_3", ["2027-01-20"]],
    ]);
  }
  // 新人の氏名の表記が変わっても、議席番号（rosterId）から同じ人と分かる
  const built = await month(dir, "2027-03-04T20:30:00.000Z", [seat(1, "にった 花", "にった はな"), after[1], after[2]], [old, rollCall("2027-01-20", { "新田花": "", "金岡佳時": "2", "森太郎": "3" })]);
  assert.deepEqual([built.index.length, (await detail(dir, "1_20270105")).name], [5, "にった 花"]);
});

test("名簿の id が別人のものになっても、同姓のどちらかの候補は公開した id で残る", async () => {
  const dir = await newDir();
  await month(dir, DECEMBER, [seat(1, "浜口 卓也", "はまぐち たくや")], [rollCall("2026-12-17", { "浜口卓也": "1" })]);
  const unmatched = [{ nameText: "新田議員", group: "会派", rollCallIds: ["x"], candidates: [{ id: "p_04_1", name: "新田 花" }] }];
  const run = keepFormerMembers(await publishedRoster(dir, "pref-04"), { roster: { members: [seat(1, "新田 花", "にった はな")] }, rollCalls: [], unmatched }, JANUARY);
  assert.deepEqual(run.unmatched[0].candidates, [{ id: "p_04_1_20270105", name: "新田 花" }]);
});

test("同じ人か分からないときは止める: 氏名は同じで選挙区が違う・ふりがなは同じで氏名が違う・ふりがなの無い名簿で id だけ違う・改姓かもしれない", async () => {
  const dir = await newDir();
  const rcs = [rollCall("2026-12-17", {})];
  const yasue = seat(12, "小川 泰江", "おがわ やすえ");
  await month(dir, DECEMBER, [A, yasue], rcs);
  for (const [m, why] of [
    [seat(13, "小川 泰江", "おがわ やすえ", "南国市"), "選挙区が違う"],
    [seat(13, "小川 やすえ", "おがわ やすえ"), "氏名が違う"],
    [seat(12, "森 泰江", "もり やすえ", "南国市"), "同じ id で名が同じ"],
    [seat(13, "森 泰江", "もり やすえ"), "同じ選挙区で名が同じ"],
  ] as const) await assert.rejects(month(dir, JANUARY, [A, m], rcs), /同じ人か分からない人が 1 組いる.*p_04_12 小川 泰江/, why);
  await month(dir, JANUARY, [A, seat(12, "小川 やすえ", "おがわ やすえ", "南国市")], rcs);

  const noKana = await newDir();
  await month(noKana, DECEMBER, [{ ...A, kana: "" }, { ...B, name: "中村絢", kana: "" }], rcs);
  await assert.rejects(month(noKana, JANUARY, [{ ...A, id: "p_04_a2", kana: "" }, B], rcs), /p_04_a 青葉 太郎/);
  await assert.rejects(month(noKana, JANUARY, [{ ...A, kana: "" }, { ...B, name: "森絢", kana: "" }], rcs), /p_04_b 中村絢/);
  // ふりがなの空どうしを一致とみなすと、別人が中村のページに入る
  await month(noKana, JANUARY, [{ ...A, kana: "" }, { ...B, name: "森太一", kana: "" }], rcs);
  assert.deepEqual([(await detail(noKana, "b")).name, (await detail(noKana, "b_20270105")).name], ["中村絢", "森太一"]);
});

test("いま居る議員とふりがなが同じ別人が、その人の元の議席番号で入っても、別の人になる", async () => {
  const dir = await newDir();
  const rcs = [rollCall("2026-12-17", {})];
  await month(dir, DECEMBER, [seat(1, "浜口 卓也", "はまぐち たくや")], rcs);
  const built = await month(dir, JANUARY, [seat(2, "浜口 卓也", "はまぐち たくや"), seat(1, "濱口 拓哉", "はまぐち たくや", "南国市")], rcs);
  assert.deepEqual(built.index.map((m) => [m.id, m.name]), [["p_04_1", "浜口 卓也"], ["p_04_1_20270105", "濱口 拓哉"]]);
});

test("同じ議席番号に元職が何人居ても、いちばん最近の人と比べる", async () => {
  const dir = await newDir();
  const rcs = [rollCall("2026-12-17", {})];
  const [old, recent] = [seat(1, "浜口 卓也", "はまぐち たくや"), seat(1, "新田 花", "にった はな")];
  await month(dir, DECEMBER, [old], rcs);
  await month(dir, JANUARY, [recent], rcs);
  await month(dir, FEBRUARY, [A], rcs);
  await assert.rejects(month(dir, "2027-03-04T20:30:00.000Z", [A, { ...old, district: "南国市" }], rcs), /p_04_1 浜口 卓也/);
  const built = await month(dir, "2027-03-04T20:30:00.000Z", [A, { ...recent, name: "にった 花" }], rcs);
  assert.deepEqual(built.index.filter((m) => m.current).map((m) => [m.id, m.name]), [["p_04_a", "青葉 太郎"], ["p_04_1_20270105", "にった 花"]]);
});

test("改選の前の票は、氏名や姓が同じ新人に付けない。誰の票か分からないまま残す", async () => {
  const dir = await newDir();
  await month(dir, DECEMBER, [A], [rollCall("2026-12-17", { "青葉太郎": "a", "平井議員": "", "西内健": "" })]);
  const fresh = [member("h", "平井 二郎"), member("n", "西内 健")];
  // 取得部は、いまの名簿だけを見て昔の票も新人に寄せる
  const rcs = ["2026-12-17", "2026-12-28", "2026-12-29"].map((d) => rollCall(d, { "青葉太郎": "a", "平井議員": "h", "西内健": "n" }));
  for (const at of [JANUARY, FEBRUARY]) {
    const { unmatched } = await month(dir, at, [A, ...fresh], rcs);
    assert.deepEqual([dates(await detail(dir, "h")), dates(await detail(dir, "n"))], [["2026-12-29"], ["2026-12-29"]]);
    assert.deepEqual(unmatched.map((u) => [u.nameText, u.rollCallIds.length]), [["平井議員", 2], ["西内健", 2]]);
  }
});

test("姓しか書かない県で、居続ける人と同じ姓の新人が入っても、公開済みの票は居続ける人に残る", async () => {
  const dir = await newDir();
  const [stays, fresh] = [member("old", "平井 一郎"), member("new", "平井 二郎")];
  await month(dir, DECEMBER, [A, stays], [rollCall("2026-12-17", { "平井議員": "old" })]);
  // 取得部は、同じ姓が 2 人居るので「平井議員」を選ばない。新人が載ったあとの票は、いまの 2 人のどちらか分からない
  const rcs = ["2026-12-17", "2027-01-20"].map((d) => rollCall(d, { "平井議員": "" }));
  for (const at of [JANUARY, FEBRUARY]) {
    await month(dir, at, [A, stays, fresh], rcs);
    assert.deepEqual([dates(await detail(dir, "old")), dates(await detail(dir, "new"))], [["2026-12-17"], []]);
  }
});

test("新人と同じ姓でも、公開済みの票から誰のものか分からない票は、居続ける人に付けない", async () => {
  const [ichi, ji, fresh] = [member("1", "平井 一郎"), member("2", "平井 二郎"), member("3", "平井 三郎")];
  const [june, dec] = ["2026-06-17", "2026-12-17"];
  const owner = async (before: LocalMember[], published: string, after: LocalMember[]) => {
    const dir = await newDir();
    await month(dir, DECEMBER, before, [rollCall(june, { "平井議員": published }), rollCall(dec, { "平井議員": "" })]);
    await month(dir, JANUARY, after, [june, dec].map((d) => rollCall(d, { "平井議員": "" })));
    return (await owners(dir, dec))[0];
  };
  assert.equal(await owner([A, ichi], "", [A, ichi, fresh]), "", "公開済みの票に、その人の「平井議員」が無い");
  assert.equal(await owner([ichi, ji], "1", [ichi, fresh]), "", "辞めた人も同じ姓");
  assert.equal(await owner([A, ichi], "1", [A, ichi]), "", "新人が居ないのに取得部が決めなかった票");
});

test("同姓の 2 人のどちらか分からなかった票は、1 人が辞めても残った人に付けない。辞めたあとの票は付ける", async () => {
  const dir = await newDir();
  const [ichi, ji] = [member("1", "平井 一郎"), member("2", "平井 二郎")];
  await month(dir, DECEMBER, [ichi, ji], [rollCall("2026-12-17", { "平井議員": "" })]);
  const rcs = ["2026-12-17", "2027-01-20"].map((d) => rollCall(d, { "平井議員": "2" }));
  for (const at of [JANUARY, FEBRUARY]) {
    await month(dir, at, [ji], rcs);
    assert.deepEqual([dates(await detail(dir, "1")), dates(await detail(dir, "2"))], [[], ["2027-01-20"]]);
  }
});

test("氏名の一部が辞めた人と重なるとき、票に全部書かれた氏名の人に付ける", async () => {
  const dir = await newDir();
  const [long, short] = [member("l", "平井 太郎"), member("s", "平井 太")];
  await month(dir, DECEMBER, [long, short], [rollCall("2026-12-17", { "平井太": "s" })]);
  await month(dir, JANUARY, [short], [rollCall("2026-12-17", { "平井太": "s" })]);
  assert.deepEqual(dates(await detail(dir, "s")), ["2026-12-17"]);

  // 逆に残ったのが太郎なら、「平井太」は辞めた太の票とも読めるので付けない（取得部は字の落ちた太郎とみなす）
  const other = await newDir();
  await month(other, DECEMBER, [long, short], [rollCall("2026-12-17", {})]);
  await month(other, JANUARY, [long], [rollCall("2026-12-17", { "平井太": "l" })]);
  assert.deepEqual(dates(await detail(other, "l")), []);
});

test("辞めたあとに名簿へ戻った人の昔の票は、留守の間に居た同じ姓の人に付けない", async () => {
  const dir = await newDir();
  const [ichi, ji] = [member("1", "平井 一郎"), member("2", "平井 二郎")];
  const votes = (id: string, ...ds: string[]) => ds.map((d) => rollCall(d, { "平井議員": id }));
  await month(dir, DECEMBER, [ichi], votes("1", "2026-12-17"));
  await month(dir, JANUARY, [ji], votes("2", "2026-12-17"));
  await month(dir, FEBRUARY, [ji], votes("2", "2026-12-17", "2027-01-20"));
  await month(dir, "2027-03-04T20:30:00.000Z", [ichi], votes("1", "2026-12-17", "2027-01-20", "2027-03-20"));
  assert.deepEqual([dates(await detail(dir, "1")), dates(await detail(dir, "2"))], [["2027-03-20", "2026-12-17"], ["2027-01-20"]]);
});

// 改選: 5 人が落ちて 5 人が入る。票に姓しか書かない県で、落ちた平井一郎と同じ姓の平井二郎が当選する
const MAY = "2027-05-04T20:30:00.000Z"; // 5 日
const JUNE = "2027-06-04T20:30:00.000Z"; // 5 日
const JULY = "2027-07-04T20:30:00.000Z"; // 5 日
const AUGUST = "2027-08-04T20:30:00.000Z"; // 5 日
const surnames = (xs: string) => xs.split("").map((c) => member(`${c.codePointAt(0)!.toString(16)}`, `${c}田 ${c}郎`));
const STAYED = [A, ...surnames("原岡")];
const BEFORE = [...STAYED, member("old", "平井 一郎"), ...surnames("石上下中")];
const AFTER = [...STAYED, member("new", "平井 二郎"), ...surnames("東西南北")];
/** その日の議場に居た人の票。取得部は、手元の名簿 `roster` で姓を引く */
const votesOf = (date: string, seated: LocalMember[], roster: LocalMember[]) => rollCall(date, Object.fromEntries(seated.map((m) => {
  const surname = m.name.split(" ")[0];
  return [`${surname}議員`, roster.find((r) => r.name.startsWith(`${surname} `))?.id.slice(5) ?? ""];
})));
const owners = async (dir: string, date: string) => {
  const { votes } = JSON.parse(await readFile(join(dir, "assemblies", "pref-04", "rollcalls", "398", `${rollCall(date, {}).id}.json`), "utf8")) as LocalRollCall;
  return votes.map((v) => v.memberId);
};
const idsOf = (ms: LocalMember[]) => ms.map((m) => m.id);
const nobody = (ms: LocalMember[]) => ms.map(() => "");

test("改選のあと名簿が前の任期のままなら、新しい任期の票を誰にも付けない。名簿が直った月に正しい人へ付き、そのあとも変わらない", async () => {
  const dir = await newDir();
  const run = (at: string, roster: LocalMember[], days: readonly (readonly [string, LocalMember[]])[]) => month(dir, at, roster, days.map(([d, seated]) => votesOf(d, seated, roster)));
  const march = ["2027-03-17", BEFORE] as const;
  const newTerm = [["2027-05-12", AFTER], ["2027-06-28", AFTER]] as const;
  await run(MAY, BEFORE, [march]);
  await run(JUNE, BEFORE, [march, newTerm[0]]);
  assert.deepEqual([await owners(dir, "2027-03-17"), await owners(dir, "2027-05-12")], [idsOf(BEFORE), nobody(AFTER)]);
  await run(JULY, BEFORE, [march, ...newTerm]);
  assert.deepEqual([await owners(dir, "2027-05-12"), await owners(dir, "2027-06-28")], [nobody(AFTER), nobody(AFTER)]);
  for (const at of [AUGUST, "2027-10-04T20:30:00.000Z"]) {
    await run(at, AFTER, [march, ...newTerm]);
    assert.deepEqual(await owners(dir, "2027-03-17"), idsOf(BEFORE), at);
    for (const [d] of newTerm) assert.deepEqual(await owners(dir, d), idsOf(AFTER), `${at} ${d}`);
  }
  const old = await detail(dir, "old");
  assert.deepEqual([old.current, old.lastListedOn, old.unlistedOn, dates(old)], [false, "2027-03-17", "2027-08-05", ["2027-03-17"]]);
  assert.equal((await detail(dir, "new")).notListedOn, "2027-03-17");
});

test("名簿が前の任期のままなら、同じ姓の人があとから名簿に載っていても、新しい任期の票を前の人に付けない", async () => {
  const dir = await newDir();
  const added = [...BEFORE, member("third", "平井 三郎")];
  const [march, late] = [votesOf("2027-03-17", BEFORE, BEFORE), votesOf("2027-05-02", AFTER, BEFORE)];
  const unread = (rc: LocalRollCall) => ({ ...rc, votes: rc.votes.map((v) => (v.nameText === "平井議員" ? { ...v, memberId: "" } : v)) });
  await month(dir, MAY, BEFORE, [march]);
  await month(dir, JUNE, added, [unread(march)]);
  await month(dir, JULY, added, [unread(march), unread(late)]);
  assert.deepEqual([await owners(dir, "2027-03-17"), await owners(dir, "2027-05-02")], [idsOf(BEFORE), nobody(AFTER)]);
});

test("名簿が採決と同時に、または先に直っても、新しい任期の票は新しい人に付く", async () => {
  for (const rosterFirst of [true, false]) {
    const dir = await newDir();
    await month(dir, MAY, BEFORE, [votesOf("2027-03-17", BEFORE, BEFORE)]);
    if (rosterFirst) await month(dir, JUNE, AFTER, [votesOf("2027-03-17", BEFORE, AFTER)]);
    await month(dir, JULY, AFTER, [votesOf("2027-03-17", BEFORE, AFTER), votesOf("2027-05-12", AFTER, AFTER)]);
    assert.deepEqual([await owners(dir, "2027-03-17"), await owners(dir, "2027-05-12")], [idsOf(BEFORE), idsOf(AFTER)]);
    assert.equal((await detail(dir, "old")).lastListedOn, "2027-05-05", "前の任期のうちに取得した名簿の日は、そのまま");
  }
});

test("任期の途中で 3 人まで替わっても、補選で 4 人増えても、名簿の直る前の採決を不明にしない", async () => {
  for (const [stay, joined] of [[BEFORE.slice(0, -3), "東西南"], [BEFORE, "東西南北"]] as const) {
    const dir = await newDir();
    await month(dir, MAY, BEFORE, [votesOf("2027-03-17", BEFORE, BEFORE)]);
    await month(dir, JUNE, BEFORE, [votesOf("2027-03-17", BEFORE, BEFORE), votesOf("2027-05-12", [...stay, ...surnames(joined)], BEFORE)]);
    assert.deepEqual(await owners(dir, "2027-05-12"), [...idsOf(stay), ...[...joined].map(() => "")]);
  }
});

test("2 回目の改選でも、名簿が 1 つ前の任期のままなら、いちばん新しい任期の票だけを付けない", () => {
  const third = [...STAYED, ...surnames("春夏秋冬雪")];
  const days = [votesOf("2027-03-17", BEFORE, AFTER), votesOf("2027-05-12", AFTER, AFTER), votesOf("2031-05-14", third, AFTER)];
  assert.deepEqual(termChanges(days), [{ lastDay: "2027-03-17", firstDay: "2027-05-12" }, { lastDay: "2027-05-12", firstDay: "2031-05-14" }]);
  assert.equal(rosterBehind(AFTER, days)?.firstDay, "2031-05-14");
  assert.equal(rosterBehind(third, days), undefined);
});

test("改選のあとに 1 人が辞めて補選で替わっても、名簿が新しい任期のものなら不明にしない", async () => {
  const dir = await newDir();
  const later = [...AFTER.slice(0, -1), ...surnames("谷")];
  const days = (roster: LocalMember[], all: readonly (readonly [string, LocalMember[]])[]) => all.map(([d, seated]) => votesOf(d, seated, roster));
  const past = [["2027-03-17", BEFORE], ["2027-05-12", AFTER]] as const;
  await month(dir, MAY, BEFORE, days(BEFORE, past.slice(0, 1)));
  await month(dir, JUNE, AFTER, days(AFTER, past));
  await month(dir, JULY, AFTER, days(AFTER, [...past, ["2027-06-28", later]]));
  assert.deepEqual(await owners(dir, "2027-06-28"), [...idsOf(AFTER.slice(0, -1)), ""]);
  await month(dir, AUGUST, later, days(later, [...past, ["2027-06-28", later], ["2027-08-01", later]]));
  assert.deepEqual([await owners(dir, "2027-05-12"), await owners(dir, "2027-08-01")], [idsOf(AFTER), idsOf(later)]);
});

test("公開済みの議員を含まないデータは書かない", async () => {
  const dir = await newDir();
  await month(dir, DECEMBER, [A, B], [rollCall("2026-12-17", { "青葉太郎": "a", "泉花子": "b" })]);
  const without = buildLocalAssembly({ assembly: MIYAGI_ASSEMBLY, members: [A], rollCalls: [], fetchedAt: JANUARY, rosterAsOf: "2026-11-01", sources: [], sessions: [] });
  await assert.rejects(writeLocalAssembly(dir, without), /1 人のページが消える.*p_04_b 泉 花子/);
  assert.equal((await detail(dir, "b")).timeline.length, 1);
  assert.ok((await stat(join(dir, "assemblies", "pref-04", "meta.json"))).isFile());
});

test("検査: 日付の無い元職と、日付を持つ現職を違反にする", async () => {
  const dir = await newDir();
  await month(dir, DECEMBER, [A, B], [rollCall("2026-12-17", { "青葉太郎": "a", "泉花子": "b" })]);
  const base = { assembly: MIYAGI_ASSEMBLY, rollCalls: [rollCall("2026-12-17", { "青葉太郎": "a", "泉花子": "b" })], fetchedAt: JANUARY, rosterAsOf: "2026-11-01", sources: [],
    sessions: [{ sessionId: "398", sessionLabel: "x", sourceUrl: KAIHA, pdfUrl: KAIHA, rollcalls: 1, unknownCells: 0 }] };
  for (const bad of [{ current: false }, { current: true, lastListedOn: "2026-12-28", unlistedOn: "2027-01-05" }, { current: false, lastListedOn: "2027-01-05", unlistedOn: "2026-12-28" }]) {
    const copy = await newDir();
    await cp(dir, copy, { recursive: true });
    await writeLocalAssembly(copy, buildLocalAssembly({ ...base, members: [A, { ...B, ...bad }] }));
    assert.match((await validateLocalAssemblies(copy)).join("\n"), /p_04_b: 元職だけが lastListedOn <= unlistedOn/);
  }
});

test("検査: id と同じ rosterId と、日付でない notListedOn を違反にする", async () => {
  const dir = await newDir();
  await month(dir, DECEMBER, [{ ...A, rosterId: A.id, notListedOn: "きのう" }], [rollCall("2026-12-17", {})]).then(() => assert.fail("違反が出ない"), (e: Error) => {
    assert.match(e.message, /rosterId は id と違うときだけ持つ/);
    assert.match(e.message, /notListedOn must be ISO date/);
  });
});

test("公開済みのいちばん古い議決日を data/ から読む", async () => {
  const dir = await newDir();
  await month(dir, DECEMBER, [A], ["2026-12-17", "2026-06-17"].map((d) => rollCall(d, { "青葉太郎": "a" })));
  assert.equal((await publishedRoster(dir, "pref-04"))!.firstVoteOn, "2026-06-17");
});

test("まだ公開していない議会は、そのまま通す", async () => {
  assert.equal(await publishedRoster(await newDir(), "pref-31"), undefined);
});
