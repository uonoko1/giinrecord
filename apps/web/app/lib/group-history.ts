import type { MemberDetail } from "./data-contract";
import { formatDate } from "./format";

export interface GroupStep {
  group: string;
  /** その会派だったと一次資料で確かめた時 */
  when: string;
}

/** 衆議院。名簿の書き方だけが変わった会派（中道改革連合・無所属 → 中道）も `terms` では別の会派になるので、改称を除いた `groupChanges` だけで言う。 */
function datedSteps(changes: NonNullable<MemberDetail["groupChanges"]>): GroupStep[] {
  return changes.flatMap(({ from, to, lastSeen, firstSeen }, i) => {
    const until = changes[i - 1]?.lastSeen;
    const seen = until && until !== firstSeen ? `${formatDate(firstSeen)} と ${formatDate(until)}` : formatDate(firstSeen);
    const latest = { group: to, when: i === 0 ? `${formatDate(firstSeen)} から` : seen };
    const isOldest = i === changes.length - 1;
    return isOldest ? [latest, { group: from, when: lastSeen ? `${formatDate(lastSeen)} まで` : "その前" }] : [latest];
  });
}

/** 参議院。国会ごとの名簿の会派。同じ会派のまま選挙区や任期だけが変わった行はまとめる。 */
function sessionSteps(terms: MemberDetail["terms"]): GroupStep[] {
  const spans: { group: string; from: number; to: number }[] = [];
  for (const { group, sessionFrom, sessionTo = sessionFrom } of terms) {
    const newer = spans[spans.length - 1];
    if (newer?.group === group) newer.from = sessionFrom;
    else spans.push({ group, from: sessionFrom, to: sessionTo });
  }
  return spans.map(({ group, from, to }) => ({ group, when: from === to ? `第${from}回国会` : `第${from}回〜第${to}回国会` }));
}

/** 会派が変わった人の、新しい順の会派。変わっていなければ空。 */
export function groupHistory({ house, terms, groupChanges = [] }: Pick<MemberDetail, "house" | "terms" | "groupChanges">): GroupStep[] {
  const steps = house === "shugiin" ? datedSteps(groupChanges) : sessionSteps(terms);
  return steps.length > 1 ? steps : [];
}
