import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import iconv from "iconv-lite";
import type { LocalMember } from "@seiji-kiroku/shared";
import type { Item } from "../src/sources/local/pdf-table.ts";
import { matchShigaName, parseRoster } from "../src/sources/local/shiga/roster.ts";
import { toLocalRollCalls } from "../src/sources/local/shiga/rollcalls.ts";
import { parseVotePdf, readResultCell } from "../src/sources/local/shiga/votes-pdf.ts";

const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/shiga/${name}`, import.meta.url));
const RENAMED = [["p_25_171", "小川 泰江", "小川 やすえ"], ["p_25_174", "佐口 佳恵", "佐口 よしえ"], ["p_25_94", "中沢 啓子", "中沢 けいこ"]] as const;
const before = parseRoster(iconv.decode(fixture("giinlist.html"), "Shift_JIS"), { asOf: "2026-09-13" }).members;
/** 2026-12-28 の名簿と同じ表記にした名簿（番号・ふりがな・選挙区は同じ） */
const after: LocalMember[] = before.map((m) => ({ ...m, name: RENAMED.find(([id]) => id === m.id)?.[2] ?? m.name }));

test("#1535 滋賀: 名簿の氏名がかなに変わっても、旧表記の票が同じ議員番号に付く", async () => {
  const pdf = await parseVotePdf(fixture("Kg749_050509sannpi.pdf"));
  const session = { sessionId: "2023-05", sessionLabel: "令和5年 5月招集会議", year: 2023, month: 5 };
  const idsOf = (roster: LocalMember[]) => toLocalRollCalls([{ pdf, pdfUrl: "https://www.shigaken-gikai.jp/x.pdf" }], roster, session).rollCalls.map((r) => r.votes.map((v) => v.memberId));
  for (const [id, old] of RENAMED) assert.equal(before.find((m) => m.id === id)?.name, old, "名簿の旧表記");
  assert.deepEqual(idsOf(after), idsOf(before));
  for (const [id] of RENAMED) assert.ok(idsOf(after).every((ids) => ids.includes(id)), id);
});

test("#1535 滋賀: 読みが同じだけの別の漢字や、別人に振り直された番号には寄せない", () => {
  assert.equal(matchShigaName("小川 康江", after).memberId, "");
  assert.equal(matchShigaName("小川 泰", after).memberId, "");
  const reassigned = after.map((m) => (m.id === "p_25_171" ? { ...m, name: "山田 花子", kana: "やまだ はなこ" } : m));
  assert.equal(matchShigaName("小川 泰江", reassigned).memberId, "");
});

test("#1535 滋賀: 2 段に書かれた 2 つの議決結果を 1 語に繋げない", async () => {
  const pdf = await parseVotePdf(fixture("Kg907_sanpi-080810-1.pdf"));
  const results = new Set(pdf.rows.map((r) => r.result));
  assert.ok(results.has("可決 不採択") && results.has("可決 採択"), [...results].join(","));
  assert.ok(!results.has("可決不採択") && !results.has("可決採択"));
});

test("#1535 滋賀: 欄の幅で折り返しただけの議決結果は繋ぐ（Kg847_0702sanpi.pdf の実測の位置）", () => {
  const item = (str: string, x: number, y: number, w: number): Item => ({ str, x, y, w, h: 7.8, cx: x + w / 2, cy: y + 3.9 });
  const cell = [item("可決", 261.9, 146.3, 15.7), item("知事の裁決", 250, 137.7, 39.5), item("案は適当と", 250, 129, 39.5), item("認める", 257.9, 120.4, 23.6)];
  assert.equal(readResultCell(cell, 247.5, 291.7), "可決 知事の裁決案は適当と認める");
});
