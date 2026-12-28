import type { House, Member, MemberId } from "@seiji-kiroku/shared";
import { indexByName, resolveMember, type NameIndex } from "./match-votes.ts";
import type { CommitteeRoster } from "./sources/kokkai-committee.ts";

/** 会議録の出席委員欄に会派は書かれていないので group は常に空。 */
export interface UnmatchedCommitteeMember {
  kind: "committee";
  nameText: string;
  group: string;
  meetingId: string;
}

/**
 * 1 人 × 1 回次 × 1 委員会 × 1 役職の出席の記録（#244）。
 *
 * **在任期間ではない。** 出席委員欄は欠席した日を載せず、就任日・退任日も書かないので、
 * 「firstDate から lastDate までその役職だった」とは言えない（PO の判断）。持つのは出席した会議の事実だけ。
 */
export interface MatchedCommitteeRole {
  memberId: MemberId;
  /** 空白と「君」を除いた出席委員欄の原文。 */
  nameText: string;
  session: number;
  house: House;
  /** 会議名から号を落とした原文（「内閣委員会」「憲法審査会」）。 */
  committee: string;
  /** 出席委員欄の役職の原文（「委員長」「理事」「委員」「幹事」「会長」「委員長代理理事」など）。 */
  role: string;
  meetings: number;
  /** **就任日ではない。** */
  firstDate: string;
  /** **退任日ではない。** */
  lastDate: string;
  firstMeetingId: string;
  lastMeetingId: string;
  /** firstDate の会議録の URL。 */
  sourceUrl: string;
}

/**
 * 名簿は会議の院のものだけを引く。`resolveMember` に `{ session, date }` を渡さないと在職を確認できず
 * 候補がゼロになる（#230）。会派が無いので同姓同名は絞れず unmatched に落とす（推測で紐づけない。
 * match-shugiin-bills / match-attendance と同じ条件）。
 * 役職が変われば別の行にする（委員から理事への変化は事実なので丸めない）。
 */
export function matchCommitteeRoles(
  rosters: readonly CommitteeRoster[],
  members: readonly Member[],
): { entries: MatchedCommitteeRole[]; unmatched: UnmatchedCommitteeMember[] } {
  const index: Partial<Record<House, NameIndex>> = {};
  const indexFor = (house: House): NameIndex => (index[house] ??= indexByName(members.filter((m) => m.house === house)));
  const byKey = new Map<string, MatchedCommitteeRole>();
  const unmatched: UnmatchedCommitteeMember[] = [];

  for (const roster of rosters) {
    const committee = committeeName(roster.meeting);
    for (const rm of roster.members) {
      const member = resolveMember(indexFor(roster.house), rm.nameText, undefined, { session: roster.session, date: roster.date });
      if (!member) {
        unmatched.push({ kind: "committee", nameText: rm.nameText, group: "", meetingId: roster.id });
        continue;
      }
      const key = `${member.id} ${roster.session} ${committee} ${rm.role}`;
      const prev = byKey.get(key);
      if (prev === undefined) {
        byKey.set(key, {
          memberId: member.id, nameText: rm.nameText, session: roster.session, house: roster.house,
          committee, role: rm.role, meetings: 1,
          firstDate: roster.date, lastDate: roster.date,
          firstMeetingId: roster.id, lastMeetingId: roster.id,
          sourceUrl: roster.sourceUrl,
        });
        continue;
      }
      prev.meetings += 1;
      // 会議録の取得順は日付順とは限らない。
      if (meetingOrder(roster, prev.firstDate, prev.firstMeetingId) < 0) {
        prev.firstDate = roster.date;
        prev.firstMeetingId = roster.id;
        prev.sourceUrl = roster.sourceUrl;
        prev.nameText = rm.nameText;
      }
      if (meetingOrder(roster, prev.lastDate, prev.lastMeetingId) > 0) {
        prev.lastDate = roster.date;
        prev.lastMeetingId = roster.id;
      }
    }
  }

  // 取得順（API のページ順）に依存させない。
  const entries = [...byKey.values()].sort((a, b) =>
    cmp(a.memberId, b.memberId) || a.session - b.session || cmp(a.committee, b.committee) || cmp(a.role, b.role));
  return { entries, unmatched };
}

/**
 * 「内閣委員会 第25号」「厚生労働委員会 閉会後第4号」から号を落とす。
 * `parseCommitteeRosterPage` が `nameOfMeeting` と `issue` を半角空白で繋いだものを受ける。
 */
export function committeeName(meeting: string): string {
  const i = meeting.indexOf(" ");
  return (i < 0 ? meeting : meeting.slice(0, i)).trim();
}

/**
 * コードポイント順。`localeCompare` は実行環境の ICU ロケールで日本語の委員会名の順が入れ替わる
 * （`ja-JP` は読み順で 憲法 < 内閣 < 予算、`en-US` はコードポイント順で 予算 < 内閣 < 憲法）。
 * 2026-08-25 に手元と CI で並びが食い違って見つかった。
 */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 日付順。同日は speechID で安定させる。 */
const meetingOrder = (r: CommitteeRoster, date: string, id: string): number => cmp(r.date, date) || cmp(r.id, id);
