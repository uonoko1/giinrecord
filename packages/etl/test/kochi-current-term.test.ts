import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { LocalRollCall } from "@seiji-kiroku/shared";
import { MEASURED, publishedMeta, publishedRollCalls } from "./published-data.ts";
import { chairOn, parseChairs, parseSince } from "./kochi-chairman.ts";

/**
 * 高知は、いまの任期（2023-04 の一般選挙の後）の会期をすべて公表している（#1273）。
 * 公表済みの会期は `runKeepingPublished` が落とさないので、最初の会期が在れば、会期が増えても間は抜けない。
 */
const strip = (s: string): string => s.replace(/[\s　]/g, "").normalize("NFKC");
const all = publishedRollCalls("pref-39");
const older = all.filter((r) => r.date < MEASURED["pref-39"].from);

test("#1273 高知: 公表している最古の会期は、任期で最初の令和5年5月臨時会である", () => {
  const ids = publishedMeta("pref-39").sessions.map((s) => s.sessionId).sort();
  assert.equal(ids[0], "2023-05-rinji", "これより古ければ選挙の前、新しければ任期の内側が抜けている");
  assert.deepEqual(ids.slice(0, 9), ["2023-05-rinji", "2023-06", "2023-09", "2023-12", "2024-02", "2024-06", "2024-09", "2024-12", "2025-02"]);
  const then = older.filter((r) => !MEASURED["pref-39"].unreadRowsThen.test(r.id));
  assert.deepEqual([then.length, then.flatMap((r) => r.votes).length], [440, 16_179]);
});

test("#1273 高知: 足した会期の全採決で、`議` の列は県が公表する議長と一致する", () => {
  const chairs = parseChairs(readFileSync(new URL("./fixtures/kochi/chairman.html", import.meta.url), "utf-8"), "歴代議長");
  const dayBefore = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const wrong = (rc: LocalRollCall): boolean => {
    const now = chairOn(chairs, rc.date)!;
    // 議長は 2 月定例会の最終日に交代する。その日の採決は前任が議長席に居る
    const chair = parseSince(now.since) === rc.date ? chairOn(chairs, dayBefore(rc.date))! : now;
    const seated = rc.votes.filter((v) => v.value.raw === "議").map((v) => strip(v.nameText));
    return seated.length !== 1 || seated[0] !== strip(chair.name);
  };
  assert.deepEqual(older.filter(wrong).map((r) => `${r.id} ${r.sourceUrl}`), []);
});

test("#1273 高知: いまの名簿に居ない 5 人の票は、誰にも寄せずに氏名のまま残す", () => {
  const gone = ["大石宗", "武石利彦", "田所裕介", "橋本敏男", "西内健"];
  const votes = older.flatMap((r) => r.votes).filter((v) => gone.includes(v.nameText));
  assert.deepEqual([...new Set(votes.map((v) => v.nameText))].sort(), [...gone].sort());
  assert.deepEqual(votes.filter((v) => v.memberId !== "").map((v) => `${v.nameText} → ${v.memberId}`), []);
});
