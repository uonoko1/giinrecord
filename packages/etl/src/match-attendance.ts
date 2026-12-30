import type { Member, MemberId } from "@seiji-kiroku/shared";
import { indexByName, resolveMember } from "./match-votes.ts";
import type { CommitteeMeeting } from "./sources/kokkai-attendance.ts";

/** `data/unmatched.json` の1行。会議録の出席者欄に会派は無いので group は空。 */
export interface UnmatchedAttendee {
  kind: "attendance";
  nameText: string;
  group: string;
  meetingId: string;
}

/** 1 人 × 1 会議。 */
export interface MatchedAttendance {
  memberId: MemberId;
  /** 出席者欄の氏名から空白と「君」を除いたもの。 */
  nameText: string;
  session: number;
  meetingId: string;
  meeting: string;
  date: string;
  role: "発議者";
  bills: CommitteeMeeting["bills"];
  sourceUrl: string;
}

/**
 * 出席者欄に会派が無いので、同姓同名は絞れず unmatched に落とす（推定しない）。
 * 出力を Bill.submitters に流さない。出席した発議者は発議者全員ではない。
 */
export function matchAttendance(meetings: readonly CommitteeMeeting[], members: readonly Member[]): { entries: MatchedAttendance[]; unmatched: UnmatchedAttendee[] } {
  const index = indexByName(members.filter((m) => m.house === "sangiin"));
  const entries: MatchedAttendance[] = [];
  const unmatched: UnmatchedAttendee[] = [];
  for (const mt of meetings) {
    for (const a of mt.attendees) {
      const member = resolveMember(index, a.nameText, undefined, { session: mt.session, date: mt.date });
      if (member) entries.push({ memberId: member.id, nameText: a.nameText, session: mt.session, meetingId: mt.id, meeting: mt.meeting, date: mt.date, role: a.role, bills: mt.bills, sourceUrl: mt.sourceUrl });
      else unmatched.push({ kind: "attendance", nameText: a.nameText, group: "", meetingId: mt.id });
    }
  }
  return { entries, unmatched };
}
