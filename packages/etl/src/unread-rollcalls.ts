import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { BillSummary } from "@seiji-kiroku/shared";
import { fetchText } from "./fetch.ts";
import { readRollCallIndex } from "./sessions.ts";
import { carriedMisfiled } from "./session-dates.ts";
import { readNominations } from "./nominations.ts";
import { listNominations } from "./sources/sangiin-nominations.ts";
import { listRollCalls, standingVoteNote, type RollCallListItem } from "./sources/sangiin-votes.ts";

/**
 * 参院の投票結果一覧に在るのに `data/` に無い採決と、内閣総理大臣の指名。個人票の無い起立採決と、会期に合わず載せない採決は除く。
 * ETL は読めないページを飛ばして続けるので、公開したあとにここで照合する。
 */
export async function unreadRollCalls(dataDir: string, sessions: readonly number[]): Promise<RollCallListItem[]> {
  const known = new Set([...(await readRollCallIndex(dataDir)), ...(await readNominations(dataDir)), ...(await carriedMisfiled(dataDir, sessions))].map((rc) => rc.sourceUrl));
  const unread: RollCallListItem[] = [];
  for (const session of sessions) {
    let nominations: RollCallListItem[];
    try {
      nominations = await listNominations(session);
    } catch (err) {
      if (!(err instanceof Error && err.message.startsWith("HTTP 404 ")) || (await hasVotes(dataDir, session, known))) throw err;
      console.warn(`::warning::第${session}回の参議院の投票結果一覧がまだ無い。成立した議案も無いので、採決の前とみなす（${err.message}）`);
      continue;
    }
    unread.push(...nominations.filter((item) => !known.has(item.href)));
    for (const item of await listRollCalls(session)) {
      if (!known.has(item.href) && standingVoteNote(await fetchText(item.href)) === undefined) unread.push(item);
    }
  }
  return unread;
}

/** その回次に参院の採決があったと分かるか。載せた採決か、成立した議案が在れば、一覧が無いのは採決の前だからではない。 */
async function hasVotes(dataDir: string, session: number, known: ReadonlySet<string>): Promise<boolean> {
  if ([...known].some((url) => url.includes(`/touhyoulist/${session}/`))) return true;
  const bills = JSON.parse(await readFile(join(dataDir, "bills", "index.json"), "utf8")) as BillSummary[];
  return bills.some((b) => b.session === session && b.status === "成立");
}
