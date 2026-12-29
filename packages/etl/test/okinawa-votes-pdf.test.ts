import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRoster } from "../src/sources/local/okinawa/roster.ts";
import { petitionSubject, toLocalRollCalls, toLocalVote } from "../src/sources/local/okinawa/rollcalls.ts";
import { fillUnknown, parseVotePdf, type VotePdf } from "../src/sources/local/okinawa/votes-pdf.ts";

/** 沖縄の賛否 PDF（#774）。期待値は、PDF を画像にして目で読んだもの（2026-12-29） */
const read = (name: string): Promise<VotePdf> => parseVotePdf(readFileSync(new URL(`fixtures/okinawa/${name}.pdf`, import.meta.url)));

/** `議員提出議案第１号` の行の、`○` 以外の記号 → 氏名 */
async function exceptions(name: string, page: number, number: string): Promise<Record<string, string[]>> {
  const section = (await read(name)).sections[page - 1];
  const rows = section.rows.filter((r) => r.number === number);
  assert.equal(rows.length, 1, `${number} の行`);
  const out: Record<string, string[]> = {};
  rows[0].cells.forEach((raw, i) => { if (raw !== "○") (out[raw] ??= []).push(section.members[i].nameText); });
  return out;
}

const TIIDA = ["儀保唯", "米須清一郎", "幸喜愛", "上原快佐", "玉城健一郎", "山里将雄", "山内末子"];
const KOMEI = ["高橋真", "松下美智子", "糸数昌洋", "上原章"];
const JCP = ["瀬長美佐雄", "比嘉瑞己", "西銘純恵", "渡久地修"];
const SHADAI = ["瑞慶覧長風", "平良識子", "当山勝利"];

test("#774 反対・退場の議員が、画像で読んだとおり", async () => {
  const rikken = ["大田守", "次呂久成崇", "喜友名智子", "仲村未央", "新垣光栄", "當間盛夫", "仲宗根悟"];
  const got = await exceptions("0713_sanpi02", 1, "議員提出議案第１号");
  assert.deepEqual(got, { "議": ["中川京貴"], "×": [...TIIDA, ...rikken, ...JCP, ...SHADAI], "退": KOMEI });
});

test("#774 除斥・議場に不在の議員が、画像で読んだとおり", async () => {
  assert.deepEqual(await exceptions("0730_sanpi_tiji", 4, "乙第24号議案"), { "除": ["又吉清義", "仲村未央"], "議": ["中川京貴"] });
  assert.deepEqual(await exceptions("0730_sanpi_tiji", 1, "乙第１号議案"), { "－": ["花城大輔", "山内末子", "仲宗根悟"], "議": ["中川京貴"] });
});

test("#774 会派の見出しは縦の太線で区切る（2 行に折り返した会派も 1 つに繋ぐ）", async () => {
  const { members } = (await read("0713_sanpi02")).sections[0];
  const groupOf = (name: string): string | undefined => members.find((m) => m.nameText === name)?.group;
  assert.equal(members.length, 46);
  assert.deepEqual(["宮里洋史", "中川京貴", "儀保唯", "山内末子", "大田守", "仲宗根悟", "高橋真", "瀬長美佐雄", "渡久地修", "当山勝利"].map(groupOf), [
    "沖縄自民党・無所属の会", "沖縄自民党・無所属の会", "てぃーだ平和ネット", "てぃーだ平和ネット", "立憲・無所属の会", "立憲・無所属の会",
    "公明党", "日本共産党沖縄県議団", "日本共産党沖縄県議団", "社大党",
  ]);
});

test("#774 縦線をまたいで 1 つになった文字を、欄ごとに分ける", async () => {
  const pick = (pdf: VotePdf, number: string) => pdf.sections.flatMap((s) => s.rows).filter((r) => r.number === number).map((r) => [r.title, r.result, r.remarks]);
  // `getTextContent` は「乙第11号議案 工事請負契約について」「否決 少数」を 1 つの文字列で返す
  assert.deepEqual(pick(await read("1221_sanpi_fix"), "乙第11号議案"), [["工事請負契約について", "可決", ""]]);
  assert.deepEqual(pick(await read("1221_sanpi_fix"), "甲第１号議案委員会修正案"), [["令和８年度沖縄県一般会計補正予算（第４号）", "否決", "少数"]]);
  assert.deepEqual(pick(await read("250714_tizisanpi"), "乙第３号議案"), [["沖縄県税条例の一部を改正する条例", "原案可決", ""]]);
  assert.deepEqual(pick(await read("0328_tijisanpi"), "甲第１号議案議員提出修正案"), [["令和７年度沖縄県一般会計予算", "否決", "少数"]]);
});

test("#774 左端に種別の欄がある表でも、番号と件名の欄を取り違えない", async () => {
  const { rows } = (await read("250509giansanpikouhyou")).sections[0];
  assert.deepEqual(rows.map((r) => [r.number, r.title]), [
    ["乙第１号議案", "専決処分の承認について"],
    ["乙第２号議案", "専決処分の承認について"],
    ["議員提出議案第１号", "在沖米海兵隊員による性的暴行事件に関する意見書"],
    ["議員提出議案第２号", "在沖米海兵隊員による性的暴行事件に関する抗議決議"],
  ]);
});

test("#774 斜線で消した行（撤回）は採決にしない。読めない行と区別して残す", async () => {
  const pdf = await read("0713_sanpi02");
  assert.deepEqual(pdf.sections[0].rows.map((r) => r.number), ["議員提出議案第１号", "議員提出議案第３号", "議員提出議案第４号", "議員提出議案第５号", "議員提出議案第６号"]);
  assert.deepEqual(pdf.withoutVote.map((r) => [r.number, r.remarks]), [["議員提出議案第２号", "撤回"]]);
});

test("#774 凡例は PDF から読む。横棒の字の違いだけを寄せ、凡例に無い記号には意味を付けない", async () => {
  const { legend, sections } = await read("250714_seitinsanpi");
  assert.deepEqual(legend, { "○": "賛成", "×": "反対", "欠": "欠席", "除": "除斥", "退": "退場の意思表明をした上で退場", "－": "議場に不在", "議": "議長", "議長": "議長" });
  const dashes = sections.flatMap((s) => s.rows).flatMap((r) => r.cells).filter((c) => !["○", "議"].includes(c));
  assert.deepEqual(dashes, Array(8).fill("‐"), "この本の横棒は U+2010");
  assert.deepEqual(toLocalVote("‐", legend), { raw: "‐", legend: "議場に不在", mapped: "投票なし" });
  assert.deepEqual(toLocalVote("公", legend), { raw: "公", legend: "抽出不能" });
  assert.deepEqual(toLocalVote("不明", legend), { raw: "不明", legend: "抽出不能" });
});

test("#774 議長は「投票なし」。`議` と `議長` のどちらの書き方も", async () => {
  const { legend } = await read("1221_sanpi_fix");
  assert.deepEqual(await exceptions("1221_sanpi_fix", 1, "甲第１号議案（原案）"), { "議長": ["島袋大"], "退": ["大田守", "當間盛夫"] });
  assert.deepEqual(toLocalVote("議長", legend), { raw: "議長", legend: "議長", mapped: "投票なし" });
  assert.deepEqual(toLocalVote("議", legend), { raw: "議", legend: "議長", mapped: "投票なし" });
  // 特別多数議決で議長が表決したときは、記号どおりに読む
  assert.equal(toLocalVote("○", legend).mapped, "賛成");
});

test("#774 記号の無い欄は「不明」。欠席や不在と推定しない", async () => {
  const row = (await read("0713_sanpi02")).sections[0].rows[0];
  assert.deepEqual(fillUnknown({ ...row, cells: ["○", ""] }).cells, ["○", "不明"]);
});

test("#774 名簿に居ない議員の票は、誰にも寄せずに「未照合」で残す", async () => {
  const { members } = parseRoster(readFileSync(new URL("fixtures/okinawa/roster.html", import.meta.url), "utf-8"));
  const session = { sessionLabel: "令和6年第2回（6月定例会）", sessionId: "2024-06-2", sessionUrl: "", year: 2024, month: 6, key: "2024年第2回定例会" };
  const pdf = await read("0730_sanpi_tiji");
  const [first] = toLocalRollCalls([{ link: { url: "", kind: "知事提出議案" }, pdf }], members, session);
  assert.deepEqual(first.votes.filter((v) => v.memberId === "").map((v) => v.nameText).sort(), ["座波一", "照屋大河", "花城大輔"].sort());
  const names = new Map(members.map((m) => [m.id, m.name.replace(/\s/g, "")]));
  assert.deepEqual(first.votes.filter((v) => v.memberId !== "" && names.get(v.memberId) !== v.nameText), []);
});

test("#774 請願・陳情だけに、何への賛否かが PDF に無いことを付ける", () => {
  assert.deepEqual(petitionSubject("請願・陳情"), { voteSubject: "請願・陳情への賛否か、委員会の報告への賛否かは PDF に記載なし" });
  assert.deepEqual(petitionSubject("知事提出議案"), {});
});
