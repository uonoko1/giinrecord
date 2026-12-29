import type { Member, MemberId, Question } from "@seiji-kiroku/shared";
import { indexByName, resolveMember } from "./match-votes.ts";
import { rosterCoveredSessions } from "./match-shugiin-bills.ts";

/** `data/unmatched.json` の1行（運用者が確認する）。group は衆院 経過ページの会派名で、参院の詳細ページには会派が無いので空。 */
export interface UnmatchedQuestionSubmitter {
  kind: "question";
  nameText: string;
  group: string;
  questionId: string;
}

/**
 * 質問主意書の提出者を名簿に名寄せする（Issue #106）。正規化と同姓同名の扱いは matchVotes と同じ resolveMember。
 * 参院名簿は回次ごとにあるので辞職した旧議員も紐づくが、会派が無いので同姓同名は絞れない。
 * 衆院名簿は「現在」の1回次分しか無い（#71）。覆わない回次の質問は紐づけず unmatched にも出さない
 * （matchShugiinBills と同じ。推測も確認表の汚染も避ける）。
 * submitterNames は成否に関係なく残り、submitters は紐づいた人だけ。
 */
export function matchQuestions(questions: readonly Question[], members: readonly Member[]): { questions: Question[]; unmatched: UnmatchedQuestionSubmitter[] } {
  const roster = { sangiin: members.filter((m) => m.house === "sangiin"), shugiin: members.filter((m) => m.house === "shugiin") };
  const index = { sangiin: indexByName(roster.sangiin), shugiin: indexByName(roster.shugiin) };
  const shugiinCovered = rosterCoveredSessions(roster.shugiin);
  const rosterCovers = (q: Question) => roster[q.house].length > 0 && (q.house === "sangiin" || shugiinCovered.has(q.session));

  const unmatched: UnmatchedQuestionSubmitter[] = [];
  const out = questions.map((q) => {
    if (!rosterCovers(q)) return { ...q };
    const ids: MemberId[] = [];
    for (const nameText of q.submitterNames) {
      const member = resolveMember(index[q.house], nameText, q.group, { session: q.session, date: q.date });
      if (member) ids.push(member.id);
      else unmatched.push({ kind: "question", nameText, group: q.group ?? "", questionId: q.id });
    }
    return ids.length ? { ...q, submitters: ids } : { ...q };
  });
  return { questions: out, unmatched };
}
