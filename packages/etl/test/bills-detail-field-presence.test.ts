import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Bill, BillSummary } from "@seiji-kiroku/shared";
import { billFieldProblems } from "./bill-field-rules.ts";

/**
 * 公開している議案の個票から、項目が消えていないこと（#1266）。
 *
 * 2026-10 のデータ PR 3 本で、継続審議の議案から result 18 件・received 16 件・referral 4 件が消えた。
 * 議案の件数は 1 件も動かず、どれも省略できる項目なので `validateDataset` も通った。
 *
 * - `lostBillFields`（日次 ETL）は前回の出力と比べ、1 件でも消えたら止める。前回の出力が壊れていると気づけない。
 * - ここは前回の出力に頼らず、議案の種別・審議状況と、回次ごとの下限で見る。
 *
 * 以前は全件の件数を「ちょうど」で固定していたので、会期中に議案が 1 件増えるたびに日次のデータ PR が赤になる形だった（#1643）。
 */
const DATA = fileURLToPath(new URL("../../../data/", import.meta.url));

/** 個票に現れてよい項目。ここに無い項目が出たら、過去の回次にも遡って取ってから足す（#1190）。 */
const KNOWN_FIELDS = [
  "house", "id", "kind", "kindText", "mergedIds", "number", "received", "referral", "result", "session", "shugiinGroupStance", "sourceUrl",
  "status", "submitterGroups", "submitterNames", "submitterText", "submitters", "supporterNames", "supporters", "title",
];

const index = JSON.parse(await readFile(`${DATA}bills/index.json`, "utf-8")) as BillSummary[];
const bills = await Promise.all(index.map(async (s) => JSON.parse(await readFile(`${DATA}bills/${s.session}/${s.id}.json`, "utf-8")) as Bill));

const next = Math.max(...bills.map((b) => b.session)) + 1;
/** 第222回の議案を写して、次の回次の議案を作る。半分は審議の途中（結果・会派の態度・受理日・付託がまだ無い）。 */
function nextSession(): Bill[] {
  return bills.filter((b) => b.session === 222).map((b, i) => {
    const copy = { ...b, id: b.id.replace("222-", `${next}-`), session: next };
    if (i % 2 === 0) return copy;
    const { result: _result, shugiinGroupStance: _stance, received: _received, referral: _referral, ...rest } = copy;
    return { ...rest, status: "衆議院で審議中" };
  });
}
const without = (field: string, when: (b: Bill) => boolean, from: readonly Bill[]): Bill[] =>
  from.map((b) => (when(b) ? Object.fromEntries(Object.entries(b).filter(([k]) => k !== field)) as unknown as Bill : b));

test("#1266 公開している議案の個票から、項目が消えていない", () => {
  assert.ok(bills.length > 0, "bills/index.json が空（0 件を見て緑になっていないこと。#757）");
  assert.deepEqual([...new Set(bills.flatMap((b) => Object.keys(b)))].sort(), KNOWN_FIELDS);
  assert.deepEqual(billFieldProblems(bills), []);
});

/** 予算の組替え動議や修正案は、同じ回次に同じ件名で 2 件出ることがありうるので見ない。ここの種別は、年度と「その１」などの分冊が件名に入る。 */
const ONE_PER_TITLE = ["決算", "国有財産", "ＮＨＫ決算", "承諾"];

test("#1644 持ち越された決算・国有財産・承諾が、別の議案として並んでいない", () => {
  const rows = bills.filter((b) => b.number === undefined && ONE_PER_TITLE.includes(b.kindText ?? b.kind));
  assert.ok(rows.length >= 116, `番号の無い議案が ${rows.length} 件しか無い`);
  const key = (b: Bill) => `${b.session} ${b.kindText} ${b.title}`;
  const seen = new Set<string>();
  const repeated = rows.filter((b) => seen.size === seen.add(key(b)).size);
  assert.deepEqual(repeated.map((b) => `${key(b)} ${b.sourceUrl}`), []);
});

test("#1643 次の回次の議案が増えても、審議の途中の議案が在っても、問題にしない", () => {
  const added = nextSession();
  assert.ok(added.length >= 52 && added.some((b) => !b.result), `増やした議案 ${added.length} 件`);
  assert.deepEqual(billFieldProblems([...bills, ...added]), []);
});

test("#1266 議案が増えるのと同時に項目が消えたら、どの項目でも、どの回次でも名指しで落ちる", () => {
  const grown = [...bills, ...nextSession()];
  for (const field of KNOWN_FIELDS.filter((f) => !["id", "kind", "session"].includes(f))) {
    assert.notDeepEqual(billFieldProblems(without(field, () => true, grown)), [], `${field} を全部消しても気づかない`);
  }
  for (const field of ["result", "referral", "received", "shugiinGroupStance"]) {
    for (const session of [217, next]) {
      const problems = billFieldProblems(without(field, (b) => b.session === session, grown));
      assert.ok(problems.some((p) => p.includes(field)), `第${session}回の ${field} を消しても気づかない`);
    }
    const one = grown.find((b) => b.session === 217 && b.status === "成立")!;
    assert.notDeepEqual(billFieldProblems(without(field, (b) => b.id === one.id, grown)), [], `${one.id} の ${field} だけを消しても気づかない`);
  }
  assert.ok(billFieldProblems(grown.filter((b) => b.session !== 200)).some((p) => p.startsWith("第200回提出の議案で 件数")), "第200回の議案が丸ごと消えても気づかない");
});
