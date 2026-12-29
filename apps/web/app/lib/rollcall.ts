/** 採決ページの並べ替えだけを持つ。票の良し悪しは判定しない。 */
import type { RollCall } from "./data-contract";

type Group = RollCall["groups"][number];
type Vote = RollCall["votes"][number];

/** 同数の会派は公表された順のまま（sort は安定）。 */
export function groupsBySize(groups: readonly Group[]): Group[] {
  return [...groups].sort((a, b) => b.size - a.size);
}

export function votesByGroup(votes: readonly Vote[]): Map<string, Vote[]> {
  const map = new Map<string, Vote[]>();
  for (const v of votes) {
    const list = map.get(v.group);
    if (list) list.push(v);
    else map.set(v.group, [v]);
  }
  return map;
}

/** 票には在るが会派別集計に無い会派。呼び出し側は落とさず「集計なし」として出す。 */
export function unlistedGroups(groups: readonly Group[], votes: readonly Vote[]): string[] {
  const listed = new Set(groups.map((g) => g.group));
  return [...new Set(votes.map((v) => v.group))].filter((g) => !listed.has(g));
}

/** 同日は id 降順。ETL の byDateDesc・議員 timeline と同じ規則。 */
export function sortByDateDesc<T extends { id: string; date: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

export function sessionsDesc(rows: readonly { session: number }[]): number[] {
  return [...new Set(rows.map((r) => r.session))].sort((a, b) => b - a);
}
