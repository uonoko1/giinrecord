import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Nomination } from "@seiji-kiroku/shared";

/** 内閣総理大臣の指名の投票。全件で数回分なので 1 つのファイルに置く。 */
export const NOMINATIONS_FILE = "nominations.json";

/** 公表の得票と、氏名の数の食い違い。無ければ undefined。 */
export function tallyMismatch({ total, tallies, votes }: Pick<Nomination, "total" | "tallies" | "votes">): string | undefined {
  const sum = tallies.reduce((n, t) => n + t.count, 0);
  if (sum !== total) return `投票総数 ${total} が、得票の合計 ${sum} と違います`;
  if (new Set(tallies.map((t) => t.ballot)).size !== tallies.length) return "同じ投票先が 2 度あります";
  const wrong = tallies.find(({ ballot, count }) => votes.filter((v) => v.ballot === ballot).length !== count);
  if (wrong) return `「${wrong.ballot}」の得票 ${wrong.count} と、氏名の数 ${votes.filter((v) => v.ballot === wrong.ballot).length} が違います`;
  return votes.length === total ? undefined : `投票総数 ${total} と、氏名の数 ${votes.length} が違います`;
}

/** `dir/nominations.json`。まだ無ければ空。 */
export async function readNominations(dir: string): Promise<Nomination[]> {
  try {
    return JSON.parse(await readFile(join(dir, NOMINATIONS_FILE), "utf8")) as Nomination[];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
}

/** 新しい順。同じ日は、参院を先に、1 回目を先に。 */
export const sortNominations = (rows: readonly Nomination[]): Nomination[] =>
  [...rows].sort((a, b) => cmp(b.date, a.date) || cmp(a.house, b.house) || cmp(a.id, b.id));

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 公開中の投票が消えていないか、本人と結び付いた票が減っていないか。減ったものを書いた行を返す。 */
export function lostNominations(previous: readonly Nomination[], next: readonly Nomination[]): string[] {
  const linked = (n?: Nomination) => n?.votes.filter((v) => v.memberId).length ?? 0;
  const now = new Map(next.map((n) => [n.id, n]));
  return previous.filter((p) => !now.has(p.id) || linked(now.get(p.id)) < linked(p)).map((p) => `${p.id}: ${linked(p)} -> ${linked(now.get(p.id))}`);
}

const SOURCE = {
  sangiin: /^https:\/\/www\.sangiin\.go\.jp\/japanese\/touhyoulist\/\d+\/\d+-\d+-v\d+\.pdf$/,
  shugiin: /^https:\/\/kokkai\.ndl\.go\.jp\/txt\/[0-9A-Za-z]+\/\d+$/,
} as const;

/** `nominations.json` の不変条件。`isUnmatched` は、その投票のその氏名が未突合の一覧に在るか。 */
export function nominationViolations(rows: readonly Nomination[], members: ReadonlySet<string>, rollCallIds: ReadonlySet<string>, isUnmatched: (id: string, nameText: string) => boolean): string[] {
  const taken = new Set(rollCallIds);
  return rows.flatMap((n) => {
    const linked = n.votes.map((v) => v.memberId).filter(Boolean);
    const checks: [ok: boolean, message: string][] = [
      [!taken.has(n.id) && n.id.startsWith(`${n.session}-`), "id が重複しているか、回次と違う"],
      [SOURCE[n.house].test(n.sourceUrl), `sourceUrl が一次資料ではない: ${n.sourceUrl}`],
      [new Set(linked).size === linked.length, "同じ議員の票が 2 つある"],
      [linked.every((id) => members.has(id) && id.startsWith("h_") === (n.house === "shugiin")), "名簿に無いか、別の院の議員に付いた票がある"],
      [n.votes.every((v) => v.memberId || isUnmatched(n.id, v.nameText)), "memberId の無い票が unmatched に無い"],
      [(n.house === "shugiin") === n.votes.every((v) => v.group === ""), "会派は参議院だけに付く"],
    ];
    taken.add(n.id);
    return [tallyMismatch(n), ...checks.filter(([ok]) => !ok).map(([, message]) => message)].filter(Boolean).map((why) => `${NOMINATIONS_FILE} ${n.id}: ${why}`);
  });
}
