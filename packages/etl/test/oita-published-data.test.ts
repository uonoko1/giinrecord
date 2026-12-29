import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATA, measuredRollCalls, measuredUnmatched, publishedMembers, publishedMeta, publishedRollCalls } from "./published-data.ts";

/** 公表した data/ を読み直して数える。固定した数は測った範囲（2026-12-11 の議決まで）に当てる */
const PREF = "pref-44";
const DIR = join(DATA, "assemblies", "pref-44");

test("大分: 16 会期・532 採決・22,795 票。読めないセルは無い", () => {
  assert.ok(existsSync(join(DIR, "meta.json")), "data/ が在る");
  const rcs = measuredRollCalls(PREF);
  assert.equal(rcs.length, 532);
  assert.equal(new Set(rcs.map((r) => r.sessionId)).size, 16);
  const raw: Record<string, number> = {};
  for (const v of rcs.flatMap((r) => r.votes)) raw[v.value.raw] = (raw[v.value.raw] ?? 0) + 1;
  assert.deepEqual(raw, { "○": 20_836, "×": 1_041, "議": 532, "欠": 377, "除": 9 });
  assert.deepEqual(publishedMeta(PREF).unreadableSources ?? [], []);
  assert.ok(rcs.every((r) => r.date >= "2023-05-01"), "いまの任期の採決だけ");
});

/** 共通の突き合わせ（`countMismatches`）は賛成と反対だけを見るので、出席者数と表決者数もここで見る */
test("大分: 全採決で、出席・表決・賛成・反対の 4 つの人数と記号の数が合う", () => {
  for (const r of publishedRollCalls(PREF)) {
    const n = (raw: string) => r.votes.filter((v) => v.value.raw === raw).length;
    const seen = { present: r.votes.length - n("欠") - n("除"), voting: n("○") + n("×"), yes: n("○"), no: n("×") };
    assert.deepEqual(r.counts, seen, r.id);
    assert.equal(n("議"), 1, `${r.id}: 議長は 1 人`);
  }
});

test("大分: 請願 18 件（継続請願 2 件を含む）にだけ、何への賛否か書かれていないことを付ける", () => {
  const rcs = measuredRollCalls(PREF);
  const petitions = rcs.filter((r) => /請願/.test(r.number));
  assert.equal(petitions.length, 18);
  assert.equal(petitions.filter((r) => r.kind === "継続請願").length, 2);
  assert.deepEqual([...new Set(petitions.map((r) => r.voteSubject))], ["請願への賛否か、委員会の報告への賛否かは PDF に記載なし"]);
  assert.deepEqual(rcs.filter((r) => r.voteSubject && !petitions.includes(r)).map((r) => r.id), []);
});

test("大分: 名簿に寄らない氏名は、任期の途中で名簿から外れた 1 人だけ", () => {
  assert.deepEqual(measuredUnmatched(PREF).map((u) => [u.nameText, u.group]), [["井 上 明 夫", "自由民主党"]]);
});

test("大分: 名簿には、住所・電話・写真を出さない", () => {
  const keys = new Set(publishedMembers(PREF).flatMap((m) => Object.keys(m)));
  assert.deepEqual([...keys].sort(), ["asOf", "assemblyId", "counts", "current", "district", "group", "id", "kana", "name", "profileUrl", "sourceUrl"]);
});
