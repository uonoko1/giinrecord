import type { Bill, House, Member, MemberDetail, MemberSpeeches, MemberSummary, MemberTerm, Question, RollCall, RollCallSummary, Speech, SpeechEntry, TimelineEntry, VoteValue } from "@seiji-kiroku/shared";
import { toSummary } from "./sources/sangiin-members.ts";
import { groupAt } from "./group-history.ts";
import { assemblyIdOf } from "./assemblies.ts";
import { tenureVerified } from "./match-votes.ts";
import type { MatchedBill } from "./match-bills.ts";
import type { MatchedAttendance } from "./match-attendance.ts";
import type { MatchedCommitteeRole } from "./match-committee.ts";
import type { MatchedCabinetRole } from "./match-cabinet.ts";

/**
 * 行に書かれている回次。`cabinetRole` は回次を持たない（大臣の任免は内閣が行い、回次と結びつかない。#1152）。
 * `entry.session` を直に読まずにこれを通すこと。`as` で押し通すと `undefined` が鍵に静かに混ざる。
 */
export function sessionField(entry: TimelineEntry): number | undefined {
  return "session" in entry && typeof entry.session === "number" ? entry.session : undefined;
}

/** 集約結果。ファイルへの書き出しは dataset.ts が担う。 */
export interface Aggregated {
  /** `members/index.json`。 */
  index: MemberSummary[];
  /** `members/{id}.json`。名簿の全員分。timeline に speech 行は入らない（#242）。 */
  details: MemberDetail[];
  /** `members/{id}/speeches.json`。発言のある議員だけ（#242。timeline から分けたのは転送量のため。#263）。 */
  speeches: MemberSpeeches[];
  /** `rollcalls/index.json`。日付降順。 */
  rollCalls: RollCallSummary[];
}

/**
 * 回次 targets を突合するのに取得する名簿の回次。第N回の名簿は会期後の時点のもので会期中の退任者を含まないので、
 * 連続する回次のブロックごとに先頭の 1 つ前も取る（#103 レビュー）。
 */
export function rosterSessionsFor(targets: readonly number[]): number[] {
  const set = new Set(targets);
  const out = new Set<number>();
  for (const s of set) {
    if (!set.has(s - 1)) out.add(s - 1);
    out.add(s);
  }
  return [...out].sort((a, b) => a - b);
}

/** 対象外の回次から引き継ぐ timeline の 1 行（#103）。cli.ts が前回出力から読む。 */
export interface CarriedEntry { memberId: string; entry: TimelineEntry }

/** 1回次分の名簿（parseMemberList の出力）。 */
export interface Roster { session: number; members: readonly Member[] }

/**
 * 回次ごとの名簿をプロフィール ID で 1 人に統合する。氏名などの表記は最新回次に従う。
 * 個票は項目ごとに畳まず最新の名簿で差し替える（#1283）: 参院の名簿の [ ] は「通称名使用議員の本名」なので、新しい名簿に
 * 無いのは「もう通称使用ではない」という記載であり、古い本名を残すと誤りになる。前回出力から消えた項目は cli.ts の lostMemberFields が止める。
 * terms は隣接する回次で同じなら 1 つに畳み、新しい順。current は最新回次の名簿に載っているか（退任者も残す）。
 */
export function mergeRosters(rosters: readonly Roster[]): Member[] {
  if (rosters.length === 0) throw new Error("no rosters to merge");
  const ordered = [...rosters].sort((a, b) => a.session - b.session);
  const latest = ordered[ordered.length - 1].session;
  const byId = new Map<string, { member: Member; terms: MemberTerm[] }>();
  let previous: number | undefined;
  for (const { session, members } of ordered) {
    for (const m of members) {
      const entry = byId.get(m.id) ?? { member: m, terms: [] };
      entry.member = m;
      for (const t of m.terms) {
        const last = entry.terms[entry.terms.length - 1];
        // 手元の直前の名簿にも同じ条件で載っていれば、間の回次を取得していなくても続きとして畳む
        if (last && sameTerm(last, t) && last.sessionTo === previous) last.sessionTo = session;
        else entry.terms.push({ ...t, sessionFrom: session, sessionTo: session });
      }
      byId.set(m.id, entry);
    }
    previous = session;
  }
  return [...byId.values()].map(({ member, terms }) => ({
    ...member,
    terms: [...terms].reverse(),
    current: terms[terms.length - 1].sessionTo === latest,
  }));
}

/**
 * mergeRosters の逆。前回出力の議員から、`before` より前の回次ごとの名簿を取り出す（#1643）。
 * 衆院の名簿は「現在」の 1 枚しか公開されないので、過ぎた回次の名簿は前回出力の terms にしか残っていない。
 */
export function rostersBefore(members: readonly Member[], before: number): Roster[] {
  const bySession = new Map<number, Member[]>();
  for (const m of members) {
    for (const t of m.terms) {
      for (let s = t.sessionFrom; s <= (t.sessionTo ?? t.sessionFrom) && s < before; s++) {
        bySession.set(s, [...(bySession.get(s) ?? []), { ...m, terms: [t] }]);
      }
    }
  }
  return [...bySession].map(([session, list]) => ({ session, members: list }));
}

const sameTerm = (a: MemberTerm, b: MemberTerm) => a.house === b.house && a.group === b.group && a.district === b.district && a.from === b.from && a.to === b.to;

/** その採決でその会派の多数票。同数（0 対 0 を含む）なら undefined。会派の方針を推定するものではない。 */
export function groupMajority(rollCall: RollCall, group: string): VoteValue | undefined {
  const g = rollCall.groups.find((x) => x.group === group);
  if (!g || g.yes === g.no) return undefined;
  return g.yes > g.no ? "賛成" : "反対";
}

/** `result` は公表された得票。可否は多数決から推論せず、議案情報の審議結果（原文）が突合できたときだけ添える。 */
export function summarizeRollCall(rc: RollCall, decision?: string): RollCallSummary {
  const tally = `賛成 ${rc.totals.yes}・反対 ${rc.totals.no}`;
  return {
    id: rc.id, ...(rc.house ? { house: rc.house } : {}), session: rc.session, date: rc.date, title: rc.title,
    totals: rc.totals, result: decision ? `${decision}（${tally}）` : tally, sourceUrl: rc.sourceUrl,
  };
}

/**
 * 名簿と突合済みの記録から、議員ごとの timeline（`members/{id}.json`）・発言（`members/{id}/speeches.json`）・一覧を組み立てる。
 * - memberId が空の票・発言は unmatched.json 側で扱うので入れない。名簿に無い memberId は名寄せの不整合なので例外（黙って捨てない）。
 * - 発言は timeline ではなく speeches に入る（#242）。counts.speeches は役職付きも含めた行数。
 * - 衆院 議案（#73）: submitters / supporters は 提出者 / 賛成者 の bill 行（事実）。提出回次の会派が賛成会派／反対会派に
 *   載っていれば stance 行（推定。記録するのは会派名であって本人の賛否ではない）。衆院の受理日が無い議案は行にしない。
 *   元職には作らない。議案に採決の日が無く、外れたあとの採決まで付いてしまうため（#1045。前回出力の行を carried で戻す）。
 * - 委員会出席（#109）は出席した発議者だけなので bill 行にせず、counts にも数えない。
 * - 委員会の役職（#244）は在任期間ではなく出席の事実。date は出席した最初の会議の日。
 * - counts は採決・議案・発言・質問主意書の 4 つ。stance・attendance・committeeRole・cabinetRole は数えない。
 */
export function buildDataset(
  members: readonly Member[],
  rollCalls: readonly RollCall[],
  /** 採決 id → 議案情報の審議結果（原文）。 */
  decisions: ReadonlyMap<string, string> = new Map(),
  speeches: readonly Speech[] = [],
  /** 参法の発議者（matchBills）。 */
  bills: readonly MatchedBill[] = [],
  /** 衆院 議案（matchShugiinBills）。 */
  shugiinBills: readonly Bill[] = [],
  /** 質問主意書（matchQuestions）。 */
  questions: readonly Question[] = [],
  /** 委員会に発議者として出席した記録（matchAttendance）。 */
  attendance: readonly MatchedAttendance[] = [],
  /** 委員会の委員長・理事・委員として出席した記録（matchCommitteeRoles）。 */
  committeeRoles: readonly MatchedCommitteeRole[] = [],
  /** 対象外の回次から引き継ぐ行（#103）。 */
  carried: readonly CarriedEntry[] = [],
  /** 閣僚等の役職（#1152）。`carried` の後ろなのは cli.ts の引数の位置を動かさないため。 */
  cabinetRoles: readonly MatchedCabinetRole[] = [],
): Aggregated {
  const summarize = (rc: RollCall) => summarizeRollCall(rc, decisions.get(rc.id));
  const slots = new Map<string, MemberSlot>(members.map((m) => [m.id, { member: m, timeline: [], speeches: [] }]));
  const slotOf = (memberId: string, what: string): MemberSlot => {
    const slot = slots.get(memberId);
    if (!slot) throw new Error(`${what} refers to unknown memberId ${memberId}`);
    return slot;
  };
  // 名寄せに使った名簿の院と食い違ったら名寄せの不整合（黙って捨てない）。
  const timelineIn = (memberId: string, what: string, house: House, why: string): TimelineEntry[] => {
    const { member, timeline } = slotOf(memberId, what);
    if (member.house !== house) throw new Error(`${what} refers to member ${memberId} of house ${member.house} (${why})`);
    return timeline;
  };

  for (const rc of rollCalls) {
    for (const v of rc.votes) {
      if (v.memberId === "") continue;
      const groupValue = groupMajority(rc, v.group);
      slotOf(v.memberId, `vote in ${rc.id} ("${v.nameText}")`).timeline.push({
        kind: "vote", session: rc.session, date: rc.date, rollCallId: rc.id, title: rc.title, value: v.value,
        result: summarize(rc).result, ...(groupValue ? { groupValue } : {}), sourceUrl: rc.sourceUrl,
      });
    }
  }
  for (const s of speeches) {
    if (!s.memberId) continue;
    const slot = slotOf(s.memberId, `speech ${s.id} ("${s.speakerText}")`);
    // 院の一致は求めない（#313。会議録の院は会議の院で、他院の大臣も答弁に立つ）。代わりにその回次の在職を求める（#230）。
    if (!tenureVerified(slot.member, { session: s.session, date: s.date })) {
      throw new Error(`speech ${s.id} ("${s.speakerText}", session ${s.session}) refers to member ${s.memberId} whose tenure in that session is not verifiable from the roster (#230)`);
    }
    slot.speeches.push({
      kind: "speech", session: s.session, date: s.date, speechId: s.id, meeting: s.meeting, excerpt: s.excerpt, chars: s.chars,
      ...(s.position ? { position: s.position } : {}), sourceUrl: s.sourceUrl,
    });
  }
  for (const b of bills) {
    slotOf(b.memberId, `bill ${b.billId}`).timeline.push({
      kind: "bill", session: sessionOfBillId(b.billId), date: b.date, billId: b.billId, title: b.title, role: b.role,
      ...(b.submitterText ? { submitterText: b.submitterText } : {}), ...(b.status ? { status: b.status } : {}), sourceUrl: b.sourceUrl,
    });
  }
  for (const b of shugiinBills) {
    const date = b.received?.shugiin;
    if (!date) continue;
    const base = { session: b.session, date, billId: b.id, title: b.title, ...(b.status ? { status: b.status } : {}), sourceUrl: b.sourceUrl };
    for (const [role, ids] of [["提出者", b.submitters], ["賛成者", b.supporters]] as const) {
      for (const memberId of ids ?? []) {
        slotOf(memberId, `shugiin bill ${b.id} ${role}`).timeline.push({
          kind: "bill", ...base, role, ...(b.submitterText ? { submitterText: b.submitterText } : {}),
        });
      }
    }
    const stance = b.shugiinGroupStance;
    if (!stance) continue;
    for (const m of members) {
      if (m.house !== "shugiin" || m.current === false) continue;
      const group = groupAt(m, b.session)?.group;
      if (!group) continue;
      const side = stance.yes.includes(group) ? "賛成" : stance.no.includes(group) ? "反対" : undefined;
      if (!side) continue;
      slots.get(m.id)!.timeline.push({ kind: "stance", estimated: true, ...base, group, stance: side, stanceText: stance.stanceText });
    }
  }
  for (const q of questions) {
    for (const memberId of q.submitters ?? []) {
      slotOf(memberId, `question ${q.id}`).timeline.push({
        kind: "question", session: q.session, date: q.date, questionId: q.id, title: q.title,
        ...(q.submitterText ? { submitterText: q.submitterText } : {}), ...(q.status ? { status: q.status } : {}),
        ...(q.answerDate ? { answerDate: q.answerDate } : {}), ...(q.answerUrl ? { answerUrl: q.answerUrl } : {}), sourceUrl: q.sourceUrl,
      });
    }
  }
  for (const a of attendance) {
    timelineIn(a.memberId, `attendance ${a.meetingId} ("${a.nameText}")`, "sangiin", "参院の委員会の発議者は参議院議員").push({
      kind: "attendance", estimated: false, session: a.session, date: a.date, meetingId: a.meetingId, meeting: a.meeting,
      role: a.role, bills: a.bills.map((b) => ({ ...b })), sourceUrl: a.sourceUrl,
    });
  }
  for (const c of committeeRoles) {
    timelineIn(c.memberId, `committeeRole ${c.firstMeetingId} ("${c.nameText}")`, c.house, `会議の院は ${c.house}`).push({
      kind: "committeeRole", estimated: false, session: c.session,
      date: c.firstDate, committee: c.committee, role: c.role, meetings: c.meetings,
      firstDate: c.firstDate, lastDate: c.lastDate, meetingId: c.firstMeetingId, sourceUrl: c.sourceUrl,
    });
  }
  // 1 人 × 1 役職で 1 行。date は内閣の発足日（終わった内閣は `pastRoleDate`）。回次は名簿に無いので持たない（#1141 / #1152）。
  for (const c of cabinetRoles) {
    timelineIn(c.memberId, `cabinetRole ${c.role} ("${c.nameText}")`, c.house, `名簿の院は ${c.house}`).push({
      kind: "cabinetRole", estimated: false, date: c.effectiveDate,
      section: c.kind, role: c.role, effectiveDateText: c.effectiveDateText, cabinet: c.cabinet, sourceUrl: c.sourceUrl,
      ...(c.past ? { past: { ...c.past } } : {}),
    });
  }
  // 引き継ぎ行は再解釈せずに戻す。speech は speeches 側へ（#242）。
  for (const c of carried) {
    const slot = slotOf(c.memberId, `carried ${c.entry.kind} (session ${String(sessionField(c.entry))})`);
    if (c.entry.kind === "speech") slot.speeches.push(c.entry);
    else slot.timeline.push(c.entry);
  }

  // 付託と審議状況は議案の事実なので、引き継ぎ行にも今の Bill の値を写す（#1377 / S-01。元職の stance 行は #1045）。
  const billOf = new Map(shugiinBills.map((b) => [b.id, b]));
  const withBillFacts = (e: TimelineEntry): TimelineEntry => {
    if (e.kind === "stance") return { ...e, status: billOf.get(e.billId)?.status ?? e.status };
    if (e.kind !== "bill") return e;
    // 古い referral は置き換え、無ければ外す
    const { referral: _previous, ...rest } = e;
    const referral = billOf.get(e.billId)?.referral;
    return referral ? { ...rest, referral } : rest;
  };
  const slotsInOrder = members.map((m) => slots.get(m.id)!);
  // assemblyId（#156）は国会の名簿パーサが付けないので補う。toSummary も同じ assemblyIdOf を使う。
  const details = slotsInOrder.map(({ timeline }, i): MemberDetail => ({
    ...members[i], assemblyId: assemblyIdOf(members[i]), timeline: timeline.map(withBillFacts).sort(byDateDesc),
  }));
  const speechFiles = members.flatMap((m, i): MemberSpeeches[] => {
    const list = slotsInOrder[i].speeches;
    return list.length > 0 ? [{ id: m.id, speeches: [...list].sort(byDateDesc) }] : [];
  });
  // counts.speeches は speeches.json の行数と一致しなければならない（validateDataset の不変条件。#251）。
  const index = members.map((m, i) => {
    const { timeline, speeches: spoken } = slotsInOrder[i];
    const count = (kind: TimelineEntry["kind"]) => timeline.filter((e) => e.kind === kind).length;
    return { ...toSummary(m), counts: { rollcalls: count("vote"), bills: count("bill"), speeches: spoken.length, questions: count("question") } };
  });
  return { index, details, speeches: speechFiles, rollCalls: rollCalls.map(summarize).sort(byDateDesc) };
}

interface MemberSlot { member: Member; timeline: TimelineEntry[]; speeches: SpeechEntry[] }

/** 参法の billId `{回次}-{種別}-{番号}`（docs/DATA_CONTRACT.md）の回次。形が違えば例外（推定しない）。 */
function sessionOfBillId(billId: string): number {
  const m = billId.match(/^(\d+)-/);
  if (!m) throw new Error(`billId without session prefix: ${billId}`);
  return +m[1];
}

type Sortable = { date: string; kind?: TimelineEntry["kind"]; id?: string; rollCallId?: string; speechId?: string; billId?: string; questionId?: string; meetingId?: string };
const KIND_ORDER: Record<TimelineEntry["kind"], number> = { vote: 0, bill: 1, stance: 2, question: 3, attendance: 4, committeeRole: 5, cabinetRole: 6, speech: 7 };
const sortKey = (x: Sortable) => x.rollCallId ?? x.speechId ?? x.billId ?? x.questionId ?? x.meetingId ?? x.id ?? "";
const byDateDesc = (a: Sortable, b: Sortable) =>
  cmp(b.date, a.date) || KIND_ORDER[a.kind ?? "vote"] - KIND_ORDER[b.kind ?? "vote"] || cmp(sortKey(b), sortKey(a));
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
