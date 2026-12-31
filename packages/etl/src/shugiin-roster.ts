import type { Member, MemberDeparture } from "@seiji-kiroku/shared";
import { mergeRosters, rostersBefore } from "./aggregate.ts";
import { todayInJapan } from "./default-sessions.ts";
import { groupChangesOf } from "./shugiin-group-changes.ts";
import type { ListedSession } from "./sources/diet-sessions.ts";

/** 衆院の名簿 1 枚。`asOf` は一覧の上部の「…現在」の日付。 */
export interface ShugiinRoster { asOf?: string; members: readonly Member[] }

/** 前回出力の衆院議員（元職を含む）。`session` は前回出力の最新回次。 */
export interface PreviousShugiin extends ShugiinRoster { session: number }

/**
 * 一度に名簿から消えてよい人数。これを超えたら、辞職ではなく取り漏れとみなして止める。
 * 名簿は 50 音の行ごとに 10 ページで、2 人以上載るページの最小は「わ」行の 13 人（2026-12-28）。それより小さくしてある。
 */
export const MAX_VANISHED = 10;

/**
 * 名簿から外れた理由と日を一次資料で確かめた人（#1045）。鍵は「議員 id 最後に載っていた名簿の日付」。
 * 名簿には外れた理由も日も書かれていないので、ここに無い人のページには何も書かない。
 */
const CONFIRMED_DEPARTURES: ReadonlyMap<string, MemberDeparture> = new Map([
  ["h_42df80d20e 2026-02-18", {
    date: "2026-09-17", reasonText: "逝去",
    sourceName: "衆議院 本会議 第5号（2026年10月27日）の会議録", sourceUrl: "https://kokkai.ndl.go.jp/txt/122205254X00520261027/2",
  }],
]);

/**
 * 今日の名簿を前回出力につなぐ（#1045）。衆院の名簿は「現在」の 1 枚だけなので、外れた人は前回出力にしか残っていない。
 * 外れた人は `current: false` にして、最後に載っていた名簿の日付を持たせる。辞めた日は名簿から分からないので書かない。
 */
export function continueShugiinRoster(previous: PreviousShugiin, today: ShugiinRoster, session: number, dates?: ListedSession): { asOf?: string; members: Member[] } {
  const before = new Map(previous.members.map((m) => [m.id, m]));
  const seated = previous.members.filter((m) => m.current !== false);
  assertSamePeople(before, today.members);

  const elected = isAfterElection(before, today.members);
  // 総選挙のあとの名簿は次の国会の議員の一覧である。次の国会をまだ取り込めない間に当てると、
  // 初当選の人が前の国会に居たことになる。だから次の国会が来るまで前の名簿のままにする。
  const early = elected && session <= previous.session;
  if (early) console.warn(`::warning::衆院の名簿（${today.asOf ?? "日付なし"}）は総選挙のあとのもの。第${session}回の議員ではないので、次の国会を取り込むまで前の名簿を使う（#1045）`);
  const listedNow = session <= previous.session && isAfterClosing(dates, previous.asOf, today.asOf) ? keepAtClosing(before, today, session) : today;
  const roster: ShugiinRoster = early ? { asOf: previous.asOf, members: seated } : listedNow;

  const listed = new Set(roster.members.map((m) => m.id));
  const gone = seated.filter((m) => !listed.has(m.id));
  // 総選挙では大勢が入れ替わるので、入れ替わりの数ではなく全体の人数で見る。
  const vanished = elected ? seated.length - roster.members.length : gone.length;
  if (vanished > MAX_VANISHED) {
    throw new Error(`衆院の名簿から一度に ${vanished} 人が消えた（${seated.length} 人 → ${roster.members.length} 人、上限 ${MAX_VANISHED} 人）。名簿の取り漏れとみなして止める（#1045）: ${gone.slice(0, 20).map((m) => m.name).join("、")}`);
  }

  const leftDuringSession = rostersBefore(previous.members, session + 1).find((r) => r.session === session)?.members.filter((m) => !listed.has(m.id)) ?? [];
  const merged = mergeRosters([
    ...rostersBefore(previous.members, session),
    { session, members: [...roster.members.map((m) => ({ ...m, terms: m.terms.slice(0, 1) })), ...leftDuringSession] },
  ]);
  const seenOn = { previousAsOf: previous.asOf, asOf: today.asOf, today: todayInJapan() };
  const listedToday = new Map(early ? [] : today.members.map((m) => [m.id, m]));
  const members = merged.map((merge): Member => {
    const groupChanges = groupChangesOf(before.get(merge.id), listedToday.get(merge.id), seenOn);
    const m = { ...merge, ...(groupChanges.length ? { groupChanges } : {}) };
    if (listed.has(m.id)) return { ...m, current: true };
    const lastListedAsOf = m.lastListedAsOf ?? previous.asOf;
    const departure = CONFIRMED_DEPARTURES.get(`${m.id} ${lastListedAsOf}`);
    return { ...m, current: false, ...(lastListedAsOf ? { lastListedAsOf } : {}), ...(departure ? { departure } : {}) };
  });
  return { asOf: roster.asOf, members };
}

/** 会期中か会期後の名簿を既に当てた回次に、会期が終わったあとの名簿が出たか。 */
function isAfterClosing(dates: ListedSession | undefined, previousAsOf = "", asOf = ""): boolean {
  return dates?.closes !== undefined && previousAsOf >= dates.convened && asOf > dates.closes;
}

/**
 * 会期のあとの名簿からは、外れた人だけを読む。閉会中に変わった会派と新しく載った人は、次の国会から当てる。
 * 終わった国会に当てると、その国会の会派が、その国会には無かった会派になる。変更そのものは `groupChanges` にすぐ記録する。
 */
function keepAtClosing(before: ReadonlyMap<string, Member>, today: ShugiinRoster, session: number): ShugiinRoster {
  const members: Member[] = [];
  const waiting: string[] = [];
  for (const m of today.members) {
    const p = before.get(m.id);
    const seated = p?.terms[0]?.sessionTo === session;
    if (seated) members.push(p);
    if (!seated || p.terms[0].group !== m.terms[0].group) waiting.push(`${m.name}（${m.terms[0].group}）`);
  }
  if (waiting.length) console.warn(`::warning::衆院の名簿（${today.asOf}）は第${session}回の閉会後のもの。会派が変わった人と新しく載った人 ${waiting.length} 人は、次の国会から当てる: ${waiting.slice(0, 20).join("、")}`);
  return { asOf: today.asOf, members };
}

/** 続けて載っている人の過半で当選回数が増えていれば、総選挙のあとの名簿である。 */
function isAfterElection(before: ReadonlyMap<string, Member>, today: readonly Member[]): boolean {
  const continuing = today.flatMap((m) => {
    const p = before.get(m.id);
    return p && p.current !== false ? [timesElected(m) > timesElected(p)] : [];
  });
  return continuing.filter(Boolean).length * 2 > continuing.length;
}

/**
 * 衆院の id は氏名とふりがなから作るので、同姓同名（同じふりがな）の新人は前の人と同じ id になる。
 * 当選回数が減った人と、当選回数がそのままで別の選挙区から戻った人は、同じ人とは言えないので止める。
 */
function assertSamePeople(before: ReadonlyMap<string, Member>, today: readonly Member[]): void {
  const doubtful = today.filter((m) => {
    const p = before.get(m.id);
    if (!p) return false;
    const [was, now] = [timesElected(p), timesElected(m)];
    return now < was || (now === was && p.current === false && p.terms[0].district !== m.terms[0].district);
  });
  if (doubtful.length) {
    throw new Error(`衆院の名簿に、前の議員と同姓同名の別人かもしれない人が ${doubtful.length} 人いる（当選回数がつながらない。#1045）: ${doubtful.map((m) => `${m.id} ${m.name}`).join("、")}`);
  }
}

const timesElected = (m: Member): number => m.terms[0]?.timesElected ?? NaN;
