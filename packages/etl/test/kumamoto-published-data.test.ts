import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DATA, measuredMeta, measuredRollCalls, measuredUnmatched, publishedMembers } from "./published-data.ts";

/** 公開データ `data/assemblies/pref-43/` を読み直して数える（#781）。範囲は 2026-12-29 に測った 18 会期 */
const PREF = "pref-43";
const DIR = join(DATA, "assemblies", "pref-43");
const count = <T>(xs: readonly T[], key: (x: T) => string): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const x of xs) out[key(x)] = (out[key(x)] ?? 0) + 1;
  return out;
};

test("#781 公開 pref-43: 18 会期 1,079 採決 51,741 票。記号の内訳", () => {
  const rcs = measuredRollCalls(PREF);
  const { counts } = measuredMeta(PREF);
  assert.deepEqual([new Set(rcs.map((r) => r.sessionId)).size, counts.rollcalls, counts.cells, counts.unknownCells], [18, 1079, 51_741, 0]);
  assert.deepEqual(count(rcs.flatMap((r) => r.votes), (v) => v.value.raw), { "○": 45_393, "●": 3900, "議": 1079, "×": 677, "✕": 122, "欠": 512, "△": 41, "除": 16, "徐": 1 });
});

/** 令和6年9月定例会の知事提出議案。35〜40号は「継続審査 48」と書くが結果は「承認」、61号は「賛成 48」と書くが結果は「継続」で、記号は結果のほうと合う */
const SEPTEMBER_2024 = ["第21号", "第35号", "第36号", "第37号", "第38号", "第39号", "第40号", "第61号"];

test("#781 公開 pref-43: 記号を数えた値が、県の公表した 5 つの人数と合う。合わない行は、画像で確かめた 25 行だけ", () => {
  const differing = measuredRollCalls(PREF).filter(({ votes, counts }) => {
    const n = count(votes, (v) => v.value.legend);
    const of = (legend: string): number => n[legend] ?? 0;
    const [yes, no, continued] = [of("賛成・認定・採択"), of("反対・不採択"), of("継続（閉会中の継続審査）")];
    const counted = { voting: yes + no + continued, yes, no, continued, present: votes.length - of("欠席") };
    // 令和6年6月定例会は、欠席の 1 人を出席者数に入れて数えている
    const present = (counts?.present ?? 0) - (votes[0] && counts?.present === votes.length && of("欠席") === 1 ? 1 : 0);
    return !counts || JSON.stringify(counted) !== JSON.stringify({ voting: counts.voting, yes: counts.yes, no: counts.no, continued: counts.continued ?? 0, present });
  });
  assert.deepEqual(count(differing, (r) => r.sessionId), { "2024-06": 17, "2024-09": 8 });
  assert.deepEqual(differing.filter((r) => r.sessionId === "2024-09").map((r) => r.number).sort(), SEPTEMBER_2024);
  // 6 月の 17 行は、議決者数 47 に対して賛成 48 と書く
  const june = differing.filter((r) => r.sessionId === "2024-06");
  assert.deepEqual([...new Set(june.map((r) => r.countsRaw))], ["出席者数「49」、議決者数「47」、賛成「48」、反対「0」、継続審査「0」"]);
  assert.deepEqual([...new Set(june.map((r) => r.votes.filter((v) => v.value.mapped === "賛成").length))], [47]);
});

test("#781 公開 pref-43: 議長は採決ごとに 1 人。議長が除斥された 1 件だけ、別の議員が議長になる", () => {
  const rcs = measuredRollCalls(PREF);
  const chairs = rcs.map((r) => r.votes.filter((v) => v.value.raw === "議").map((v) => v.nameText).join("、"));
  assert.deepEqual(count(chairs, (c) => c), { "渕上陽一": 273, "山口裕": 305, "髙野洋介": 312, "緒方勇二": 1, "内野幸喜": 188 });
});

test("#781 公開 pref-43: 名簿に居ない 3 人は、誰にも寄せずに残す", () => {
  // 名簿は 2026年12月26日のもの。星野愛斗は 12月17日の採決まで出ている
  assert.deepEqual(measuredUnmatched(PREF).map((u) => [u.nameText, u.rollCallIds.length]), [["星野愛斗", 1079], ["末松直洋", 450], ["鎌田聡", 578]]);
});

test("#781 公開 pref-43: 請願だけに、何への賛否かを付ける。採択された請願は ○ が、不採択の請願は × が多い", () => {
  const rcs = measuredRollCalls(PREF);
  const petitions = rcs.filter((r) => r.kind === "請願");
  assert.deepEqual(count(petitions, (r) => r.result), { "採択": 26, "不採択": 11 });
  assert.deepEqual(rcs.filter((r) => (r.voteSubject !== undefined) !== (r.kind === "請願")), []);
  for (const { id, result, votes } of petitions) {
    const n = count(votes, (v) => v.value.mapped ?? "");
    assert.equal((n["賛成"] ?? 0) > (n["反対"] ?? 0), result === "採択", id);
  }
});

test("#781 公開 pref-43: 違う日に議決した 1 件だけ、注記の日付になる", () => {
  const august = measuredRollCalls(PREF).filter((r) => r.sessionId === "2026-08");
  assert.deepEqual(count(august, (r) => r.date), { "2026-08-31": 1, "2026-09-08": 65 });
  assert.deepEqual(august.filter((r) => r.date === "2026-08-31").map((r) => r.id), ["pref-43-2026-08-20260831-知事提出議案第59号"]);
});

test("#781 公開 pref-43: 議員の画像・電話番号・郵便番号を持たない", () => {
  const files = [
    ...readdirSync(DIR, { recursive: true, encoding: "utf-8" }).filter((f) => f.endsWith(".json")).map((f) => join(DIR, f)),
    ...publishedMembers(PREF).map((m) => join(DATA, "members", `${m.id}.json`)),
  ];
  assert.ok(files.length > 1079 + 40, `読んだファイル ${files.length}`);
  assert.deepEqual(files.filter((f) => /〒|\.(?:jpe?g|png|gif)\b|\b0\d{1,3}-\d{2,4}-\d{4}\b/i.test(readFileSync(f, "utf-8"))), []);
});
