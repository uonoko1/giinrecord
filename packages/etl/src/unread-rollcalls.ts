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
    unread.push(...(await listNominations(session)).filter((item) => !known.has(item.href)));
    for (const item of await listRollCalls(session)) {
      if (!known.has(item.href) && standingVoteNote(await fetchText(item.href)) === undefined) unread.push(item);
    }
  }
  return unread;
}
