import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { LocalMember, LocalMemberDetail, LocalRollCall } from "@seiji-kiroku/shared";
import { buildLocalAssembly, MIYAGI_ASSEMBLY, validateLocalAssemblies, writeLocalAssembly } from "../src/local-assemblies.ts";
import { keepFormerMembers, MAX_ROSTER_SHRINK, publishedRoster } from "../src/local-former-members.ts";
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

test("同じ id が別人のものになったら止める（高知の id は議席番号）。氏名の表記だけが変わったのは通す", async () => {
  const dir = await newDir();
  const rcs = [rollCall("2026-12-17", {})];
  await month(dir, DECEMBER, [A, member("12", "小川 泰江", "おがわ やすえ")], rcs);
  await assert.rejects(month(dir, JANUARY, [A, member("12", "別の 人", "べつの ひと")], rcs), /p_04_12 が 小川 泰江 から 別の 人 に変わった/);
  await month(dir, JANUARY, [A, member("12", "小川 やすえ", "おがわ やすえ")], rcs);
  // ふりがなの無い名簿（青森・秋田）では、空どうしを一致とみなさない
  const noKana = await newDir();
  await month(noKana, DECEMBER, [{ ...A, kana: "" }], rcs);
  await assert.rejects(month(noKana, JANUARY, [{ ...A, name: "別の 人", kana: "" }], rcs), /変わった/);
});

test("消えた人と同じ氏名の人が別の id で載ったら止める（県が URL を変えただけの人を元職にしない）", async () => {
  const dir = await newDir();
  const rcs = [rollCall("2026-12-17", {})];
  await month(dir, DECEMBER, [A, B], rcs);
  await assert.rejects(month(dir, JANUARY, [A, { ...B, id: "p_04_b2" }], rcs), /p_04_b 泉 花子 が消え、同じ氏名の p_04_b2 が載った/);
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

test("まだ公開していない議会は、そのまま通す", async () => {
  assert.equal(await publishedRoster(await newDir(), "pref-31"), undefined);
});
