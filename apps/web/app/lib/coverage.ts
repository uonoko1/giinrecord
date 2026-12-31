/**
 * /coverage（#218）の集計。`data/` の index.json 群だけから件数と範囲を数える純関数。
 * 数はここで数え、ページにも定数にも書かない（データが増えたら再ビルドで追随する）。
 * ブラウザでも動かすので Node API は使わない。
 */
import type { Assembly, BillSessionCount, DatasetMeta, House, MemberAssemblyCount } from "@seiji-kiroku/shared";
import { isDietAssemblyId } from "./assemblies";
import { DIET_ASSEMBLIES, type AssemblySession } from "./data-contract";
import type { Dataset } from "./dataset";

/**
 * `to - from + 1 > count` なら歯抜け（範囲の中に 0 件の回次がある）。
 * 連続収録と読ませないために、両端と実際の回次数の両方を持つ。
 */
export interface SessionRange {
  from: number;
  to: number;
  /** 実際に行のあった回次の数（重複を除く） */
  count: number;
}

export function sessionRange(sessions: readonly number[]): SessionRange | null {
  if (sessions.length === 0) return null;
  return { from: Math.min(...sessions), to: Math.max(...sessions), count: new Set(sessions).size };
}

export function hasSessionGaps(range: SessionRange | null): boolean {
  return range !== null && range.to - range.from + 1 > range.count;
}

/** [200, 221] → "第200—221回"、1 つなら "第221回" */
export function formatSessionRange(range: SessionRange | null): string | null {
  if (!range) return null;
  return range.from === range.to ? `第${range.from}回` : `第${range.from}—${range.to}回`;
}

const SANGIIN_ROSTER_SOURCE = /^参議院 議員一覧（第(\d+)回）$/;
const SANGIIN_BILL_SOURCE = /^参議院 議案情報（第(\d+)回）$/;
const SHUGIIN_QUESTION_SOURCE = /^衆議院 質問答弁情報（第(\d+)回）$/;

/** `meta.sources` の出典名から回次を読む（重複はそのまま）。回次は出典から数え、推定しない。 */
function sourceSessions(meta: DatasetMeta | undefined, pattern: RegExp): number[] {
  return (meta?.sources ?? [])
    .map((s) => pattern.exec(s.name)?.[1])
    .filter((n): n is string => n !== undefined)
    .map(Number);
}

/**
 * 参院の回次別名簿が無い回次（#219 / #230）。参院サイトの回次別名簿は最古の 1 回次より前が 404 で、
 * その回次の票は名簿に突合できない。
 */
export interface RosterlessSessions {
  earliestRoster: number;
  /** `meta.sessions` のうち earliestRoster 未満のもの（昇順） */
  sessions: number[];
  range: SessionRange | null;
}

export function rosterlessSessions(meta: DatasetMeta | undefined): RosterlessSessions | null {
  const rosters = sourceSessions(meta, SANGIIN_ROSTER_SOURCE);
  if (rosters.length === 0) return null;
  const earliestRoster = Math.min(...rosters);
  const sessions = [...new Set(meta?.sessions ?? [])].filter((s) => s < earliestRoster).sort((a, b) => a - b);
  return { earliestRoster, sessions, range: sessionRange(sessions) };
}

/**
 * 衆院の質問主意書を取得した回次（#235）。取得と議員への紐づきは別の事実で、
 * 紐づきは `linkedRecordCounts` が members/index.json の counts から数える。
 */
export interface ShugiinQuestionCoverage {
  fetched: SessionRange | null;
}

export function shugiinQuestionCoverage(meta: DatasetMeta | undefined): ShugiinQuestionCoverage | null {
  const fetched = sourceSessions(meta, SHUGIIN_QUESTION_SOURCE);
  if (fetched.length === 0) return null;
  return { fetched: sessionRange(fetched) };
}

/**
 * 発言をどの会議から取っているか（#242）。出典 URL の `nameOfMeeting` が無ければ本会議と委員会、
 * `本会議` が付いていれば本会議だけ、と読むだけで推定はしない。
 * どの回次まで遡るかは名簿の覆う範囲で決まる別の事実で、`rosterScope` が持つ。
 */
export interface SpeechCoverage {
  house: House;
  /** 委員会（分科会・審査会・連合審査会・公聴会・調査会を含む）も取っているか */
  committees: boolean;
  url: string;
}

export function speechCoverage(meta: DatasetMeta | undefined): SpeechCoverage[] {
  const out: SpeechCoverage[] = [];
  for (const s of meta?.sources ?? []) {
    const houseName = /^国会会議録検索システム 検索用API（(参議院|衆議院) [^）]*）$/.exec(s.name)?.[1];
    if (!houseName) continue;
    // 会議録の出典は委員会の出席者欄（#109）にもある。URL で発言 API のものだけを採る
    let url: URL;
    try { url = new URL(s.url); } catch { continue; }
    if (!url.pathname.endsWith("/api/speech")) continue;
    if (url.searchParams.get("speaker") === "会議録情報") continue;
    const house: House = houseName === "参議院" ? "sangiin" : "shugiin";
    if (out.some((x) => x.house === house)) continue;
    out.push({ house, committees: url.searchParams.get("nameOfMeeting") === null, url: s.url });
  }
  return out;
}

/**
 * 計算の実体は `linked-counts.ts`（#451）。ここは `assemblies.ts` 経由で `import.meta.glob`（Vite 専用）に
 * 触るので、tsx で走る `data-files.ts` はここを値として import できない。両者が同じ 1 つの関数を呼ぶために外へ置いた。
 */
export { linkedRecordCounts, type LinkedRecordCounts } from "./linked-counts";

/** 参院の票の紐づきを回次ごとに数えた結果（#274）。数えるのは `data-files.ts` の `readSangiinVoteLinkStats`。 */
export interface SangiinVoteLinkStats {
  votes: number;
  /** `memberId` のある票の数 */
  linked: number;
  sessions: { session: number; votes: number; linked: number }[];
}

/**
 * 最古の名簿より前の回次の票（#274）。名簿の無い回次でも `tenureVerified` の規則(b)
 * （より前の回次の名簿に載り、任期満了日が採決の日以後）で紐づく票があるので、
 * 「名簿より前＝出ない」とは書かず、紐づいた数と紐づかない数を分けて持つ。
 */
export interface SangiinUnlinkedVotes {
  votes: number;
  linked: number;
  unlinked: number;
  range: SessionRange;
  /** 紐づかない票が実際にある回次だけの範囲（全部紐づいた回次は入れない） */
  unlinkedRange: SessionRange | null;
}

export function sangiinUnlinkedVotes(stats: SangiinVoteLinkStats | null | undefined, rosterless: RosterlessSessions | null | undefined): SangiinUnlinkedVotes | null {
  if (!stats || !rosterless) return null;
  const before = stats.sessions.filter((s) => s.session < rosterless.earliestRoster);
  const range = sessionRange(before.map((s) => s.session));
  if (!range) return null;
  const votes = before.reduce((t, s) => t + s.votes, 0);
  const linked = before.reduce((t, s) => t + s.linked, 0);
  return {
    votes,
    linked,
    unlinked: votes - linked,
    range,
    unlinkedRange: sessionRange(before.filter((s) => s.votes > s.linked).map((s) => s.session)),
  };
}

/**
 * 両院の名簿が覆う範囲（#251）。衆院は「現在」の 1 時点だけ、参院は回次ごとだが最古の 1 回次より前は無い。
 * どちらも名簿の外は紐づかず、違うのは覆う範囲だけ。参院を「制約が無い」と書かないために並べて持つ。
 */
export interface RosterScope {
  shugiin: { asOf: string; url: string } | null;
  /** 昇順・重複なし */
  sangiinSessions: number[];
  sangiin: SessionRange | null;
}

export function rosterScope(meta: DatasetMeta | undefined): RosterScope {
  const sangiinSessions = [...new Set(sourceSessions(meta, SANGIIN_ROSTER_SOURCE))].sort((a, b) => a - b);
  return { shugiin: shugiinRosterAsOf(meta), sangiinSessions, sangiin: sessionRange(sangiinSessions) };
}

/** 「衆議院 議員一覧（{時点}現在）」の時点を出典の原文のまま返す。参院の「第N回」と違い時点は 1 つしか無い。 */
export function shugiinRosterAsOf(meta: DatasetMeta | undefined): { asOf: string; url: string } | null {
  for (const s of meta?.sources ?? []) {
    const asOf = /^衆議院 議員一覧（(.+)現在）$/.exec(s.name)?.[1];
    if (asOf !== undefined) return { asOf, url: s.url };
  }
  return null;
}

/**
 * 衆院の名簿が「現在」の 1 枚しかない（#71 / #245）ことの、議案の氏名へのあらわれ（#251）。
 * `data/bills/` の `submitterNames` / `supporterNames` と `submitters` / `supporters` を
 * `data-files.ts` の `readShugiinBillNameStats` が数える。
 */
export interface ShugiinBillNameStats {
  /** 提出者・賛成者の氏名の延べ数 */
  names: number;
  /** そのうち memberId に紐づいた延べ数 */
  linked: number;
  /** 回次ごとの異なり氏名の数と、そのうち現在の名簿にある数 */
  sessions: { session: number; names: number; inRoster: number }[];
  rosterMembers: number;
  /** 名簿の中で正規化後の氏名が重複する人数 */
  rosterDuplicateNames: number;
}

/**
 * 議員に紐づかなかった発言（`data/unmatched.json`。Issue 370）。原因は衆院の名簿が 1 時点しかないこと
 * （Issue 251 / 316）。氏名だけでは紐づけない（同姓同名かつ同一会派の組が実在する。Issue 369）。
 */
export interface UnmatchedSpeechStats {
  speeches: number;
  /** 氏名の異なり */
  speakers: number;
  /** 多い順 */
  sessions: { session: number; speeches: number }[];
}

/** 0 件なら null（無い事実を作らない）。割合は出さず実数だけ。 */
export function unmatchedSpeechCoverage(stats: UnmatchedSpeechStats | null | undefined): UnmatchedSpeechStats | null {
  if (!stats || stats.speeches === 0) return null;
  return stats;
}

/**
 * `unmatched.json` の発言が、直近の取り込みで会議録を取得したどの回次のものか（#1060）。
 * `packages/etl/src/cli.ts` の取得範囲と同じ: 参院は取得対象の回次のうち名簿が在るもの、衆院は会議録の出典 URL が示す回次。
 * 取得対象の回次は議案情報の出典に出る（`meta.sessions` は前回から引き継いだ回次も含む）。
 */
export function countedSpeechSessions(meta: DatasetMeta | undefined): { house: House; sessions: number[] }[] | null {
  const fetched = new Set(sourceSessions(meta, SANGIIN_BILL_SOURCE));
  if (!meta || fetched.size === 0) return null;
  return [
    { house: "sangiin" as const, sessions: rosterScope(meta).sangiinSessions.filter((s) => fetched.has(s)) },
    { house: "shugiin" as const, sessions: shugiinSpeechSessions(meta) },
  ].filter((x) => x.sessions.length > 0);
}

/** 衆院の会議録を取った回次＝手元の名簿が覆う回次（#1643）。出典 URL の sessionFrom〜sessionTo から読む。 */
export function shugiinSpeechSessions(meta: DatasetMeta | undefined): number[] {
  const source = speechCoverage(meta).find((s) => s.house === "shugiin");
  if (!meta || !source) return [];
  const params = new URL(source.url).searchParams;
  const [from, to] = [Number(params.get("sessionFrom")), Number(params.get("sessionTo"))];
  return meta.sessions.filter((s) => from <= s && s <= to);
}

export interface ShugiinBillNameCoverage extends ShugiinBillNameStats {
  /** names - linked */
  unlinked: number;
  /** 異なり氏名がいちばん多い回次（同数なら新しい回次）。回次を定数で書かずデータから選ぶ */
  largest: { session: number; names: number; inRoster: number } | null;
}

/** 氏名が 0 件なら null。割合は出さず実数だけを渡す。 */
export function shugiinBillNameCoverage(stats: ShugiinBillNameStats | null | undefined): ShugiinBillNameCoverage | null {
  if (!stats || stats.names === 0) return null;
  const largest = stats.sessions.reduce<ShugiinBillNameStats["sessions"][number] | null>(
    (best, s) => (best === null || s.names > best.names || (s.names === best.names && s.session > best.session) ? s : best),
    null,
  );
  return { ...stats, unlinked: stats.names - stats.linked, largest };
}

export interface DietCoverage {
  assemblyId: string;
  house: House;
  name: string;
  /** 議員一覧（公式）。assemblies/index.json の sourceUrl */
  sourceUrl: string;
  members: number;
  /** 個人別の記名投票の件数。衆議院は 0（会議録に載る記名投票をまだ取り込んでいない） */
  rollcalls: number;
  rollcallSessions: SessionRange | null;
  /** 個人別の投票記録を収録しているか（参議院のみ true） */
  individualVotes: boolean;
  /** bills/by-session.json の count の合計。衆院の会派態度（推定）の裏づけになる資料 */
  bills: number;
  billSessions: SessionRange | null;
}

export interface LocalCoverage {
  assemblyId: string;
  name: string;
  kind: Assembly["kind"];
  /** 議員名簿（公式） */
  sourceUrl: string;
  members: number;
  rollcalls: number;
  sessions: number;
  /** 会期の原文 */
  sessionRange: { newest: AssemblySession; oldest: AssemblySession } | null;
  /** 会期ごとの一次資料。新しい順 */
  sources: AssemblySession[];
}

export interface Coverage {
  /** ETL が対象にした回次（meta.sessions） */
  metaSessions: SessionRange | null;
  diet: DietCoverage[];
  local: LocalCoverage[];
  totals: {
    dietRollcalls: number;
    dietMembers: number;
    bills: number;
    localRollcalls: number;
    localMembers: number;
    assemblies: number;
  };
}

const HOUSE_OF: Record<string, House> = { "diet-sangiin": "sangiin", "diet-shugiin": "shugiin" };

const sum = <T>(rows: readonly T[], count: (row: T) => number): number => rows.reduce((t, r) => t + count(r), 0);

/**
 * どの数もデータの行を数えた結果で、推定や定数は使わない。
 *
 * `billsBySession`（#408 / #411）と `membersByAssembly`（#441）は必須の引数。optional にすると
 * 渡し忘れが `?? []` で静かに 0 件になる。どちらも全件ではなく集計だけを受け取る。
 *
 * 議員数は `total`（元職を含む）。収録範囲は「何を収録しているか」なので元職も数える。
 * `/` と `/assemblies` が `current` だけを数えるのとは意図的に違う（#351/#355。元職を足すと
 * 参議院が 307 名になり定数 248 を超える）。
 */
export function buildCoverage(
  data: Dataset,
  sessionsByAssembly: ReadonlyMap<string, AssemblySession[]>,
  billsBySession: readonly BillSessionCount[],
  membersByAssembly: readonly MemberAssemblyCount[],
): Coverage {
  const assemblies: readonly Assembly[] = data.assemblies ?? DIET_ASSEMBLIES;
  const memberCount = new Map<string, number>(membersByAssembly.map((r) => [r.assemblyId, r.total]));

  const rollcallSessions = sessionRange(data.rollcalls.map((r) => r.session));
  const diet: DietCoverage[] = assemblies
    .filter((a) => isDietAssemblyId(a.id))
    .map((a) => {
      // rollcalls/index.json は参議院の本会議記名投票。衆議院の記名投票（会議録に載る）はまだ取り込んでいない
      const individualVotes = a.id === "diet-sangiin";
      const house = HOUSE_OF[a.id] ?? "sangiin";
      const houseBills = billsBySession.filter((b) => b.house === house);
      return {
        assemblyId: a.id,
        house,
        name: a.name,
        sourceUrl: a.sourceUrl,
        members: memberCount.get(a.id) ?? 0,
        rollcalls: individualVotes ? data.rollcalls.length : 0,
        rollcallSessions: individualVotes ? rollcallSessions : null,
        individualVotes,
        bills: sum(houseBills, (b) => b.count),
        billSessions: sessionRange(houseBills.map((b) => b.session)),
      };
    });

  const local: LocalCoverage[] = assemblies
    .filter((a) => !isDietAssemblyId(a.id))
    .map((a) => {
      // sessions.json は新しい順が契約（DATA_CONTRACT）だが、念のため date 降順に並べ直す
      const sessions = [...(sessionsByAssembly.get(a.id) ?? [])].sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0));
      const newest = sessions[0];
      const oldest = sessions.at(-1);
      return {
        assemblyId: a.id,
        name: a.name,
        kind: a.kind,
        sourceUrl: a.sourceUrl,
        members: memberCount.get(a.id) ?? 0,
        rollcalls: sum(sessions, (s) => s.rollcalls),
        sessions: sessions.length,
        sessionRange: newest && oldest ? { newest, oldest } : null,
        sources: sessions,
      };
    });

  return {
    metaSessions: sessionRange(data.meta?.sessions ?? []),
    diet,
    local,
    totals: {
      dietRollcalls: sum(diet, (d) => d.rollcalls),
      dietMembers: sum(diet, (d) => d.members),
      bills: sum(billsBySession, (b) => b.count),
      localRollcalls: sum(local, (l) => l.rollcalls),
      localMembers: sum(local, (l) => l.members),
      assemblies: assemblies.length,
    },
  };
}

/** 会期の範囲を原文で。1 会期なら 1 つだけ */
export function formatLocalSessionRange(c: LocalCoverage): string | null {
  if (!c.sessionRange) return null;
  const { newest, oldest } = c.sessionRange;
  return newest.id === oldest.id ? newest.label : `${oldest.label} 〜 ${newest.label}`;
}
