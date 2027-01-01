import type { GroupChange, Member, ShugiinGroupStance, Speech } from "@seiji-kiroku/shared";
import { groupsOn } from "./group-history.ts";
import { isSameShugiinGroup, type OfficialGroupNames, resolveShugiinGroup } from "./sources/shugiin-groups.ts";

const change = (from: string, to: string, lastSeen: string, firstSeen: string): GroupChange => ({ from, to, lastSeen, firstSeen });
const LEFT_CHUDO = (to: string) => [change("中道改革連合・無所属", to, "2026-09-28", "2026-12-28")];
const JOINED_SHISHI = change("無所属", "志士の会", "2026-09-24", "2026-09-28");

/**
 * 変更を記録し始める前に、公開した名簿の会派が変わっていた人。日付は、その前後に取った議員一覧の「…現在」。
 * 根拠は `data/members/index.json` と `data/meta.json` の履歴（02e48234c、fed914658、522909a06）。
 */
const RECORDED_BEFORE: ReadonlyMap<string, readonly GroupChange[]> = new Map([
  ["h_761d532f90", [JOINED_SHISHI, change("中道改革連合・無所属", "無所属", "2026-02-18", "2026-09-24")]],
  ["h_93effd86cb", [JOINED_SHISHI]],
  ...["h_160953340c", "h_392ecbc47c", "h_45d72395e4", "h_6149a36aa6", "h_6dd73a2eb2", "h_828ba83d45", "h_91a9197df1", "h_b177ce7a15", "h_b7a7966a3d", "h_df233d889b", "h_f77d9db55c"]
    .map((id) => [id, LEFT_CHUDO("立憲民主党・無所属")] as const),
  ...["h_1c0d3a3593", "h_d7c53a303b"].map((id) => [id, LEFT_CHUDO("無所属")] as const),
]);

/** 略称のまま残っている会派を正式名称にする。前回出力と今日の名簿の両方に当てないと、正式名称が分かった日に移籍したことになる。 */
export function withFullGroupNames<M extends Member>(member: M, official: OfficialGroupNames): M {
  const full = (group: string) => resolveShugiinGroup(group, official);
  return {
    ...member, terms: member.terms.map((t) => ({ ...t, group: full(t.group) })),
    ...(member.groupChanges ? { groupChanges: member.groupChanges.map((c) => ({ ...c, from: full(c.from), to: full(c.to) })) } : {}),
  };
}

/**
 * 前回出力の変更に、今日の名簿で見つかった変更を足す。`listed` は今日の名簿の本人（載っていなければ undefined）。
 * 名簿の中身だけが変わって「…現在」の日付が進んでいなければ、取得した日を `firstSeen` にする。
 */
export function groupChangesOf(previous: Member | undefined, listed: Member | undefined, dates: { previousAsOf?: string; asOf?: string; today: string }): GroupChange[] {
  const known = previous?.groupChanges ?? RECORDED_BEFORE.get(previous?.id ?? "") ?? [];
  const from = known[0]?.to ?? previous?.terms[0]?.group;
  const to = listed?.terms[0]?.group;
  if (from === undefined || to === undefined || isSameShugiinGroup(from, to)) return [...known];
  const lastSeen = [previous?.lastListedAsOf ?? dates.previousAsOf, known[0]?.firstSeen].filter((d) => d !== undefined).sort().at(-1);
  const firstSeen = dates.asOf !== undefined && dates.asOf > (lastSeen ?? "") ? dates.asOf : dates.today;
  return [{ from, to, ...(lastSeen ? { lastSeen } : {}), firstSeen }, ...known];
}

/** 会議録の発言に付いた会派で、変更の前後の「確かめた日」を寄せる。前後が食い違うときは寄せない。 */
export function narrowGroupChanges(members: readonly Member[], speeches: readonly Speech[]): Member[] {
  return members.map((m) => {
    if (!m.groupChanges) return m;
    const spoken = speeches.filter((s) => s.memberId === m.id && s.group);
    return { ...m, groupChanges: m.groupChanges.map((c) => narrow(c, spoken)) };
  });
}

function narrow(c: GroupChange, speeches: readonly Speech[]): GroupChange {
  const between = speeches.filter((s) => s.date > (c.lastSeen ?? "") && s.date < c.firstSeen);
  const datesIn = (group: string) => between.filter((s) => isSameShugiinGroup(s.group!, group)).map((s) => s.date).sort();
  const lastSeen = datesIn(c.from).at(-1) ?? c.lastSeen;
  const firstSeen = datesIn(c.to)[0] ?? c.firstSeen;
  return lastSeen !== undefined && lastSeen >= firstSeen ? c : { ...c, ...(lastSeen ? { lastSeen } : {}), firstSeen };
}

/** 議決の日にその議員が居た会派の態度。会派が 1 つに決まらない日と、会派が載っていない議案には無い（推測しない）。 */
export function stanceOf(member: Member, session: number, stance: ShugiinGroupStance): { group: string; stance: "賛成" | "反対" } | undefined {
  const [group, ...others] = groupsOn(member, session, stance.date);
  if (group === undefined || others.some((other) => !isSameShugiinGroup(other, group))) return undefined;
  const written = (groups: readonly string[]) => groups.find((g) => isSameShugiinGroup(g, group));
  const [yes, no] = [written(stance.yes), written(stance.no)];
  if (yes !== undefined) return { group: yes, stance: "賛成" };
  return no === undefined ? undefined : { group: no, stance: "反対" };
}

/** 変更は新しい順で、どの「確かめた日」も時の順に並ぶ。崩れていると、ある日の会派を取り違える。 */
export function groupChangeViolations(rel: string, member: Member): string[] {
  const changes = member.groupChanges;
  if (changes === undefined) return [];
  const dates = [...changes].reverse().flatMap((c) => [c.lastSeen ?? "", c.firstSeen]);
  const ordered = dates.every((d, i) => i === 0 || dates[i - 1] < d || (i % 2 === 0 && dates[i - 1] === d));
  const linked = changes.every((c, i) => i === 0 || changes[i - 1].from === c.to);
  return member.house === "shugiin" && changes.length > 0 && ordered && linked ? [] : [`${rel}: groupChanges must be a shugiin member's changes, newest first, with dates in order`];
}
