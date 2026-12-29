import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DATA, measuredRollCalls, measuredUnmatched, publishedMembers, publishedMeta, publishedRollCalls } from "./published-data.ts";

/** 公表した data/ を読み直して数える。固定した数は測った範囲（2026-12-11 の議決まで）に当てる */
const PREF = "pref-10";
const DIR = join(DATA, "assemblies", "pref-10");

test("群馬: 10 会期・717 採決・33,990 票。説明の無い横棒には意味を付けない", () => {
  assert.ok(existsSync(join(DIR, "meta.json")), "data/ が在る");
  const rcs = measuredRollCalls(PREF);
  assert.equal(rcs.length, 717);
  assert.equal(new Set(rcs.map((r) => r.sessionId)).size, 10);
  const seen: Record<string, number> = {};
  for (const { value } of rcs.flatMap((r) => r.votes)) {
    const key = [value.raw, value.legend, value.mapped ?? "意味なし"].join(" ");
    seen[key] = (seen[key] ?? 0) + 1;
  }
  assert.deepEqual(seen, { "○ 賛成 賛成": 32_638, "× 反対 反対": 320, "議 議長 投票なし": 717, "- 抽出不能 意味なし": 106, "－ 抽出不能 意味なし": 209 });
  assert.ok(rcs.every((r) => r.date >= "2023-04-30"), "いまの任期の採決だけ");
});

test("群馬: 会派名は 14 通り。縦書きの括弧や、途中で切れた名前が混ざらない", () => {
  const groups = new Set(measuredRollCalls(PREF).flatMap((r) => r.votes.map((v) => v.group)));
  assert.deepEqual([...groups].sort(), ["つる舞う", "リベラル群馬", "令明", "公明党", "創生会", "安政会", "安新会", "日本共産党", "無所属の会", "真心", "群馬維新の会", "自由民主党", "赤榛会", "（無所属）"].sort());
});

/** ○ と × の意味は人数の欄から取っているので、合わない行が出たら意味が付かなくなる */
test("群馬: 全採決で、表決者数・賛成者数・反対者数が記号の数と合い、議長は 1 人", () => {
  for (const r of publishedRollCalls(PREF)) {
    const n = (raw: string) => r.votes.filter((v) => v.value.raw === raw).length;
    assert.deepEqual(r.counts, { voting: n("○") + n("×"), yes: n("○"), no: n("×") }, r.id);
    assert.equal(n("議"), 1, r.id);
  }
});

test("群馬: 議決日の無い PDF 3 本を、まだ読み取れていない資料として残す", () => {
  assert.deepEqual((publishedMeta(PREF).unreadableSources ?? []).map((u) => [u.sessionLabel, u.reason, u.url.split("/").at(-1)]).sort(), [
    ["令和5年第1回臨時会", "議決日が PDF に書かれていない", "600751.pdf"],
    ["令和5年第2回定例会", "議決日が PDF に書かれていない", "158885.pdf"],
    ["令和5年第2回定例会", "議決日が PDF に書かれていない", "608718.pdf"],
  ]);
});

test("群馬: 名簿に寄らない氏名は、任期の途中で名簿から外れた 5 人だけ", () => {
  assert.deepEqual([...new Set(measuredUnmatched(PREF).map((u) => u.nameText))].sort(), ["小川晶", "星名建市", "相沢崇文", "神田和生", "穂積昌信"]);
});

test("群馬: 名簿には、住所・電話・写真を出さない", () => {
  const keys = new Set(publishedMembers(PREF).flatMap((m) => Object.keys(m)));
  assert.deepEqual([...keys].sort(), ["asOf", "assemblyId", "counts", "current", "district", "group", "id", "kana", "name", "profileUrl", "sourceUrl"]);
});
