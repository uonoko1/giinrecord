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
