import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATA, measuredRollCalls, measuredUnmatched, publishedMembers, publishedMeta, publishedRollCalls } from "./published-data.ts";

/** 公表した data/ を読み直して数える。固定した数は測った範囲（2026-12-17 の議決まで）に当てる */
const PREF = "pref-19";
const DIR = join(DATA, "assemblies", "pref-19");

test("山梨: 18 会期・576 採決・20,796 票。読めないセルは無い", () => {
  assert.ok(existsSync(join(DIR, "meta.json")), "data/ が在る");
  const rcs = measuredRollCalls(PREF);
  assert.equal(rcs.length, 576);
  assert.equal(new Set(rcs.map((r) => r.sessionId)).size, 18);
  const raw: Record<string, number> = {};
  for (const v of rcs.flatMap((r) => r.votes)) raw[v.value.raw] = (raw[v.value.raw] ?? 0) + 1;
  assert.deepEqual(raw, { "○": 19_570, "〇": 94, "×": 327, "議": 576, "欠": 203, "除": 5, "－": 21 });
  assert.deepEqual(publishedMeta(PREF).unreadableSources ?? [], []);
  assert.ok(rcs.every((r) => r.date >= "2023-05-01"), "いまの任期の採決だけ");
});

/**
 * 反対者数の欄が空の行は `counts` が付かず、共通の突き合わせ（`countMismatches`）に入らない。
 * そこで、賛成者数・表決者数・出席者数の欄を、空欄の行も含めて全部ここで突き合わせる。
 */
test("山梨: 全採決で、人数の欄と記号の数が合う。合わないのは原本の 2 行だけ", () => {
  const off: string[] = [];
  for (const r of publishedRollCalls(PREF)) {
    const raw = r.countsRaw?.match(/^出席者数「(\d+)」、表決者数「(\d+)」、賛成者数「(\d+)」、反対者数は空欄$/)?.slice(1).map(Number);
    assert.ok(r.counts || raw, `${r.id}: 人数が無い`);
    const [present, voting, yes, no] = raw ? [...raw, 0] : [r.counts!.present!, r.counts!.voting!, r.counts!.yes, r.counts!.no];
    const n = (legend: string) => r.votes.filter((v) => v.value.legend === legend).length;
    const seen = [r.votes.length - n("欠席"), n("賛成") + n("反対"), n("賛成"), n("反対")];
    if (`${seen}` !== `${[present, voting, yes, no]}`) off.push(`${r.number} ${r.date}: 欄 ${[present, voting, yes, no]} / 記号 ${seen}`);
  }
  assert.deepEqual(off, [
    "議第21号 2026-12-17: 欄 34,32,32,0 / 記号 34,33,33,0",
    "議第22号 2026-12-17: 欄 34,32,31,1 / 記号 34,33,32,1",
  ]);
});

test("山梨: 名簿に寄らない氏名は、いまの名簿に居ない 4 人だけ", () => {
  assert.deepEqual(measuredUnmatched(PREF).map((u) => u.nameText).sort(), ["小沢栄一", "望月大輔", "杉山 肇", "飯島 修"]);
});

test("山梨: 名簿には、住所・電話・写真を出さない", () => {
  const keys = new Set(publishedMembers(PREF).flatMap((m) => Object.keys(m)));
  assert.deepEqual([...keys].sort(), ["asOf", "assemblyId", "counts", "current", "district", "group", "id", "kana", "name", "profileUrl", "sourceUrl"]);
});
