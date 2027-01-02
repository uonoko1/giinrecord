/**
 * /compare（Issue #104）。Browser-safe。行＝案件、列＝議員。
 * 比べる相手の無い案件は行にせず、件数だけ `unsharedVotes` に残す。
 * 一致率・スコアなどの評価指標は持たない。並びは日付降順（同日は id 降順）だけ。
 */
import { numbersOfSameTitle } from "./bill-number";
import type { MemberDetail, StanceEntry, VoteEntry } from "./data-contract";

export const COMPARE_MAX = 4;
export const COMPARE_STORAGE_KEY = "seiji-kiroku:compare";

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/** `?m=id1,id2` を読む。 */
export function parseCompareIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (!SAFE_ID.test(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length === COMPARE_MAX) break;
  }
  return out;
}

export type ToggleResult = { ids: string[]; added: boolean; full?: true };

export function toggleCompareId(ids: string[], id: string): ToggleResult {
  if (ids.includes(id)) return { ids: ids.filter((x) => x !== id), added: false };
  if (ids.length >= COMPARE_MAX) return { ids, added: false, full: true };
  return { ids: [...ids, id], added: true };
}

export interface CompareColumn {
  id: string;
  name: string;
  house: MemberDetail["house"];
}

export interface FactRow {
  id: string;
  date: string;
  title: string;
  /** 得票を含む原文。どの列も同じ採決なので行に 1 つ。 */
  result: string;
  /** null は「記録なし」。 */
  cells: (VoteEntry | null)[];
}

export interface EstimatedRow {
  id: string;
  date: string;
  title: string;
  /** 同じ件名の別の議案が並ぶときだけ */
  numberText?: string;
  /** 会派がどちらにも載らない・衆院でない議員は null。 */
  cells: (StanceEntry | null)[];
}

export interface CompareRows {
  columns: CompareColumn[];
  /** 事実: 本会議の記名投票。 */
  facts: FactRow[];
  /** 推定: 衆院の会派の態度。 */
  estimated: EstimatedRow[];
  /** 他の誰にも記録が無い採決の列ごとの数。事実を隠さないために残す。 */
  unsharedVotes: number[];
}

function byDateDesc<T extends { date: string; id: string }>(a: T, b: T): number {
  return b.date.localeCompare(a.date) || b.id.localeCompare(a.id);
}

function alignBy<E, R extends { id: string; date: string }>(
  members: MemberDetail[],
  pick: (m: MemberDetail) => Map<string, E>,
  make: (id: string, first: E, cells: (E | null)[]) => R,
): { rows: R[]; unshared: number[] } {
  const maps = members.map(pick);
  const rows: R[] = [];
  const unshared = maps.map(() => 0);
  const seen = new Set<string>();
  maps.forEach((map, col) => {
    for (const [id, first] of map) {
      if (seen.has(id)) continue;
      seen.add(id);
      const cells = maps.map((m) => m.get(id) ?? null);
      if (cells.filter((c) => c !== null).length >= 2) rows.push(make(id, first, cells));
      else unshared[col]++;
    }
  });
  rows.sort(byDateDesc);
  return { rows, unshared };
}

export function alignTimelines(members: MemberDetail[]): CompareRows {
  const columns = members.map((m) => ({ id: m.id, name: m.name, house: m.house }));
  const facts = alignBy(
    members,
    (m) => new Map(m.timeline.filter((e): e is VoteEntry => e.kind === "vote").map((e) => [e.rollCallId, e])),
    (id, first, cells): FactRow => ({ id, date: first.date, title: first.title, result: first.result, cells }),
  );
  const estimated = alignBy(
    members,
    (m) => new Map(m.timeline.filter((e): e is StanceEntry => e.kind === "stance").map((e) => [e.billId, e])),
    (id, first, cells): EstimatedRow => ({ id, date: first.date, title: first.title, cells }),
  );
  const numbers = numbersOfSameTitle(estimated.rows.map((r) => ({ billId: r.id, title: r.title })));
  return { columns, facts: facts.rows, estimated: estimated.rows.map((r) => ({ ...r, numberText: numbers.get(r.id) })), unsharedVotes: facts.unshared };
}

/* localStorage（議員ページの「比較に追加」）。Cookie は使わない。ストレージが使えない環境があるので必ず try/catch。 */

export function readStoredCompareIds(): string[] {
  try {
    const raw = localStorage.getItem(COMPARE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parseCompareIds(parsed.filter((x): x is string => typeof x === "string").join(","));
  } catch {
    return [];
  }
}

export function writeStoredCompareIds(ids: string[]): void {
  try {
    if (ids.length === 0) localStorage.removeItem(COMPARE_STORAGE_KEY);
    else localStorage.setItem(COMPARE_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    /* storage unavailable (private mode etc.) — the in-page state still applies */
  }
}
