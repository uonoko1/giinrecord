import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RollCall } from "@seiji-kiroku/shared";
import { stableJson } from "./json.ts";
import { decisionOfResult, readRollCallIndex } from "./sessions.ts";
import { type BillListItem, fetchBills, matchBillResults, normalizeTitle, toBillDecisions, type UnmatchedBill } from "./sources/sangiin-bills.ts";

/** 採決と件名が同じ議案。件名の合わない採決（人事案件・決算・懲罰）が残る回次は、法律案と条約のほかも読む。 */
function pagesFor(rollCalls: readonly RollCall[], items: readonly BillListItem[]): BillListItem[] {
  const listed = new Set(items.map((i) => normalizeTitle(i.title)));
  const voted = new Set(rollCalls.map((rc) => normalizeTitle(rc.title)));
  const allListed = [...voted].every((title) => listed.has(title));
  return items.filter((i) => voted.has(normalizeTitle(i.title)) || !(allListed || /^(?:法律案|条約)/.test(i.category)));
}

/**
 * 1 つの回次の採決に、参院の議案ページの URL を付ける。議決の語がまだ無い採決には、それも足し、照合できていない採決の一覧から外す。
 * 公開中の議決の語と議案ページの語が違う採決には、何もしない。
 */
export async function linkBillPages(dataDir: string, session: number, fetch: typeof fetchBills = fetchBills): Promise<{ rollCalls: number; linked: number }> {
  const dir = join(dataDir, "rollcalls", String(session));
  // `h` は衆議院の記名投票（会議録）。参院の議案ページは付かない
  const files = (await readdir(dir)).filter((name) => /-v\d+\.json$/.test(name)).map((name) => join(dir, name));
  const rollCalls = await Promise.all(files.map(async (file) => JSON.parse(await readFile(file, "utf8")) as RollCall));
  const bills = await fetch(session, (items) => pagesFor(rollCalls, items));
  const { results } = matchBillResults(rollCalls, toBillDecisions(bills));

  const summaries = await readRollCallIndex(dataDir);
  let linked = 0;
  for (const [i, rollCall] of rollCalls.entries()) {
    const summary = summaries.find((s) => s.id === rollCall.id);
    const found = results.get(rollCall.id);
    if (!summary || !found) continue;
    const published = decisionOfResult(summary.result);
    if (published === undefined) summary.result = `${found.decision}（${summary.result}）`;
    else if (published !== found.decision) continue;
    if (!found.billUrl) continue;
    await writeFile(files[i], stableJson({ ...rollCall, billUrl: found.billUrl }));
    linked++;
  }
  await writeFile(join(dataDir, "rollcalls", "index.json"), stableJson(summaries));

  const unmatchedFile = join(dataDir, "unmatched-bills.json");
  const unmatched = JSON.parse(await readFile(unmatchedFile, "utf8")) as UnmatchedBill[];
  await writeFile(unmatchedFile, stableJson(unmatched.filter((u) => !results.has(u.rollCallId))));
  return { rollCalls: rollCalls.length, linked };
}
