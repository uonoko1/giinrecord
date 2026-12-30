import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { LocalAssemblyMeta, LocalMember, LocalRollCall, LocalRollCallSummary } from "@seiji-kiroku/shared";
import { readMemberIndex } from "./local-assemblies.ts";
import { localNameKey } from "./sources/local/name-match.ts";
import { jstDate } from "./sources/local/tokushima/index.ts";

/** 公開済みの議員。`texts` は、その人に付いている票の氏名の表記（表決 PDF の原文）。 */
export interface PublishedMember { row: LocalMember; texts: ReadonlySet<string> }
/** いま `data/` に出ている議員（元職を含む）と、その名簿を取得した日（JST）。 */
export interface PublishedRoster { fetchedOn: string; members: readonly PublishedMember[] }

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
  for (const { sessionId, id } of await read<LocalRollCallSummary[]>("rollcalls", "index.json")) {
    const { votes } = await read<LocalRollCall>("rollcalls", sessionId, `${id}.json`);
    for (const v of votes) texts.set(v.memberId, (texts.get(v.memberId) ?? new Set()).add(v.nameText));
  }
  const rows = (await readMemberIndex(dir)).filter((m) => m.assemblyId === assemblyId) as LocalMember[];
  return { fetchedOn: jstDate(meta.fetchedAt), members: rows.map((row) => ({ row, texts: texts.get(row.id) ?? new Set() })) };
}

/**
 * 今日の名簿に、公開済みで名簿から消えた人を元職として足し、その人の票を付け直す。国会の衆院（`shugiin-roster.ts`）と同じ考え方。
 *
 * 地方の名簿は「いま」の 1 枚だけなので、取得部は消えた人の票を誰にも寄せられない（同じ姓の新人に寄せることもある）。
 * 公開済みの票と同じ表記の票を、名簿に載っていた日までは本人に付ける。載っていた最後の日と、載っていないと分かった日の間は、
 * 誰にも寄らなかった票だけを付ける。その間に取得部がほかの人に寄せた票は、どちらの票か分からないので誰にも付けない。
 */
export function keepFormerMembers<T extends { roster: { members: LocalMember[] }; rollCalls: LocalRollCall[] }>(
  published: PublishedRoster | undefined, run: T, fetchedAt: string,
): T {
  if (!published) return run;
  const listed = run.roster.members;
  assertSameRoster(published, listed);
  const ids = new Set(listed.map((m) => m.id));
  const former = published.members.filter(({ row }) => !ids.has(row.id))
    .map(({ row, texts }) => ({ row: { ...row, current: false, lastListedOn: row.lastListedOn ?? published.fetchedOn, unlistedOn: row.unlistedOn ?? jstDate(fetchedAt) }, texts }))
    .sort((a, b) => (a.row.lastListedOn < b.row.lastListedOn ? -1 : 1));
  const rollCalls = run.rollCalls.map((rc) => ({
    ...rc,
    votes: rc.votes.map((v) => {
      const owner = former.find(({ row, texts }) => texts.has(v.nameText) && rc.date < row.unlistedOn)?.row;
      if (!owner) return v;
      return { ...v, memberId: rc.date <= owner.lastListedOn || v.memberId === "" ? owner.id : "" };
    }),
  }));
  return { ...run, roster: { ...run.roster, members: [...listed, ...former.map(({ row }) => row)] }, rollCalls };
}

/** 名簿の読み落としと、公開済みの id（ページの URL）が別人のものになる変化を、書く前に止める。 */
function assertSameRoster(published: PublishedRoster, listed: readonly LocalMember[]): void {
  const seated = published.members.filter(({ row }) => row.current).length;
  if (seated - listed.length > MAX_ROSTER_SHRINK) {
    throw new Error(`名簿が一度に ${seated - listed.length} 人減った（${seated} 人 → ${listed.length} 人、上限 ${MAX_ROSTER_SHRINK} 人）。名簿の読み落としとみなして止める`);
  }
  const byId = new Map(listed.map((m) => [m.id, m]));
  const byName = new Map(listed.map((m) => [localNameKey(m.name), m]));
  const doubtful = published.members.flatMap(({ row }) => {
    const now = byId.get(row.id);
    if (!now) {
      const namesake = byName.get(localNameKey(row.name));
      return namesake ? [`${row.id} ${row.name} が消え、同じ氏名の ${namesake.id} が載った`] : [];
    }
    const same = localNameKey(now.name) === localNameKey(row.name) || (row.kana !== "" && localNameKey(now.kana) === localNameKey(row.kana));
    return same ? [] : [`${row.id} が ${row.name} から ${now.name} に変わった`];
  });
  if (doubtful.length) throw new Error(`公開済みの議員と同じ人か分からない人が ${doubtful.length} 人いる。確かめるまで止める: ${doubtful.join("、")}`);
}
