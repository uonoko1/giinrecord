import type { Member, MemberId, RollCall } from "@seiji-kiroku/shared";
import { groupAt } from "./group-history.ts";
import { matchesGroup } from "./sources/sangiin-groups.ts";

/** 議員ごとの票がある投票。採決（`RollCall`）と、内閣総理大臣の指名（`Nomination`）。 */
type Ballot = Pick<RollCall, "id" | "session" | "date"> & { votes: { memberId: MemberId; nameText: string; group: string }[] };

/** 名寄せできなかった氏名表記。`data/unmatched.json` の1行（運用者が確認する）。`rollCallId` は採決か指名の投票の id。 */
export interface Unmatched {
  nameText: string;
  group: string;
  rollCallId: string;
}

/**
 * 1人に紐づいたが、採決ページの会派がその議員のどの回次の名簿の会派とも一致しなかった票。
 * `data/group-mismatch.json` の1行（#24。docs/DATA_CONTRACT.md）。観測された差異の記録であって、会派移動の推定ではない。
 */
export interface GroupMismatch {
  memberId: MemberId;
  nameText: string;
  /** 投票結果ページの会派（原文）。 */
  voteGroup: string;
  /** 採決の回次に効いている名簿の会派（groupAt）。効いている名簿が無ければ手元の全会派を "/" で連結。 */
  rosterGroup: string;
  rollCallId: string;
}

/**
 * 旧字体・異体字の吸収は最小限（参院名簿と投票ページで実際にぶれうる文字だけ）。
 * 増やすときはテスト（match-votes.test.ts）のテーブルに1行足す。
 */
const VARIANTS: Readonly<Record<string, string>> = {
  髙: "高", 﨑: "崎", 德: "徳", 濵: "浜", 邊: "辺", 邉: "辺",
};
const VARIANT_CHARS = new RegExp(`[${Object.keys(VARIANTS).join("")}]`, "g");

/** 突合キー: NFKC 正規化し、空白（全角含む）を除き、異体字を最小限吸収する。 */
export function normalizeName(s: string): string {
  return s.normalize("NFKC").replace(/[\s　]+/g, "").replace(VARIANT_CHARS, (c) => VARIANTS[c] ?? c);
}

/**
 * 投票の氏名表記を名簿に突合して memberId を埋める（#3, #24）。誰に紐づけるかは resolveMember が決め、
 * 決まらなければ memberId は "" のまま unmatched に載せる（例外にしない）。
 *
 * 紐づいた議員の会派がどの回次の名簿とも食い違っても採用し、groupMismatch に載せる。名簿は会期後の
 * スナップショットなので、採決後の改称・移籍で同一人物でも表記が食い違う（第221回: れいわ新選組 →
 * いのちの党。第220回の名簿が「れ新」なら一致扱い）。名簿にいない旧議員が同名の現職に紐づく誤りも
 * 同じ形で現れるので、運用者は data/group-mismatch.json を確認する。
 * 同じ memberId が1採決内に2回出るのはデータ異常なので例外。
 */
export function matchVotes<T extends Ballot>(
  rollCall: T,
  members: readonly Member[],
): { rollCall: T; unmatched: Unmatched[]; groupMismatch: GroupMismatch[] } {
  const byName = indexByName(members);
  const unmatched: Unmatched[] = [];
  const groupMismatch: GroupMismatch[] = [];
  const seen = new Map<MemberId, string>();

  const votes = rollCall.votes.map((vote) => {
    const member = resolveMember(byName, vote.nameText, vote.group, { session: rollCall.session, date: rollCall.date });
    if (!member) {
      unmatched.push({ nameText: vote.nameText, group: vote.group, rollCallId: rollCall.id });
      return { ...vote, memberId: "" };
    }
    const prev = seen.get(member.id);
    if (prev !== undefined) throw new Error(`duplicate memberId ${member.id} in ${rollCall.id}: "${prev}" and "${vote.nameText}"`);
    seen.set(member.id, vote.nameText);
    // 衆院の会議録に会派は無い
    if (vote.group && !inAnyTerm(member, vote.group)) {
      groupMismatch.push({
        memberId: member.id, nameText: vote.nameText, voteGroup: vote.group,
        rosterGroup: groupAt(member, rollCall.session)?.group ?? [...new Set(member.terms.map((t) => t.group))].join("/"),
        rollCallId: rollCall.id,
      });
    }
    return { ...vote, memberId: member.id };
  });
  return { rollCall: { ...rollCall, votes }, unmatched, groupMismatch };
}

/**
 * 記録がいつのものかを表す文脈（#230）。在職の確認にはこの両方を使う。
 * `session` は記録の回次、`date` は記録の日付（ISO。採決日・議案提出日・会議の日）。
 * `date` が無い記録は名簿の覆う回次だけで確認する（任期満了日と比べようがないため）。
 */
export interface RecordAt {
  session: number;
  /** ISO date。無ければ (b) の確認（任期満了日との比較）は行わない */
  date?: string;
}

/**
 * その記録の時点で在職していたことを**名簿（一次資料）から確認できる**か（#230）。
 *
 * 名簿には任期満了日（`to`）はあるが在職開始日にあたる項目が無いので、「その回次に在職していた」ことは
 * 次のどちらかでしか確認できない。どちらでもなければ、氏名が一致しても在職は未確認であり、紐づけない（推定しない）。
 *
 * (a) **名簿がその回次を覆っている**: `sessionFrom <= session <= sessionTo`。
 *     その回次の議員一覧に載っている＝その回次の議員であることが一次資料に書いてある。
 * (b) **より前の回次の名簿に載っていて、任期満了日が記録の日付以後**: `sessionTo < session` かつ `to >= date`。
 *     参院の議員一覧は会期後のスナップショットなので、会期中に辞職・任期満了した議員は次の回次の一覧に載らない
 *     （groupAt の注記と同じ事情）。前の回次の一覧に載っている＝その時点までに既に議員であり、
 *     任期満了日がまだ来ていない＝その日にも任期中である。どちらも名簿に書いてある事実。
 *
 * (b) が「前の回次の名簿」を要求するのが要点。任期満了日だけを見ると、2028年に任期が切れる現職が
 * 1998年の票に「任期満了日 >= 1998年」で通ってしまう。初当選より前かどうかは名簿から分からない。
 */
export function tenureVerified(member: Member, at: RecordAt): boolean {
  return rosterCovers(member, at) || tenureCarriedOver(member, at);
}

/** (a) その回次の議員一覧に載っている（名簿の直接の記載）。 */
function rosterCovers(member: Member, at: RecordAt): boolean {
  return member.terms.some((t) => t.sessionFrom <= at.session && at.session <= (t.sessionTo ?? t.sessionFrom));
}

/** (b) より前の回次の名簿に載っていて、任期満了日が記録の日付以後（名簿の記載からの推論）。 */
function tenureCarriedOver(member: Member, at: RecordAt): boolean {
  return member.terms.some((t) => {
    const to = t.sessionTo ?? t.sessionFrom;
    return to < at.session && at.date !== undefined && !!t.to && t.to >= at.date;
  });
}

/**
 * 氏名表記と会派から名簿の1人を決める（matchVotes / matchSpeeches / matchBills で共通）。
 * 1. 正規化氏名（通称 name / 本名 legalName）が一致する候補を集める
 * 2. **その記録の時点の在職を名簿から確認できない候補を落とす**（#230。`tenureVerified`）。
 *    `at` を渡さない呼び出しは「いつの記録か」が分からず在職を確認しようがないので、候補は残らない
 * 3. 残りが複数なら会派で絞る（同姓同名の分離）。その回次に効いている名簿の会派（groupAt）だけを見る。会派が無ければ絞れない
 * 4. 1人に絞れなければ undefined
 *
 * 2 で落ちた候補は会派が一致していても採らない（#230）。同姓同名の別人に記録が付くのを避けるため、
 * 在職未確認の候補は「候補ですらない」ものとして扱う。落ちた氏名は呼び出し側が unmatched に載せる（記録は失わない）。
 */
export function resolveMember(index: NameIndex, nameText: string, group: string | undefined, at?: RecordAt): Member | undefined {
  if (at === undefined) return undefined;
  const candidates = (index.get(normalizeName(nameText)) ?? []).filter((m) => tenureVerified(m, at));
  if (candidates.length === 1) return candidates[0];
  if (candidates.length === 0) return undefined;
  const byGroup = candidates.filter((m) => inGroupAt(m, group ?? "", at.session));
  if (byGroup.length === 1) return byGroup[0];
  // #320: 会派まで同じ候補が複数残るのは、院を移った議員の 2 行。移る前の行は (b) で残る（参院の `to` は
  // 選挙で決まる任期満了日で、途中で辞職しても消えない）。(a) は直接の記載、(b) は推論なので (a) を採る。
  // (a) を会派より先に効かせると、(a) で立つ会派の違う別人が (b) で立つ正しい候補を押しのける。
  // 会派は名簿の事実で (a)/(b) の別より強いので、会派で 2 人以上に絞れたときだけ (a) を決め手にする。
  // byGroup が空（会派の渡らない match-bills / match-committee / match-shugiin-bills / match-attendance、
  // または会派が一致しない）なら紐づけない。ここで (a) を効かせると会派の違う別人に確信を持って紐づく（#230 を緩めない）。
  if (byGroup.length < 2) return undefined;
  const direct = byGroup.filter((m) => rosterCovers(m, at));
  return direct.length === 1 ? direct[0] : undefined;
}

export type NameIndex = Map<string, Member[]>;

export function indexByName(members: readonly Member[]): NameIndex {
  const map = new Map<string, Member[]>();
  for (const m of members) {
    const keys = new Set([m.name, m.legalName].filter((n): n is string => !!n).map(normalizeName));
    for (const key of keys) {
      const list = map.get(key);
      if (list) list.push(m);
      else map.set(key, [m]);
    }
  }
  return map;
}

/** 採決の回次に効いている名簿の会派が voteGroup と同じ会派か。効いている名簿が無ければ false（推定しない）。 */
function inGroupAt(member: Member, voteGroup: string, session: number): boolean {
  const term = groupAt(member, session);
  return term !== undefined && matchesGroup(term.group, voteGroup);
}

/** いずれかの回次の名簿の会派が voteGroup と同じ会派か。 */
function inAnyTerm(member: Member, voteGroup: string): boolean {
  return member.terms.some((t) => matchesGroup(t.group, voteGroup));
}
