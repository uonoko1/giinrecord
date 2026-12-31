import "./pdf-once.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Member, Nomination } from "@seiji-kiroku/shared";
import { matchVotes } from "../src/match-votes.ts";
import { mergeRosters } from "../src/aggregate.ts";
import { lostNominations, nominationViolations, sortNominations, tallyMismatch } from "../src/nominations.ts";
import { parseMemberList } from "../src/sources/sangiin-members.ts";
import { readPages } from "../src/sources/local/pdf-table.ts";
import { parseNominationPages, parseNominationPdf } from "../src/sources/sangiin-nominations.ts";
import { decodeRosterPage, memberListUrl, parseShugiinMemberList } from "../src/sources/shugiin-members.ts";
import { parseNominations } from "../src/sources/shugiin-nominations.ts";

const read = (name: string): Buffer => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const pdfUrl = (id: string) => `https://www.sangiin.go.jp/japanese/touhyoulist/${id.slice(0, 3)}/${id}.pdf`;
/** 参議院の投票結果の PDF（実物）。 */
const sangiin = (id: string) => parseNominationPdf(read(`sangiin-nomination-${id}.pdf`), pdfUrl(id), Number(id.slice(0, 3)));
/** 会議録 API の実物（2026-12-31 取得。指名に関わる発言だけ残した）。 */
const minutes = (date: string) => read(`kokkai-meeting-shugiin-${date}.json`).toString("utf8");
const shugiin = (text: string) => parseNominations(JSON.parse(text), "https://kokkai.ndl.go.jp/api/meeting");
const tallies = (n: Nomination) => n.tallies.map((t) => `${t.ballot}${t.count}`).join(" ");
const ballotOf = (n: Nomination, name: string) => n.votes.find((v) => v.nameText === name)?.ballot;

const sangiinPage = (session: number): Member[] => parseMemberList(read(`sangiin-giin-${session}.htm`).toString("utf8"), `https://www.sangiin.go.jp/japanese/joho1/kousei/giin/${session}/giin.htm`, session);
/** 会期の途中で辞めた議員は、その回次の名簿から消えるので、前の回次の名簿も合わせる（日次の処理と同じ）。 */
const sangiinRoster = mergeRosters([221, 220, 219, 218].map((session) => ({ session, members: sangiinPage(session) })));
const shugiinRoster = Array.from({ length: 10 }, (_, i) => i + 1).flatMap((n) =>
  parseShugiinMemberList(decodeRosterPage(read(`shugiin-giin-20260218-${n}.htm`)), memberListUrl(n), 221));

const RUNOFF = "以上の結果、投票の過半数を得た者がなかったので、決選投票が行われた。";
/** 票数は、参議院の会議録（第219回・第221回の本会議第1号）で議長が報告した数と同じ。 */
const SANGIIN: [id: string, date: string, title: string, tallies: string, outcome: string | undefined][] = [
  ["219-1021-v001", "2025-10-21", "内閣総理大臣の指名（１回目の投票）", "高市早苗123 野田佳彦44 玉木雄一郎25 斉藤鉄夫21 神谷宗幣15 田村智子7 山本太郎6 安野貴博2 百田尚樹1 福島みずほ1 白票1", RUNOFF],
  ["219-1021-v002", "2025-10-21", "内閣総理大臣の指名　決選投票", "高市早苗125 野田佳彦46 無効47 白票28", undefined],
  ["221-0218-v001", "2026-02-18", "内閣総理大臣の指名（１回目の投票）", "高市早苗123 小川淳也58 玉木雄一郎25 神谷宗幣15 田村智子7 奥田ふみよ5 水岡俊一5 伊波洋一2 百田尚樹2 福島みずほ2 安野貴博1 白票1", RUNOFF],
  ["221-0218-v002", "2026-02-18", "内閣総理大臣の指名　決選投票", "高市早苗125 小川淳也65 無効48 白票8", undefined],
];
for (const [id, date, title, counts, outcome] of SANGIIN) {
  test(`参院 ${id}: 得票・件名・全員の投票先を読み、全員が名簿の 1 人に、結び付く`, async () => {
    const n = await sangiin(id);
    assert.deepEqual([n.id, n.house, n.date, n.title, n.total, tallies(n), n.outcomeText, n.votes.length], [id, "sangiin", date, title, 246, counts, outcome, 246]);
    const { rollCall, unmatched } = matchVotes(n, sangiinRoster);
    assert.deepEqual(unmatched, []);
    assert.equal(new Set(rollCall.votes.map((v) => v.memberId)).size, 246);
  });
}

test("参院: 1 つの文字列で入っている氏名も、氏と名が分かれた氏名も、1 人として読む", async () => {
  const n = await sangiin("221-0218-v002");
  assert.deepEqual(["いんどう周作", "三原じゅん子", "ラサール石井", "青木 一彦"].map((name) => n.votes.filter((v) => v.nameText === name).length), [1, 1, 1, 1]);
});

test("参院: 別の回次の PDF は読まない", async () => {
  await assert.rejects(parseNominationPdf(read("sangiin-nomination-219-1021-v001.pdf"), pdfUrl("219-1021-v001"), 221), /第221回国会の PDF ではありません/);
});

test("参院: 会派ごとの票数・得票・総数が氏名の数と合わない PDF、欄の読めない PDF は読まない", async () => {
  const id = "219-1021-v002";
  const pages = await readPages(read(`sangiin-nomination-${id}.pdf`));
  const items = pages.flatMap((p) => p.items);
  const parse = (change: (str: string, at: number) => string) =>
    parseNominationPages(pages.map((p) => ({ items: p.items.map((i) => ({ ...i, str: change(i.str, items.indexOf(i)) })) })), pdfUrl(id), 219);
  assert.equal(parse((s) => s).votes.length, 246);
  const groupCounts = items.flatMap(({ str }, at) => (/^[０-９]+票）$/.test(str) ? [at] : []));
  for (const changed of [groupCounts[0], groupCounts.at(-1)]) {
    assert.throws(() => parse((s, at) => (at === changed ? "９９票）" : s)), /会派「.+」の票数と氏名の数が違います/);
  }
  assert.throws(() => parse((s) => s.replace("投票総数", "総数")), /投票総数が取得できません/);
  assert.throws(() => parse((s) => s.replace("内閣総理大臣の指名", "指名")), /見出しが取得できません/);
});

test("衆院 第221回: 得票と全員の投票先を読み、全員がその日の名簿の 1 人に結び付く", () => {
  const [n, ...rest] = shugiin(minutes("20260218"));
  assert.deepEqual([rest.length, n.house, n.session, n.date, n.title, n.total, tallies(n), n.outcomeText, n.sourceUrl], [
    0, "shugiin", 221, "2026-02-18", "内閣総理大臣の指名", 464, "高市早苗354 小川淳也50 玉木雄一郎28 神谷宗幣15 安野貴博11 田村智子4 河村たかし1 奥田ふみよ1",
    "高市早苗君を本院において内閣総理大臣に指名することに決まりました。", "https://kokkai.ndl.go.jp/txt/122105254X00120260218/33",
  ]);
  const { rollCall, unmatched, groupMismatch } = matchVotes(n, shugiinRoster);
  assert.deepEqual([unmatched, groupMismatch], [[], []]);
  assert.equal(new Set(rollCall.votes.map((v) => v.memberId)).size, 464);
});

test("衆院 第215回: 決選投票は別の 1 回にし、二人以外の氏名を書いた票は、得票の一覧の言葉のまま「無効」にする", () => {
  const [first, runoff, ...rest] = shugiin(minutes("20241111"));
  assert.equal(rest.length, 0);
  assert.deepEqual([first.title, tallies(first), first.outcomeText], ["内閣総理大臣の指名", "石破茂221 野田佳彦151 馬場伸幸38 玉木雄一郎28 山本太郎9 田村智子8 吉良州司4 神谷宗幣3 河村たかし3", undefined]);
  assert.deepEqual([runoff.title, runoff.total, tallies(runoff)], ["内閣総理大臣の指名の決選投票", 465, "石破茂221 野田佳彦160 無効84"]);
  assert.match(runoff.outcomeText ?? "", /^石破茂君を、.+指名することに決まりました。$/);
  assert.deepEqual([ballotOf(first, "玉木 雄一郎"), ballotOf(runoff, "玉木 雄一郎")], ["玉木雄一郎", "無効"]);
});

test("衆院: 数の合わない会議録、読み落としのある会議録は読まない", () => {
  const broken: [name: string, from: string | RegExp, to: string, error: RegExp][] = [
    ["氏名が 1 人欠ける", /(高市早苗君に投票した者の氏名\\r\\n)逢沢　　一郎君　　　/, "$1", /「高市早苗」の得票 354 と、氏名の数 353/],
    ["報告の総数が違う", /(御報告いたします。\\r\\n　投票総数四百六十)四/, "$1五", /投票総数 465 が、得票の合計 464/],
    ["総数が無い", /投票総数/g, "総数", /投票総数がありません/],
    ["投票先の見出しが 1 つ読めない", "田村智子君に投票した者の氏名", "田村智子君への投票", /「[^」]+」の得票/],
    ["氏名の一覧の見出しが変わる", /に投票した者の氏名/g, "への投票", /宣言 1 件と、氏名の一覧 0 件/],
  ];
  for (const [name, from, to, error] of broken) {
    const text = minutes("20260218");
    const changed = text.replace(from, to);
    assert.notEqual(changed, text, name);
    assert.throws(() => shugiin(changed), error, name);
  }
});

const row: Nomination = {
  id: "221-0218-n001", house: "shugiin", session: 221, date: "2026-02-18", title: "内閣総理大臣の指名", total: 2, tallies: [{ ballot: "候補", count: 2 }],
  votes: [{ memberId: "h_a", nameText: "甲", group: "", ballot: "候補" }, { memberId: "h_b", nameText: "乙", group: "", ballot: "候補" }], sourceUrl: "https://kokkai.ndl.go.jp/txt/122105254X00120260218/33",
};

test("得票と氏名の数の食い違いを見つける", () => {
  assert.equal(tallyMismatch(row), undefined);
  assert.match(tallyMismatch({ ...row, votes: [...row.votes, { ...row.votes[0], ballot: "見出しに無い人" }] }) ?? "", /氏名の数 3/);
  assert.match(tallyMismatch({ ...row, tallies: [{ ballot: "候補", count: 1 }, { ballot: "候補", count: 1 }] }) ?? "", /2 度/);
});

test("公開データの不変条件", () => {
  const check = (n: Nomination, unmatched = false, rollCalls: string[] = []) => nominationViolations([n], new Set(["h_a", "h_b", "m_a"]), new Set(rollCalls), () => unmatched).map((v) => v.split(": ")[1]);
  const withFirst = (patch: Partial<Nomination["votes"][number]>) => ({ ...row, votes: [{ ...row.votes[0], ...patch }, row.votes[1]] });
  assert.deepEqual(check(row), []);
  assert.deepEqual(check(withFirst({ memberId: "" }), true), []);
  assert.deepEqual(check(withFirst({ memberId: "" })), ["memberId の無い票が unmatched に無い"]);
  assert.deepEqual(check(withFirst({ memberId: "h_b" })), ["同じ議員の票が 2 つある"]);
  assert.deepEqual(check(withFirst({ memberId: "h_x" })), ["名簿に無いか、別の院の議員に付いた票がある"]);
  assert.deepEqual(check(withFirst({ memberId: "m_a" })), ["名簿に無いか、別の院の議員に付いた票がある"]);
  assert.deepEqual(check(withFirst({ group: "会派" })), ["会派は参議院だけに付く"]);
  assert.deepEqual(check({ ...row, total: 3 }), ["投票総数 3 が、得票の合計 2 と違います"]);
  assert.deepEqual(check({ ...row, sourceUrl: "https://example.com/" }), ["sourceUrl が一次資料ではない"]);
  assert.deepEqual(check(row, false, [row.id]), ["id が重複しているか、回次と違う"]);
});

test("前回あった投票が消えるか、結び付いた票が減れば知らせ、増えたときは知らせない", () => {
  const fewer = { ...row, votes: [{ ...row.votes[0], memberId: "" }, row.votes[1]] };
  const unlinked = { ...row, votes: row.votes.map((v) => ({ ...v, memberId: "" })) };
  assert.deepEqual(lostNominations([unlinked], []), ["221-0218-n001: 0 -> 0"]);
  assert.deepEqual([lostNominations([row], []), lostNominations([row], [fewer]), lostNominations([fewer], [row]), lostNominations([], [row])], [["221-0218-n001: 2 -> 0"], ["221-0218-n001: 2 -> 1"], [], []]);
});

test("新しい日から並べる。同じ日は参院、1 回目の順", () => {
  const at = (id: string, date: string, house: Nomination["house"]) => ({ ...row, id, date, house });
  const rows = [at("219-1021-v001", "2025-10-21", "sangiin"), at("221-0218-n001", "2026-02-18", "shugiin"), at("221-0218-v002", "2026-02-18", "sangiin"), at("221-0218-v001", "2026-02-18", "sangiin")];
  assert.deepEqual(sortNominations(rows).map((n) => n.id), ["221-0218-v001", "221-0218-v002", "221-0218-n001", "219-1021-v001"]);
});
