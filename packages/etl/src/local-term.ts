import type { LocalRollCall } from "@seiji-kiroku/shared";
import { localNameKey, mayMean } from "./sources/local/name-match.ts";

/** 任期の替わり目。どちらも公表された議決日で、選挙の日ではない */
export interface TermChange { lastDay: string; firstDay: string }

/**
 * 続く 2 つの議決日で、消えた氏名と現れた氏名がどちらもこの数以上なら、任期が替わったとみなす。
 * 公開中の 16 県 464 の議決日（2026-12-31）で、任期の途中の最大は 3（滋賀の氏名の表記替え。人の入れ替わりでは 2）。
 * 2023 年の選挙で測れた 8 県の最小は 4（佐賀。`local-assemblies.ts` の「16 県の境」の表）。
 * 途中の表記替えなどで超えても、名簿が新しいほうの議決日に合っていれば `rosterBehind` は何も言わない。
 */
const MIN_TURNOVER = 4;

const namesByDay = (rollCalls: readonly LocalRollCall[]): [string, Set<string>][] => {
  const days = new Map<string, Set<string>>();
  for (const { date, votes } of rollCalls) {
    const names = days.get(date) ?? new Set();
    for (const v of votes) names.add(localNameKey(v.nameText));
    days.set(date, names);
  }
  return [...days].sort(([a], [b]) => (a < b ? -1 : 1));
};

/** 任期の替わり目を古い順に返す。根拠は表決に並ぶ氏名だけで、選挙の日付を外から持ち込まない。 */
export function termChanges(rollCalls: readonly LocalRollCall[]): TermChange[] {
  const days = namesByDay(rollCalls);
  return days.slice(1).flatMap(([firstDay, names], i) => {
    const [lastDay, before] = days[i];
    const turnover = Math.min([...names].filter((n) => !before.has(n)).length, [...before].filter((n) => !names.has(n)).length);
    return turnover >= MIN_TURNOVER ? [{ lastDay, firstDay }] : [];
  });
}

/** 名簿に最後に載っていた日から `date` までに、任期が替わったか。替わっていれば、`date` の票はその人のものと言えない。 */
export const leftBeforeTerm = (lastListedOn: string, date: string, changes: readonly TermChange[]): boolean =>
  changes.some(({ firstDay }) => lastListedOn < firstDay && firstDay <= date);

/**
 * 名簿がまだ前の任期のままなら、その替わり目を返す。県が名簿のページを直すより先に、新しい任期の採決を公表した月に起きる。
 * 名簿が、いちばん新しい議決日の氏名より、前の任期の最後の議決日の氏名に合うかで決める。
 */
export function rosterBehind(roster: readonly { name: string }[], rollCalls: readonly LocalRollCall[]): TermChange | undefined {
  const change = termChanges(rollCalls).at(-1);
  if (!change) return undefined;
  const days = namesByDay(rollCalls);
  const misfit = (names: Set<string>) =>
    [...names].filter((n) => !roster.some((m) => mayMean(n, m.name))).length + roster.filter((m) => ![...names].some((n) => mayMean(n, m.name))).length;
  return misfit(days.at(-1)![1]) > misfit(new Map(days).get(change.lastDay)!) ? change : undefined;
}
