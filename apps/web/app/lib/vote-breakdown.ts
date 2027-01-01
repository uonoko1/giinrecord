/** 1 回の採決の票を、賛否（県議会は凡例の記号）ごと・会派ごとに分ける。数えるのはページに並べる票だけ。 */

interface Kind {
  /** 表の列の見出し。県議会は記号の原文 */
  mark: string;
  /** 県議会は「記号＝凡例の原文」 */
  name: string;
  /** 記号だけの見出しに添える、凡例の原文 */
  meaning?: string;
  /** 人数の順に並べてよいか。投票なし・議長・欠席と、意味の読めない記号は並べない */
  ranked: boolean;
}

export interface Side<V> extends Kind {
  id: string;
  votes: V[];
}

export interface Breakdown<V> {
  total: number;
  /** 表の列の順 */
  sides: Side<V>[];
  /** 一覧の順。人数の少ない側から、`ranked` でないものは最後 */
  lists: Side<V>[];
  /** 2 つ以上のときだけ、会派で分ける */
  groups: { name: string; size: number }[];
}

export const inGroup = <V extends { group?: string }>(votes: readonly V[], name: string): V[] => votes.filter((v) => (v.group ?? "") === name);

/** `kinds` は、票が 0 でも表に列を出すもの。 */
export function breakdown<V extends { group?: string }>(votes: readonly V[], kindOf: (vote: V) => Kind, groupNames: readonly string[], kinds: readonly Kind[] = []): Breakdown<V> {
  const found = new Map<string, Kind & { votes: V[] }>(kinds.map((k) => [k.name, { ...k, votes: [] }]));
  for (const v of votes) {
    const kind = kindOf(v);
    if (!found.has(kind.name)) found.set(kind.name, { ...kind, votes: [] });
    found.get(kind.name)!.votes.push(v);
  }
  const all = [...found.values()];
  const sides = [...all.filter((s) => s.ranked), ...all.filter((s) => !s.ranked)].map((s, i) => ({ ...s, id: `side-${i}` }));
  const shown = sides.filter((s) => s.votes.length > 0);
  return {
    total: votes.length,
    sides,
    lists: [...shown.filter((s) => s.ranked).sort((a, b) => a.votes.length - b.votes.length), ...shown.filter((s) => !s.ranked)],
    groups: groupNames.map((name) => ({ name, size: inGroup(votes, name).length })),
  };
}

/** 一覧の並びの決まり。並べ替えていない採決には書かない。 */
export function listOrder({ lists }: Pick<Breakdown<unknown>, "lists">): string {
  const ranked = lists.filter((s) => s.ranked);
  const last = lists.filter((s) => !s.ranked).map((s) => `「${s.mark}」`).join("");
  return [ranked.length > 1 && "人数の少ない側から", ranked.length > 0 && last && `${last}は最後`].filter(Boolean).join("、");
}
