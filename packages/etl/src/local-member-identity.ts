import type { LocalMember } from "@seiji-kiroku/shared";
import { localNameKey } from "./sources/local/name-match.ts";

const sameName = (a: LocalMember, b: LocalMember) => localNameKey(a.name) === localNameKey(b.name);
const sameKana = (a: LocalMember, b: LocalMember) => a.kana !== "" && localNameKey(a.kana) === localNameKey(b.kana);
/** 名簿から作った id。その人の id（ページの URL）と違うときだけ `rosterId` に在る。 */
const rosterIdOf = (m: LocalMember) => m.rosterId ?? m.id;
/** 氏名のうち名。姓名の区切りが無い名簿（島根など）では undefined。 */
const givenName = (m: LocalMember) => m.name.trim().split(/[\s　]+/).slice(1).join("") || undefined;

/**
 * 名簿の議員が、公開済みのだれかを決めて返す（id は公開済みのものに揃える）。公開済みのだれでもない人は `notListedOn` を持つ。
 *
 * 名簿の id は人を指すとは限らない。高知は議席番号、大分・徳島・山梨などは姓のローマ字のページ名で、改選で別人のものになりうる。
 *   1. 氏名・ふりがな・選挙区がどれも同じ人は、id が変わっていても同じ人。
 *   2. 同じ id で、氏名かふりがなが同じ人は、同じ人（表記の変更）。
 *   3. 残りは新しい人。その id がもう使われていれば、取得日を付けた id にする。
 * 改姓や表記の変更かもしれない人を新しい人にすると記録が 2 人に割れるので、そのときは書く前に止める。
 */
export function identifyMembers(published: readonly LocalMember[], fetchedOn: string, listed: readonly LocalMember[], today: string): LocalMember[] {
  const personOf = new Map<LocalMember, LocalMember>();
  const known = new Set<LocalMember>();
  const settle = (m: LocalMember, hits: readonly LocalMember[]) => {
    if (hits.length !== 1 || known.has(hits[0])) return;
    personOf.set(m, hits[0]);
    known.add(hits[0]);
  };
  for (const m of listed) settle(m, published.filter((p) => sameName(p, m) && sameKana(p, m) && p.district === m.district));
  /** 名簿の id をいちばん最近持っていた人 */
  const lastSeen = (p: LocalMember) => p.lastListedOn ?? fetchedOn;
  const holderOf = (m: LocalMember) => published.filter((p) => rosterIdOf(p) === m.id).sort((a, b) => (lastSeen(a) < lastSeen(b) ? 1 : -1))[0];
  const rest = listed.filter((m) => !personOf.has(m));
  for (const m of rest) settle(m, published.filter((p) => p === holderOf(m) && (sameName(p, m) || sameKana(p, m))));

  const newcomers = rest.filter((m) => !personOf.has(m));
  const doubtful = newcomers.flatMap((m) => published
    .filter((p) => !known.has(p) && (sameName(p, m) || sameKana(p, m) || maybeRenamed(p, m, p === holderOf(m))))
    .map((p) => `${p.id} ${p.name}（${p.district}）と ${m.id} ${m.name}（${m.district}）`));
  if (doubtful.length) throw new Error(`公開済みの議員と同じ人か分からない人が ${doubtful.length} 組いる。確かめるまで止める: ${doubtful.join("、")}`);

  const used = new Set(published.map((p) => p.id));
  return listed.map((m) => {
    const p = personOf.get(m);
    const id = p?.id ?? (used.has(m.id) ? `${m.id}_${today.replaceAll("-", "")}` : m.id);
    const notListedOn = p ? p.notListedOn : fetchedOn;
    return { ...m, id, ...(id === m.id ? {} : { rosterId: m.id }), ...(notListedOn ? { notListedOn } : {}) };
  });
}

/** 今回いなくなった人と名が同じで、選挙区か id も同じなら、改姓かもしれない。区切りの無い氏名は、id が同じときだけ最後の 1 字で比べる。 */
function maybeRenamed(gone: LocalMember, m: LocalMember, sameId: boolean): boolean {
  if (!gone.current || !(sameId || gone.district === m.district)) return false;
  const [a, b] = [givenName(gone), givenName(m)];
  if (a && b) return localNameKey(a) === localNameKey(b);
  return sameId && localNameKey(gone.name).at(-1) === localNameKey(m.name).at(-1);
}

/** 公開データの検査: `rosterId` は id と違うときだけ、`notListedOn` は日付だけ。 */
export function identityViolations(label: string, m: LocalMember): string[] {
  const bad: string[] = [];
  if (m.rosterId === m.id) bad.push(`${label}: rosterId は id と違うときだけ持つ`);
  if (m.notListedOn !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(m.notListedOn)) bad.push(`${label}: notListedOn must be ISO date: ${m.notListedOn}`);
  return bad;
}
