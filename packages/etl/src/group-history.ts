import type { Member, MemberTerm } from "@seiji-kiroku/shared";

/** 未統合の term（sessionTo が無い）は sessionFrom の 1 回次だけを覆う。 */
const lastSession = (t: MemberTerm): number => t.sessionTo ?? t.sessionFrom;

/**
 * 第 session 回の採決・発言に効いている名簿の term。
 *
 * 参院の議員一覧は会期後のスナップショット（第217回の名簿は選挙後の 2025-07-31 時点）なので、
 * 第 N 回に最も近い事実は第 N 回の名簿。会期中に辞職・任期満了した議員はそこに載らないため、
 * 手元で最も新しい過去の回次の名簿に落ちる。後の回次の名簿しか無ければ undefined。会派移動の時期を推定することはしない。
 * 日付でなく回次で引くのは、名簿に日付が無く、回次→会期の対応表を持ち込むと推定が混じるため。
 */
export function groupAt(member: Member, session: number): MemberTerm | undefined {
  let latestPast: MemberTerm | undefined;
  for (const t of member.terms) {
    const to = lastSession(t);
    if (t.sessionFrom <= session && session <= to) return t;
    if (to < session && (latestPast === undefined || to > lastSession(latestPast))) latestPast = t;
  }
  return latestPast;
}

/**
 * その日の会派の候補。1 つなら決まっている。2 つなら、変わる前と後のどちらか決められない日。
 * 衆院の term は回次の最後の会派しか持たないので、会期の途中で移った人は `groupChanges` の日付で引く。
 */
export function groupsOn(member: Member, session: number, date?: string): string[] {
  const term = groupAt(member, session);
  if (!term) return [];
  const changes = member.groupChanges ?? [];
  if (changes.length === 0) return [term.group];
  if (date === undefined) return [...new Set(changes.flatMap((c) => [c.to, c.from]))];
  for (const c of changes) {
    if (date >= c.firstSeen) return [c.to];
    if (c.lastSeen === undefined || date > c.lastSeen) return [c.to, c.from];
  }
  return [changes[changes.length - 1].from];
}
