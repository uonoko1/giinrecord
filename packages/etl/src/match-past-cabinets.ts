import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Member, MemberId } from "@seiji-kiroku/shared";
import type { MatchedCabinetRole } from "./match-cabinet.ts";
import { indexByName, normalizeName } from "./match-votes.ts";
import type { CabinetPostKind } from "./sources/kantei-cabinet.ts";
import { japaneseDate, pastRoleDate, type PastCabinetTerm, type PastList, type PastPost } from "./sources/kantei-past-cabinets.ts";
import { mentionsPost, wasSeated, type MemberProfile } from "./sources/member-profiles.ts";

/**
 * 歴代内閣の名簿を、いまの議員に名寄せする（#1141）。
 *
 * 氏名が名簿で 1 人に決まっても、本人とは限らない。第57代（昭和33年）の内閣官房副長官 鈴木 俊一 は、
 * いまの衆院議員 鈴木 俊一（昭和28年生まれ）と氏名だけなら一意に当たるが別人である。
 * だから次を全部満たす候補がちょうど 1 人のときだけ結びつける。
 *   1. 氏名が一致する（ふりがなが載っていれば、ふりがなも）
 *   2. その日に議員だったと、院のプロフィールの当選回から言える
 *   3. 院のプロフィールに同じ役職が書かれている
 * 元職は院の一覧からプロフィールへのリンクが消えるので、在職中に確かめて `previous` に在る結びつきを使う（#1045）。
 * 1 つでも欠けたら `unresolved` に数え、どの議員にも結びつけない。氏名の候補が居ない人は `notOnRoster`。
 */
export type RejectReason = "kana-mismatch" | "no-profile" | "not-seated" | "post-not-in-profile" | "also-confirmed";

export interface PastRoleRow {
  cabinet: number;
  cabinetName: string;
  section: CabinetPostKind;
  startText: string;
  asOfText?: string;
  periodText?: string;
  roles: string[];
  /** 名簿の氏名の原文。画像で読めない行には無い。 */
  name?: string;
  kana?: string;
  sourceUrl: string;
}
export interface ResolvedPastRole extends PastRoleRow { memberId: MemberId; profileUrl: string }
export interface UnresolvedPastRole extends PastRoleRow {
  /** 氏名が画像の行は候補を探さないので空。 */
  candidates: { memberId: MemberId; reason: RejectReason }[];
}

/** `total` はほかの 5 つの和。`outOfScope` は内閣総理大臣補佐官、`current` は現職の名簿（#1152）が覆う最後の内閣。 */
export interface PastTally { total: number; resolved: number; unresolved: number; notOnRoster: number; outOfScope: number; current: number }

/** 内閣ごとに載っていた人数。`null` はその名簿自体が無い（0 人とは違う）。 */
export interface PastCabinetCount { cabinet: number; name: string; startDate: string; sourceUrl: string; listed: Record<PastList["kind"], number | null> }

export interface CabinetHistory {
  fetchedAt: string;
  tally: PastTally;
  cabinets: PastCabinetCount[];
  resolved: ResolvedPastRole[];
  unresolved: UnresolvedPastRole[];
}

const ALL_KINDS: readonly PastList["kind"][] = ["閣僚等", "副大臣", "大臣政務官", "内閣総理大臣補佐官"];

export function matchPastCabinets(
  terms: readonly PastCabinetTerm[],
  members: readonly Member[],
  profiles: ReadonlyMap<MemberId, MemberProfile>,
  previous: readonly ResolvedPastRole[] = [],
): Omit<CabinetHistory, "fetchedAt"> {
  const byName = indexByName(members);
  const tally: PastTally = { total: 0, resolved: 0, unresolved: 0, notOnRoster: 0, outOfScope: 0, current: 0 };
  const resolved: ResolvedPastRole[] = [];
  const unresolved: UnresolvedPastRole[] = [];
  const latest = terms.at(-1);
  const confirmedBefore = new Map(previous.map((r) => [rowKey(r, r.memberId), r.profileUrl]));
  const former = new Set(members.filter((m) => m.current === false).map((m) => m.id));
  const profileUrlBefore = (row: PastRoleRow, id: MemberId): string | undefined =>
    former.has(id) && !profiles.has(id) ? confirmedBefore.get(rowKey(row, id)) : undefined;

  for (const term of terms) {
    for (const { kind, posts } of term.lists) {
      tally.total += posts.length;
      if (term === latest) { tally.current += posts.length; continue; }
      if (kind === "内閣総理大臣補佐官") { tally.outOfScope += posts.length; continue; }
      for (const post of posts) {
        const row = toRow(term, kind, post);
        const candidates = post.name === undefined ? [] : byName.get(normalizeName(post.name)) ?? [];
        if (post.name !== undefined && candidates.length === 0) { tally.notOnRoster++; continue; }
        const judged = candidates.map((m) => ({ memberId: m.id, reason: profileUrlBefore(row, m.id) ? undefined : reject(row, m, profiles.get(m.id)) }));
        const confirmed = judged.filter((j) => j.reason === undefined);
        if (confirmed.length === 1) {
          const { memberId } = confirmed[0];
          resolved.push({ ...row, memberId, profileUrl: profileUrlBefore(row, memberId) ?? profiles.get(memberId)!.sourceUrl });
        } else {
          unresolved.push({ ...row, candidates: judged.map((j) => ({ memberId: j.memberId, reason: j.reason ?? "also-confirmed" })) });
        }
      }
    }
  }
  tally.resolved = resolved.length;
  tally.unresolved = unresolved.length;
  assertPastTally(tally);
  return { tally, cabinets: terms.map(countOf), resolved, unresolved };
}

const rowKey = (r: PastRoleRow, id: MemberId): string => JSON.stringify([id, r.sourceUrl, r.startText, r.asOfText, r.periodText, r.section, r.roles]);

export function assertPastTally(t: PastTally): void {
  const sum = t.resolved + t.unresolved + t.notOnRoster + t.outOfScope + t.current;
  if (sum !== t.total) throw new Error(`past cabinet tally mismatch: ${sum} !== total ${t.total} (${JSON.stringify(t)})`);
}

/** 本人と言えない理由。言えるなら undefined。 */
function reject(row: PastRoleRow, member: Member, profile: MemberProfile | undefined): RejectReason | undefined {
  if (row.kana !== undefined && normalizeName(row.kana) !== normalizeName(member.kana)) return "kana-mismatch";
  if (profile === undefined) return "no-profile";
  const date = pastRoleDate(row);
  if (date === undefined || !wasSeated(profile, date)) return "not-seated";
  return mentionsPost(profile, row.roles) ? undefined : "post-not-in-profile";
}

function toRow(term: PastCabinetTerm, section: CabinetPostKind, post: PastPost): PastRoleRow {
  const { cabinet, name: cabinetName, startText, asOfText, sourceUrl } = term;
  return { cabinet, cabinetName, section, startText, ...(asOfText ? { asOfText } : {}), ...post, sourceUrl };
}

function countOf(term: PastCabinetTerm): PastCabinetCount {
  const count = (kind: PastList["kind"]): number | null => term.lists.find((l) => l.kind === kind)?.posts.length ?? null;
  return {
    cabinet: term.cabinet, name: term.name, startDate: japaneseDate(term.startText)!, sourceUrl: term.sourceUrl,
    listed: Object.fromEntries(ALL_KINDS.map((k) => [k, count(k)])) as PastCabinetCount["listed"],
  };
}

export const CABINET_HISTORY_FILE = "cabinets/history.json";
/** 日次の ETL が読む。無ければ例外（黙って歴代の役職を 0 件にしない）。 */
export async function readCabinetHistory(dir: string): Promise<CabinetHistory> {
  const history = JSON.parse(await readFile(join(dir, CABINET_HISTORY_FILE), "utf8")) as CabinetHistory;
  assertPastTally(history.tally);
  return history;
}

/** 結びついた行を timeline の `cabinetRole` 行（1 役職 1 行）にする。名簿から外れた議員の行は付け先が無いので落とす。 */
export function pastCabinetRoles(history: Pick<CabinetHistory, "resolved">, members: readonly Member[]): MatchedCabinetRole[] {
  const byId = new Map(members.map((m) => [m.id, m]));
  return history.resolved.flatMap((r) => {
    const member = byId.get(r.memberId);
    if (member === undefined) return [];
    return r.roles.map((role): MatchedCabinetRole => ({
      memberId: member.id, nameText: r.name ?? "", kana: r.kana ?? "", house: member.house, kind: r.section, role,
      cabinet: r.cabinet, effectiveDate: pastRoleDate(r)!, effectiveDateText: r.startText, resolvedBy: "name", sourceUrl: r.sourceUrl,
      past: { cabinetName: r.cabinetName, ...(r.asOfText ? { asOfText: r.asOfText } : {}), ...(r.periodText ? { periodText: r.periodText } : {}) },
    }));
  });
}
