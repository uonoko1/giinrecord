import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DATA, measuredMeta, measuredRollCalls, measuredUnmatched, publishedMembers } from "./published-data.ts";

/** 公開データ `data/assemblies/pref-47/` を読み直して数える（#774）。範囲は 2026-12-29 に測った 14 会期 */
const PREF = "pref-47";
const DIR = join(DATA, "assemblies", "pref-47");
const count = <T>(xs: readonly T[], key: (x: T) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
};

test("#774 公開 pref-47: 14 会期 716 採決 33,599 票。記号の内訳", () => {
  const rcs = measuredRollCalls(PREF);
  const { counts } = measuredMeta(PREF);
  assert.deepEqual([new Set(rcs.map((r) => r.sessionId)).size, counts.rollcalls, counts.cells, counts.unknownCells], [14, 716, 33_599, 0]);
  assert.deepEqual(count(rcs.flatMap((r) => r.votes), (v) => v.value.raw), { "○": 31_978, "×": 433, "議": 673, "議長": 43, "欠": 258, "－": 191, "‐": 8, "退": 10, "除": 5 });
});

test("#774 公開 pref-47: 記号を数えた値が、県の公表した 4 つの人数と全採決で合う", () => {
  for (const { id, votes, counts } of measuredRollCalls(PREF)) {
    const n = count(votes, (v) => v.value.legend);
    const [yes, no] = [n["賛成"] ?? 0, n["反対"] ?? 0];
    assert.deepEqual(counts, { present: votes.length - (n["欠席"] ?? 0), voting: yes + no, yes, no }, id);
  }
});

test("#774 公開 pref-47: 名簿に居ない 4 人は、誰にも寄せずに残す", () => {
  // 票の表に居るのは、花城・照屋が 2024年12月まで、座波が 2025年10月までと 2026年10月から、高屋が 2026年10月から。名簿は 2026年3月のもの
  assert.deepEqual(measuredUnmatched(PREF).map((u) => [u.nameText, u.rollCallIds.length]), [["座波一", 463], ["照屋大河", 148], ["花城大輔", 148], ["高屋優", 100]]);
});

test("#774 公開 pref-47: 請願・陳情だけに、何への賛否かが PDF に無いことを出す", () => {
  const rcs = measuredRollCalls(PREF);
  const petitions = rcs.filter((r) => /陳情|請願/.test(r.kind));
  assert.equal(petitions.length, 151);
  assert.deepEqual(count(petitions, (r) => r.result), { "採択": 150, "一部採択": 1 });
  assert.deepEqual(petitions.filter((r) => r.voteSubject !== `${r.kind}への賛否か、委員会の報告への賛否かは PDF に記載なし`), []);
  assert.deepEqual(rcs.filter((r) => r.voteSubject !== undefined).length, petitions.length, "ほかの議案には付けない");
  assert.deepEqual(rcs.filter((r) => r.committeeReport !== undefined), []);
});

test("#774 公開 pref-47: 議員の画像・電話番号・郵便番号を持たない", () => {
  const files = [
    ...readdirSync(DIR, { recursive: true, encoding: "utf-8" }).filter((f) => f.endsWith(".json")).map((f) => join(DIR, f)),
    ...publishedMembers(PREF).map((m) => join(DATA, "members", `${m.id}.json`)),
  ];
  assert.ok(files.length > 716 + 40, `読んだファイル ${files.length}`);
  assert.deepEqual(files.filter((f) => /〒|\.(?:jpe?g|png|gif)\b|\b0\d{1,3}-\d{2,4}-\d{4}\b/i.test(readFileSync(f, "utf-8"))), []);
});
