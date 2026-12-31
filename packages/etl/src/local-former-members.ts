import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalAssemblyMeta, LocalMember, LocalRollCall, LocalRollCallSummary, LocalUnmatchedName } from "@seiji-kiroku/shared";
import { readMemberIndex } from "./local-assemblies.ts";
import { identifyMembers } from "./local-member-identity.ts";
import { leftBeforeTerm, rosterBehind, termChanges } from "./local-term.ts";
import { localNameKey, mayMean } from "./sources/local/name-match.ts";
import { jstDate } from "./sources/local/tokushima/index.ts";

/** 公開済みの議員。`texts` は、その人に付いている票の氏名の表記（表決 PDF の原文）。 */
export interface PublishedMember { row: LocalMember; texts: ReadonlySet<string> }
/** いま `data/` に出ている議員（元職を含む）と、その名簿を取得した日（JST）、公開済みのいちばん古い議決日。 */
export interface PublishedRoster { fetchedOn: string; members: readonly PublishedMember[]; firstVoteOn?: string }

/**
 * 一度に減ってよい人数（1 県ごと）。超えたら辞職ではなく名簿の読み落としとみなし、その県だけ止める。
 * これまでに名簿から消えたのは 1 回に最大 2 人（2026-09 の滋賀と 12 月の三重・滋賀）。
 * 改選では消えた人数だけ新しい人が載るので、消えた人数ではなく名簿の人数の減りで見る。
 */
export const MAX_ROSTER_SHRINK = 5;

/** まだ一度も書いていない議会は undefined。 */
export async function publishedRoster(dir: string, assemblyId: string): Promise<PublishedRoster | undefined> {
  const base = join(dir, "assemblies", assemblyId);
  const read = async <T>(...path: string[]): Promise<T> => JSON.parse(await readFile(join(base, ...path), "utf8")) as T;
  let meta: LocalAssemblyMeta;
  try { meta = await read("meta.json"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  const texts = new Map<string, Set<string>>();
  const rollCalls = await read<LocalRollCallSummary[]>("rollcalls", "index.json");
  for (const { sessionId, id } of rollCalls) {
    const { votes } = await read<LocalRollCall>("rollcalls", sessionId, `${id}.json`);
    for (const v of votes) texts.set(v.memberId, (texts.get(v.memberId) ?? new Set()).add(v.nameText));
  }
  const rows = (await readMemberIndex(dir)).filter((m) => m.assemblyId === assemblyId) as LocalMember[];
  return { fetchedOn: jstDate(meta.fetchedAt), members: rows.map((row) => ({ row, texts: texts.get(row.id) ?? new Set() })), firstVoteOn: rollCalls.map((rc) => rc.date).sort()[0] };
}

/**
 * 今日の名簿の人を公開済みの人と突き合わせ（`identifyMembers`）、名簿から消えた人を元職として足し、票を付け直す。
 * 国会の衆院（`shugiin-roster.ts`）と同じ考え方。
 *
 * 地方の名簿は「いま」の 1 枚だけなので、取得部は昔の票もいまの名簿の人に寄せる（消えた人と同じ姓の新人に寄せることもある）。
 *   - 新しい人には、まだ名簿に居なかった日（`notListedOn`）までの票を付けない。
 *   - 元職には、公開済みの票と同じ表記の票を、名簿に載っていた日まで付ける。載っていた最後の日と、載っていないと分かった日の間は、
 *     誰にも寄らなかった票だけを付ける。その間に取得部がほかの人に寄せた票は、どちらの票か分からないので誰にも付けない。
 *   - 氏名の全部が書かれていない票は、元職の票とも読めるなら、元職が居た間は誰にも付けない。
 *     同姓の 2 人のどちらか分からなかった票が、1 人が辞めたあとに残った人へ寄るのを防ぐ。
 *   - 姓だけの票は、同じ姓の新人が入ると取得部には決められなくなる。新人が名簿に居なかった日の票は、公開済みの票と同じ表記の人に残す。
 *   - 任期をまたいで票を付けない（`local-term.ts`）。名簿がまだ前の任期のままなら、新しい任期の票は誰にも付けない。
 *     前の任期のまま取得した名簿は、前の任期の最後の議決日のものとして扱う。名簿が直った月に、新しい人の票が付く。
 */
export function keepFormerMembers<T extends { roster: { members: LocalMember[]; termStart?: string }; rollCalls: LocalRollCall[]; unmatched?: LocalUnmatchedName[] }>(
  published: PublishedRoster | undefined, run: T, fetchedAt: string,
): T {
  assertNotBeforeTerm(published, run);
  if (!published) return run;
  assertNotShrunk(published, run.roster.members);
  const today = jstDate(fetchedAt);
  const behind = rosterBehind(published.members.map(({ row }) => row).filter((m) => m.current), run.rollCalls);
  const fetchedOn = behind && behind.firstDay <= published.fetchedOn ? behind.lastDay : published.fetchedOn;
  const listed = identifyMembers(published.members.map(({ row }) => row), fetchedOn, run.roster.members, today);
  const byRosterId = new Map(listed.map((m) => [m.rosterId ?? m.id, m]));
  const ids = new Set(listed.map((m) => m.id));
  const former = published.members.filter(({ row }) => !ids.has(row.id))
    .map(({ row, texts }) => ({ row: { ...row, current: false, lastListedOn: row.lastListedOn ?? fetchedOn, unlistedOn: row.unlistedOn ?? today }, texts }))
    .sort((a, b) => (a.row.lastListedOn < b.row.lastListedOn ? -1 : 1));
  const changes = termChanges(run.rollCalls);
  const unread = rosterBehind(listed, run.rollCalls);
  const rollCalls = run.rollCalls.map((rc) => {
    const seated = former.filter(({ row }) => rc.date < row.unlistedOn && !(row.notListedOn && rc.date <= row.notListedOn)
      && !leftBeforeTerm(row.lastListedOn, rc.date, changes));
    const nextTerm = unread && unread.firstDay <= rc.date;
    const stayed = (text: string): LocalMember | undefined => {
      const named = listed.filter((m) => mayMean(text, m.name));
      const then = named.filter((m) => !(m.notListedOn && rc.date <= m.notListedOn));
      if (nextTerm || named.length < 2 || then.length !== 1 || seated.some(({ row }) => mayMean(text, row.name))) return undefined;
      return published.members.some(({ row, texts }) => row.id === then[0].id && texts.has(text)) ? then[0] : undefined;
    };
    const votes = rc.votes.map((v) => {
      const hit = byRosterId.get(v.memberId);
      const now = nextTerm || (hit?.notListedOn && rc.date <= hit.notListedOn) ? undefined : hit;
      const owner = seated.find(({ texts }) => texts.has(v.nameText))?.row;
      if (owner) return { ...v, memberId: rc.date <= owner.lastListedOn || !now ? owner.id : "" };
      if (v.memberId === "") return { ...v, memberId: stayed(v.nameText)?.id ?? "" };
      const unsure = now && localNameKey(v.nameText) !== localNameKey(now.name) && seated.some(({ row }) => mayMean(v.nameText, row.name));
      return { ...v, memberId: now && !unsure ? now.id : hit ? "" : v.memberId };
    });
    return { ...rc, votes };
  });
  const unmatched = run.unmatched?.map((u) => (u.candidates ? { ...u, candidates: u.candidates.map((c) => ({ ...c, id: byRosterId.get(c.id)?.id ?? c.id })) } : u));
  return { ...run, roster: { ...run.roster, members: [...listed, ...former.map(({ row }) => row)] }, rollCalls, ...(unmatched ? { unmatched } : {}) };
}

/**
 * 任期の始まりより前の採決には、いまの名簿を当てない。改選のあと、公開済みの範囲だけは通す。
 * その範囲の票は、改選の前に公開した人（元職を含む）に付け、改選で入った人には `notListedOn` で付けない。
 */
function assertNotBeforeTerm(published: PublishedRoster | undefined, { roster: { termStart }, rollCalls }: { roster: { termStart?: string }; rollCalls: readonly LocalRollCall[] }): void {
  if (!termStart) return;
  const early = rollCalls.find((rc) => rc.date < termStart && !(published?.firstVoteOn && published.firstVoteOn <= rc.date));
  if (early) throw new Error(`${early.id}: いまの議員の任期（${termStart} から）より前の採決に、いまの名簿は当てられない`);
}

/** 名簿の読み落としを、書く前に止める。 */
function assertNotShrunk(published: PublishedRoster, listed: readonly LocalMember[]): void {
  const seated = published.members.filter(({ row }) => row.current).length;
  if (seated - listed.length > MAX_ROSTER_SHRINK) {
    throw new Error(`名簿が一度に ${seated - listed.length} 人減った（${seated} 人 → ${listed.length} 人、上限 ${MAX_ROSTER_SHRINK} 人）。名簿の読み落としとみなして止める`);
  }
}
