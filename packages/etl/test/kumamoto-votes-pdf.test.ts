import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toLocalVote } from "../src/sources/local/kumamoto/rollcalls.ts";
import { parseVotePdf, type VotePdf, type VotePdfTable } from "../src/sources/local/kumamoto/votes-pdf.ts";

/** 熊本の採決結果表 PDF（#781）。期待値は、PDF を画像にして目で読んだもの（2026-12-29） */
const read = (name: string): Promise<VotePdf> => parseVotePdf(readFileSync(new URL(`fixtures/kumamoto/${name}.pdf`, import.meta.url)));

/** 行の、`usual` 以外の記号 → 氏名 */
function exceptions(tables: readonly VotePdfTable[], kind: string, number: string, usual = "○"): Record<string, string[]> {
  const hits = tables.filter((t) => t.kind === kind).flatMap((t) => t.rows.filter((r) => r.number === number).map((r) => ({ t, r })));
  assert.equal(hits.length, 1, `${kind} ${number} の行`);
  const [{ t, r }] = hits;
  const out: Record<string, string[]> = {};
  r.cells.forEach((raw, i) => { if (raw !== usual) (out[raw] ??= []).push(t.members[i].nameText); });
  return out;
}

const outline = (pdf: VotePdf) => pdf.tables.map((t) => [t.page, t.kind, t.members.length, t.rows[0].number, t.rows.at(-1)?.number]);

test("#781 1 ページに積まれた 4 つの表を、提出者ごとに分ける。見出しの無い表は前の表の続き", async () => {
  assert.deepEqual(outline(await read("223458")), [
    [1, "知事提出議案", 49, "第１号", "第20号"],
    [2, "知事提出議案", 49, "第21号", "第24号"],
    [2, "議員提出議案", 49, "第１号", "第３号"],
    [2, "委員会提出議案", 49, "第１号", "第１号"],
    [2, "請願", 49, "請第１号", "請第５号"],
  ]);
});

test("#781 反対の字が凡例の `×` と違う `✕` でも、画像で読んだ議員の反対になる", async () => {
  const { tables, legend } = await read("223458");
  const left = ["鎌田聡", "西聖一", "岩田智子", "幸村香代子"];
  assert.deepEqual(exceptions(tables, "議員提出議案", "第３号", "✕"), { "議": ["渕上陽一"], "欠": ["松村秀逸", "本田雄三"], "○": [...left, "岩中伸司", "髙井千歳", "亀田英雄"] });
  assert.deepEqual(exceptions(tables, "請願", "請第４号", "✕"), { "議": ["渕上陽一"], "欠": ["松村秀逸", "本田雄三"], "○": [...left, "岩中伸司"] });
  assert.deepEqual(toLocalVote("✕", legend), { raw: "✕", legend: "反対・不採択", mapped: "反対" });
});

test("#781 議長が除斥された行では、代わりに議長席に立った議員が `議` になる（行ごとに読む）", async () => {
  const { tables } = await read("302534");
  const absent = ["西村尚武", "前田憲秀"];
  assert.deepEqual(exceptions(tables, "知事提出議案", "第22号"), { "議": ["髙野洋介"], "欠": absent });
  assert.deepEqual(exceptions(tables, "知事提出議案", "第23号"), { "徐": ["髙野洋介"], "議": ["緒方勇二"], "欠": absent });
  assert.deepEqual(exceptions(tables, "知事提出議案", "第24号"), { "議": ["髙野洋介"], "除": ["吉田孝平"], "欠": absent });
});

test("#781 凡例に無い `徐` には意味を付けない。継続審査と棄権は、賛成・反対・投票なしのどれにもしない", async () => {
  const { legend } = await read("302534");
  assert.deepEqual(legend, { "○": "賛成・認定・採択", "×": "反対・不採択", "●": "継続（閉会中の継続審査）", "△": "棄権", "議": "議長", "除": "除斥", "欠": "欠席" });
  assert.deepEqual(toLocalVote("徐", legend), { raw: "徐", legend: "抽出不能" });
  assert.deepEqual(toLocalVote("●", legend), { raw: "●", legend: "継続（閉会中の継続審査）" });
  assert.deepEqual(toLocalVote("△", legend), { raw: "△", legend: "棄権" });
  assert.deepEqual(toLocalVote("不明", legend), { raw: "不明", legend: "抽出不能" });
  assert.deepEqual(["○", "議", "除", "欠"].map((raw) => toLocalVote(raw, legend).mapped), ["賛成", "投票なし", "投票なし", "投票なし"]);
});

test("#781 議決日は表の右上から取り、※ の付いた行だけ表の下の注記の日にする", async () => {
  const { tables } = await read("318477");
  const rows = tables.flatMap((t) => t.rows);
  assert.deepEqual(rows.filter((r) => r.dateText !== "９月８日").map((r) => [r.number, r.dateText]), [["第59号", "８月31日"]]);
  assert.deepEqual(exceptions(tables, "知事提出議案", "第25号"), { "議": ["内野幸喜"], "△": ["松村秀逸"], "除": ["吉田孝平"] });
  assert.deepEqual(exceptions(tables, "知事提出議案", "第59号"), { "議": ["内野幸喜"] });
  assert.deepEqual(rows.find((r) => r.number === "第44号")?.counts, { present: "47", voting: "46", yes: "0", no: "0", continued: "46" });
});

test("#781 横向きに保存されたページ（/Rotate 90）と、1 つにまとまった会派の見出し「参政 維新」", async () => {
  const pdf = await read("283049");
  assert.deepEqual(outline(pdf).map(([page, kind, , first, last]) => [page, kind, first, last]), [
    [1, "知事提出議案", "第１号", "第24号"], [2, "知事提出議案", "第25号", "第32号"], [2, "議員提出議案", "第１号", "第４号"], [2, "請願", "請第27号", "請第27号"],
  ]);
  const { members } = pdf.tables[0];
  const groupOf = (name: string): string | undefined => members.find((m) => m.nameText === name)?.group;
  assert.deepEqual(["前川收", "杉嶌ミカ", "西聖一", "城下広作", "本田雄三", "岩中伸司", "髙井千歳", "星野愛斗", "増永慎一郎", "住永栄一郎"].map(groupOf), [
    "自由民主党", "自由民主党", "立憲民主連合", "公明党", "公明党", "新社会", "参政", "維新", "無所属", "無所属",
  ]);
  assert.deepEqual(exceptions(pdf.tables, "請願", "請第27号"), { "議": ["髙野洋介"] });
  assert.equal(pdf.tables[3].rows[0].title, "セーフティネット貸付を含む多重債務者等の生活再生を総合的に支援する事業の着実な継続を求める請願");
});
