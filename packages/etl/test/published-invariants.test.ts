import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AssemblySession, LocalMemberDetail, LocalRollCall } from "@seiji-kiroku/shared";
import { countMismatchesOf } from "../src/local-assemblies.ts";
import { leftBeforeTerm, termChanges } from "../src/local-term.ts";
import { localNameKey, matchByExact, matchBySubsequence, matchBySurnamePrefix } from "../src/sources/local/name-match.ts";
import {
  DATA, flatName, LOCAL_PREFS, MEASURED, publishedMembers, publishedMeta, publishedRollCalls, publishedRoster, publishedUnmatched, rosterRollCalls, rosterSizeIsPlausible,
} from "./published-data.ts";
import type { LocalPref } from "./published-data.ts";

/**
 * 公表した 11 議会の**全会期**に効く不変条件。件数を固定しないので、会期が増えただけでは赤くならない。
 * 赤くなったら違反の行に出典の URL が付いているので、一次資料と見比べる。ここを緩めて緑にしない。
 */

const at = (rc: LocalRollCall): string => `${rc.id} ${rc.sourceUrl}`;
const isNew = (pref: LocalPref, rc: LocalRollCall): boolean => rc.date > MEASURED[pref].through;
/** 11 議会を回って違反を集める。採決が 0 件の議会があれば空回りなので落とす */
const violations = (check: (pref: LocalPref, rcs: LocalRollCall[]) => string[]): string[] =>
  LOCAL_PREFS.flatMap((pref) => {
    const rcs = publishedRollCalls(pref);
    assert.ok(rcs.length > 0, `${pref}: 採決 0 件`);
    return check(pref, rcs).map((v) => `${pref} ${v}`);
  });
const groupBy = <T>(xs: readonly T[], key: (x: T) => string): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const x of xs) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
  return out;
};

/** 原本の賛成者数の欄と記号の数が合わない採決。PDF の画像を見て確かめたものだけを名指しする */
const KNOWN_MISMATCH = new Set([
  "pref-19-2026-12-20261217-議第22号",
  ...["第21号", "第35号", "第36号", "第37号", "第38号", "第39号", "第40号"].map((n) => `pref-43-2024-09-20241004-知事提出議案${n}`),
]);
test("全会期: meta.json の件数は実ファイルを数え直した値と一致する", () => {
  for (const pref of LOCAL_PREFS) {
    const rcs = publishedRollCalls(pref);
    const meta = publishedMeta(pref);
    const cells = rcs.flatMap((r) => r.votes);
    const { checked, mismatches } = countMismatchesOf(rcs);
    assert.deepEqual(meta.counts, {
      members: publishedRoster(pref).length, rollcalls: rcs.length, cells: cells.length,
      unknownCells: cells.filter((v) => v.value.raw === "不明").length, unmatchedNames: publishedUnmatched(pref).length,
    }, `${pref}/meta.json の counts`);
    assert.deepEqual(meta.countChecked, checked, `${pref}/meta.json の countChecked`);
    assert.deepEqual(mismatches.map((m) => m.rollCallId).filter((id) => !KNOWN_MISMATCH.has(id)), [], `${pref}: 記号の数と公表値が食い違う採決`);
    const perSession = [...groupBy(rcs, (r) => r.sessionId)].map(([id, rs]) => [id, rs.length]).sort();
    assert.deepEqual(meta.sessions.map((s) => [s.sessionId, s.rollcalls]).sort(), perSession, `${pref}/meta.json の sessions`);
    const sessions = JSON.parse(readFileSync(join(DATA, "assemblies", pref, "sessions.json"), "utf-8")) as AssemblySession[];
    assert.deepEqual(sessions.map((s) => [s.id, s.rollcalls]).sort(), perSession, `${pref}/sessions.json`);
  }
});

test("全会期: unmatched.json は memberId が空の票と過不足なく一致する", () => {
  for (const pref of LOCAL_PREFS) {
    const empty = publishedRollCalls(pref).flatMap((r) => r.votes.filter((v) => v.memberId === "").map((v) => `${v.nameText}\t${v.group}\t${r.id}`));
    const listed = publishedUnmatched(pref).flatMap((u) => u.rollCallIds.map((id) => `${u.nameText}\t${u.group}\t${id}`));
    assert.deepEqual(listed.sort(), empty.sort(), pref);
  }
});

test("全会期: 議員ごとの記録は採決の票と 1 票ずつ一致する", () => {
  for (const pref of LOCAL_PREFS) {
    const fromVotes = publishedRollCalls(pref).flatMap((r) => r.votes.filter((v) => v.memberId !== "").map((v) => `${v.memberId} ${r.id} ${JSON.stringify(v.value)}`));
    const fromMembers: string[] = [];
    for (const m of publishedMembers(pref)) {
      const d = JSON.parse(readFileSync(join(DATA, "members", `${m.id}.json`), "utf-8")) as LocalMemberDetail;
      assert.equal(m.counts.rollcalls, d.timeline.length, `${m.id}: members/index.json の採決数`);
      assert.equal(d.counts.rollcalls, d.timeline.length, `${m.id}: members/${m.id}.json の採決数`);
      for (const e of d.timeline) fromMembers.push(`${m.id} ${e.rollCallId} ${JSON.stringify(e.vote)}`);
    }
    const votes = new Set(fromVotes);
    const members = new Set(fromMembers);
    assert.deepEqual(fromVotes.filter((x) => !members.has(x)).slice(0, 5), [], `${pref}: 議員の記録に無い票`);
    assert.deepEqual(fromMembers.filter((x) => !votes.has(x)).slice(0, 5), [], `${pref}: 採決に無い議員の記録`);
    assert.equal(fromMembers.length, fromVotes.length, pref);
  }
});

test("全会期: 同じ議決日の採決には同じ議員が 1 回ずつ並ぶ（列の欠落・重複が無い）", () => {
  assert.deepEqual(violations((_, rcs) => [
    ...rcs.filter((r) => { const ids = r.votes.map((v) => v.memberId).filter((id) => id !== ""); return new Set(ids).size !== ids.length; }).map((r) => `同じ議員が 2 回: ${at(r)}`),
    ...rcs.filter((r) => new Set(r.votes.map((v) => flatName(v.nameText))).size !== r.votes.length).map((r) => `同じ氏名が 2 回: ${at(r)}`),
    ...[...groupBy(rcs, (r) => r.date)].flatMap(([date, rs]) => {
      const rows = groupBy(rs, (r) => r.votes.map((v) => flatName(v.nameText)).sort().join(" "));
      if (rows.size === 1) return [];
      const [common, ...rest] = [...rows.values()].sort((a, b) => b.length - a.length);
      const want = common[0].votes.map((v) => v.nameText);
      return rest.flat().map((r) => {
        const got = r.votes.map((v) => v.nameText);
        return `${date} 欠け [${want.filter((n) => !got.includes(n))}] 余り [${got.filter((n) => !want.includes(n))}]: ${at(r)}`;
      });
    }),
  ]), []);
});

/** 退いた議員は名簿からも消える。名簿に残っているのに列ごと減ったら、読み落としか名簿の取り残し */
test("新しい会期: いまの名簿に居る議員が、前の議決日から列ごと消えていない", () => {
  assert.deepEqual(violations((pref) => {
    const rcs = rosterRollCalls(pref);
    const roster = new Map<string, string>(publishedRoster(pref).map((m) => [m.id, m.name]));
    const days = [...groupBy(rcs, (r) => r.date).values()].map((rs) => rs[0]).sort((a, b) => (a.date < b.date ? -1 : 1));
    return days.flatMap((day, i) => {
      const prev = days[i - 1];
      if (!prev || !isNew(pref, day) || day.votes.length >= prev.votes.length) return [];
      const here = new Set<string>(day.votes.map((v) => v.memberId));
      return prev.votes.filter((v) => roster.has(v.memberId) && !here.has(v.memberId))
        .map((v) => `${v.memberId} ${roster.get(v.memberId)} が ${prev.date} の次の ${day.date} に居ない: ${at(day)}`);
    });
  }), []);
});

/**
 * 議長も投票したか、議長が居ない採決と、原本の議長の欄が空欄の採決（島根 3 件。空欄の議員は `不明` のまま。#1273）。
 * 一次資料を見て確かめたものだけを名指しする。
 * 徳島は議長を票の記号で書かないので `tokushima-published-data.test.ts` が別に見る。
 */
const NO_CHAIR = new Set([
  "pref-05-2026-07-03-20260703-議案第139号", "pref-41-2023-11-teirei-list05990-20231221-－-1",
  "pref-32-2024-09-20240930-議案-議員提出第12号", "pref-32-2024-09-20241009-議案-議員提出第13号",
  "pref-32-2023-09-20231005-議案-第105号",
  // 奈良の再議 2 件。3 分の 2 以上の賛成が要り、議長（岩田国夫）も「○」で投票している
  "pref-29-2024-02-20240325-議員提出議案-議第120号", "pref-29-2024-02-20240325-議員提出議案-議第121号",
]);
test("全会期: 議長は 1 採決に 1 人", () => {
  assert.deepEqual(violations((pref, rcs) => pref === "pref-36" ? [] : rcs.filter((r) => {
    const chairs = r.votes.filter((v) => v.value.raw.startsWith("議")).length;
    return chairs !== (NO_CHAIR.has(r.id) ? 0 : 1);
  }).map(at)), []);
});

test("全会期: 読めなかったセル（`不明`）は 1 採決に 1 つまで。行ごと落ちていない", () => {
  assert.deepEqual(violations((_, rcs) => rcs.map((r) => [r, r.votes.filter((v) => v.value.raw === "不明").length] as const)
    .filter(([, n]) => n > 1).map(([r, n]) => `${n} / ${r.votes.length} セルが不明: ${at(r)}`)), []);
});

test("新しい会期: 不明・凡例の引けない記号・未突合の割合が、測った範囲から急に増えていない", () => {
  assert.deepEqual(violations((pref, rcs) => {
    const rate = (rs: LocalRollCall[], f: (v: LocalRollCall["votes"][number]) => boolean): number => {
      const cells = rs.flatMap((r) => r.votes);
      return cells.length === 0 ? 0 : cells.filter(f).length / cells.length;
    };
    const fresh = rcs.filter((r) => isNew(pref, r));
    const known = rcs.filter((r) => !isNew(pref, r));
    const out: string[] = [];
    for (const [label, f] of [["不明", (v) => v.value.raw === "不明"], ["凡例の引けない記号", (v) => v.value.legend === "抽出不能"]] as [string, (v: LocalRollCall["votes"][number]) => boolean][])
      if (rate(fresh, f) > rate(known, f) + 0.01) out.push(`${label}: ${(100 * rate(fresh, f)).toFixed(2)}%（測った範囲は ${(100 * rate(known, f)).toFixed(2)}%）`);
    // 任期中の辞職・補選は 1 会期に数人。1 割を超えたら、名簿か氏名の読み取りが壊れている
    for (const [date, rs] of groupBy(rosterRollCalls(pref).filter((r) => isNew(pref, r)), (r) => r.date))
      if (rate(rs, (v) => v.memberId === "") > 0.1) out.push(`${date} の未突合が 1 割を超えた: ${at(rs[0])}`);
    return out;
  }), []);
});

/** 県ごとの突合規則（各県の `rollcalls.ts`）。書いていない県は部分列 */
const MATCHER: Partial<Record<LocalPref, typeof matchByExact>> = { "pref-31": matchBySurnamePrefix, "pref-32": matchByExact };

test("全会期: 票の memberId は、氏名を名簿から引き直した相手と一致する", () => {
  assert.deepEqual(violations((pref) => {
    const rcs = rosterRollCalls(pref);
    const members = publishedMembers(pref);
    const match = MATCHER[pref] ?? matchBySubsequence;
    const changes = termChanges(publishedRollCalls(pref));
    // 改選などで新しく載った人は、まだ名簿に居なかった日までの採決では引かない。前の任期までの人は、新しい任期の採決では引かない
    const seatedOn = (date: string) => members.filter((m) => date > (m.notListedOn ?? "") && !(m.lastListedOn && leftBeforeTerm(m.lastListedOn, date, changes)));
    const pairs = new Map(rcs.flatMap((r) => {
      const seated = seatedOn(r.date).map((m) => m.id).join();
      return r.votes.map((v) => [`${v.nameText}\t${v.memberId}\t${seated}`, r] as const);
    }));
    return [...pairs].flatMap(([k, r]) => {
      const [name, id] = k.split("\t");
      const roster = seatedOn(r.date);
      const want = match(name, roster).memberId;
      // 名簿の表記が変わった在職議員を別表で寄せる場合に限り、姓が同じなら引けなくてもよい
      const surname = localNameKey(roster.find((m) => m.id === id)?.name.split(/[\s　]/)[0] ?? "");
      if (want === "" && surname !== "" && localNameKey(name).startsWith(surname)) return [];
      return want === id ? [] : [`${name}: 票は「${id}」、名簿から引くと「${want}」: ${at(r)}`];
    });
  }), []);
});

test("名簿が前の任期のままの県: 新しい任期の票が誰にも付いていない", () => {
  assert.deepEqual(violations((pref, rcs) => {
    const read = new Set(rosterRollCalls(pref));
    return rcs.filter((r) => !read.has(r) && r.votes.some((v) => v.memberId !== "")).map(at);
  }), []);
});

/** 「小川 泰江」が名簿で「小川 やすえ」に変わると、在職の議員から過去の票がまとめて外れる */
test("全会期: 名簿がかな書きにした在職議員から票が外れていない", () => {
  assert.deepEqual(violations((pref) => {
    const rcs = rosterRollCalls(pref);
    const lost = publishedUnmatched(pref).filter((u) => /\p{Script=Han}$/u.test(flatName(u.nameText)));
    const dateOf = new Map(rcs.map((r) => [r.id, r.date]));
    return publishedMembers(pref).flatMap((m) => {
      const parts = /^(\p{Script=Han}+)[\s　]*(\p{Script=Hiragana}+)$/u.exec(m.name);
      if (!parts) return [];
      const surname = localNameKey(parts[1]);
      return lost.filter((u) => localNameKey(u.nameText).startsWith(surname) && u.rollCallIds.some((id) => (dateOf.get(id) ?? "") > (m.notListedOn ?? ""))).map((u) =>
        `${m.id} ${m.name}（${m.counts.rollcalls} 票）に「${u.nameText}」の ${u.rollCallIds.length} 票が寄っていない: ${at(rcs.find((r) => u.rollCallIds.includes(r.id))!)} 名簿 ${m.profileUrl}`);
    });
  }), []);
});

/** 会派の見出しは縦書きなので、読む向きを誤ると「新政みえ」が「えみ政新」になる */
test("全会期: 字の並びだけが違う会派名が無い", () => {
  assert.deepEqual(violations((_, rcs) => {
    const names = new Map<string, LocalRollCall[]>();
    for (const r of rcs) for (const g of new Set(r.votes.map((v) => v.group))) names.set(g, [...(names.get(g) ?? []), r]);
    return [...groupBy([...names.keys()], (g) => [...g].sort().join(""))].filter(([, gs]) => gs.length > 1).flatMap(([, gs]) => {
      const [common, ...rest] = gs.sort((a, b) => names.get(b)!.length - names.get(a)!.length);
      return rest.map((g) => `「${g}」は「${common}」の並べ替え（${names.get(g)!.length} 採決）: ${at(names.get(g)![0])}`);
    });
  }), []);
});

const ORIGIN: Record<LocalPref, string> = {
  "pref-02": "https://www.pref.aomori.lg.jp", "pref-04": "https://www.pref.miyagi.jp", "pref-05": "https://pref.akita.gsl-service.net",
  "pref-19": "https://www.pref.yamanashi.jp", "pref-24": "https://www.pref.mie.lg.jp", "pref-25": "https://www.shigaken-gikai.jp", "pref-29": "https://www.pref.nara.lg.jp",
  "pref-31": "https://www.pref.tottori.lg.jp", "pref-32": "https://www.pref.shimane.lg.jp", "pref-36": "https://www.pref.tokushima.lg.jp",
  "pref-39": "https://gikai.pref.kochi.lg.jp", "pref-41": "https://www.pref.saga.lg.jp",
  "pref-43": "https://www.pref.kumamoto.jp",
  "pref-10": "https://www.pref.gunma.jp",
  "pref-44": "https://www.pref.oita.jp",
  "pref-47": "https://www.pref.okinawa.lg.jp",
};

test("全会期: 出典は https で、その議会の公式ホストにあり、meta.json の sources に載っている", () => {
  for (const pref of LOCAL_PREFS) {
    const meta = publishedMeta(pref);
    const listed = new Set(meta.sources.map((s) => s.url));
    const used = new Set([...publishedRollCalls(pref).map((r) => r.sourceUrl), ...meta.sessions.flatMap((s) => [s.pdfUrl, ...(s.pdfUrls ?? [])])]);
    assert.deepEqual([...used].filter((u) => !listed.has(u)), [], `${pref}: sources に無い出典`);
    const all = [...listed, ...used, ...meta.sessions.map((s) => s.sourceUrl)].map((u) => new URL(u));
    assert.deepEqual([...new Set(all.map((u) => u.origin))], [ORIGIN[pref]], `${pref}: 公式ホストでない出典`);
  }
});

test("名簿: 全員に選挙区・会派・かながあり、id が重ならず、人数と掲載日が測ったときから飛んでいない", () => {
  for (const pref of LOCAL_PREFS) {
    const ms = publishedMembers(pref);
    const { members, rosterAsOf } = MEASURED[pref];
    const seated = publishedRoster(pref).length;
    assert.ok(rosterSizeIsPlausible(seated, members), `${pref}: 名簿 ${seated} 人（測ったとき ${members} 人）`);
    assert.equal(new Set(ms.map((m) => m.id)).size, ms.length, `${pref}: id の重複`);
    assert.deepEqual(ms.filter((m) => m.name === "" || m.district === "" || m.group === "").map((m) => m.id), [], `${pref}: 氏名・選挙区・会派が空`);
    // 青森と秋田の名簿のページにはふりがなが無い。推定で埋めていないことを見る
    const noKana = pref === "pref-02" || pref === "pref-05";
    assert.deepEqual(ms.filter((m) => (m.kana === "") !== noKana).map((m) => m.name), [], `${pref}: かな`);
    const asOf = publishedMeta(pref).rosterAsOf;
    assert.match(asOf, /^\d{4}-\d{2}-\d{2}$/, `${pref}: rosterAsOf`);
    assert.ok(asOf >= rosterAsOf, `${pref}: 名簿の日付が戻った（${rosterAsOf} → ${asOf}）`);
  }
});
