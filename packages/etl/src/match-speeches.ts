import type { Member, Speech } from "@seiji-kiroku/shared";
import { indexByName, resolveMember } from "./match-votes.ts";

/** 名寄せできなかった発言者表記。`data/unmatched.json` の1行（運用者が確認する）。 */
export interface UnmatchedSpeech {
  nameText: string;
  group: string;
  speechId: string;
  /** `/coverage` が回次ごとに数える（Issue 370）。speechId から復元せず、会議録 API のレコードの回次を持つ。 */
  session: number;
}

/**
 * 発言の突合に渡す名簿。両院ぶんを 1 つに並べる（Issue #313）。
 *
 * 会議録は会議の院で分かれるが、発言者はその院の議員とは限らない（他院の議員の大臣・副大臣としての答弁、
 * 連合審査会）。院で名簿を分けると、他院の議員の発言が丸ごと落ちる。
 *
 * 名簿を足しても resolveMember の守りは緩まない。衆院名簿は「現在」の 1 回次分しか無い（#71）ので、
 * それが覆わない回次の発言は在職を確認できず（#230）unmatched に残る。両院には同姓同名が実在するが、
 * 会派（groupAt）で 1 人に絞れなければ紐づけない。
 */
export function speechRosters(sangiin: readonly Member[], shugiin: readonly Member[]): Member[] {
  return [...sangiin, ...shugiin];
}

/**
 * 発言者名＋会派で Speech を名簿に突合し memberId を埋める。規則は matchVotes と同じ resolveMember。
 *
 * 在職の確認には発言そのものの `session` / `date` を使う（#230）。取得時に指定した回次は発言の回次と
 * 違いうるし、引き継ぎ行の再突合にも発言の回次が要る。
 *
 * position（議長・大臣など）があって名簿にいない発言者は、他院議員の大臣や政府参考人で名簿に無いのが正常なので
 * unmatched にしない。position が無く名簿にもいなければ、表記ゆれ・名簿の欠落として unmatched に載せる。
 */
export function matchSpeeches(speeches: readonly Speech[], members: readonly Member[]): { speeches: Speech[]; unmatched: UnmatchedSpeech[] } {
  const index = indexByName(members);
  const unmatched: UnmatchedSpeech[] = [];
  const out = speeches.map((s) => {
    const member = resolveMember(index, s.speakerText, s.group, { session: s.session, date: s.date });
    if (member) return { ...s, memberId: member.id };
    if (!s.position) unmatched.push({ nameText: s.speakerText, group: s.group ?? "", speechId: s.id, session: s.session });
    return { ...s };
  });
  return { speeches: out, unmatched };
}
