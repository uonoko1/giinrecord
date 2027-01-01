import { fileURLToPath } from "node:url";
import type { Bill as SharedBill, House, Member, Nomination, Question, RollCall, Speech } from "@seiji-kiroku/shared";
import { listRollCalls, parseRollCall, RollCallParseError, standingVoteNote, voteListUrl } from "./sources/sangiin-votes.ts";
import { voteSearchUrl } from "./sources/shugiin-votes.ts";
import { fetchSangiinNominations } from "./sources/sangiin-nominations.ts";
import { nominationSearchUrl } from "./sources/shugiin-nominations.ts";
import { lostNominations, readNominations } from "./nominations.ts";
import { votedBillIds } from "./link-shugiin-votes.ts";
import { fetchMembers, memberListUrl, unmatchedGroups } from "./sources/sangiin-members.ts";
import { fetchShugiinMembers, memberListUrl as shugiinMemberListUrl, unmatchedShugiinGroups } from "./sources/shugiin-members.ts";
import { cacheClosedSessionsEnabled, fetchText, setLatestSession } from "./fetch.ts";
import { speechPageUrl, type SpeechScope } from "./sources/kokkai-speeches.ts";
import { loadKokkai } from "./kokkai.ts";
import { matchVotes, type GroupMismatch } from "./match-votes.ts";
import { defaultSessions } from "./default-sessions.ts";
import { shardUnmatched, type UnmatchedRow } from "./unmatched.ts";
import { carriedMisfiled, currentDietSessions, misfiledRollCall } from "./session-dates.ts";
import { billListUrl, committeeBills, fetchBills, matchBillResults, toBillDecisions, type Bill } from "./sources/sangiin-bills.ts";
import { matchSpeeches, speechRosters } from "./match-speeches.ts";
import { matchBills } from "./match-bills.ts";
import { addShugiinBillPage, fetchShugiinBills, shugiinBillListUrl } from "./sources/shugiin-bills.ts";
import { fetchOfficialGroupNames, type OfficialGroupNames } from "./sources/shugiin-groups.ts";
import { matchShugiinBills } from "./match-shugiin-bills.ts";
import { fetchShugiinQuestions, shugiinQuestionListUrl } from "./sources/shugiin-questions.ts";
import { fetchSangiinQuestions, sangiinQuestionListUrl } from "./sources/sangiin-questions.ts";
import { matchQuestions } from "./match-questions.ts";
import { attendancePageUrl } from "./sources/kokkai-attendance.ts";
import { matchAttendance, type MatchedAttendance } from "./match-attendance.ts";
import { committeePageUrl } from "./sources/kokkai-committee.ts";
import { matchCommitteeRoles, type MatchedCommitteeRole } from "./match-committee.ts";
import { CABINET, fetchCabinetPosts, meiboPageUrl } from "./sources/kantei-cabinet.ts";
import { matchCabinetPosts, type MatchedCabinetRole } from "./match-cabinet.ts";
import { pastCabinetRoles, readCabinetHistory } from "./match-past-cabinets.ts";
import { PAST_CABINET_INDEX_URL } from "./sources/kantei-past-cabinets.ts";
import { buildDataset, mergeRosters, rosterSessionsFor, type Roster } from "./aggregate.ts";
import { continueShugiinRoster } from "./shugiin-roster.ts";
import { narrowGroupChanges, withFullGroupNames } from "./shugiin-group-changes.ts";
import { dietAssemblies, readSessionsOnDisk, readShugiinRosterAsOf, validateDataset, writeDataset } from "./dataset.ts";
import { carriedTenureVerified, dropCarriedCommitteeRoles, dropCarriedSpeeches, formerStances, lostBillFields, lostDecisions, lostMemberFields, lostSessionEntries, lostTimelineEntries, lostVoteMatches, planSessions, readCarried, readRollCallIndex, readSessionCounts, restoreDecisions, rosterCoveredSessions, sessionsWithoutRoster, shugiinBillSessions, unmatchedMagnitudeExceeded, unmatchedMagnitudeLimit } from "./sessions.ts";
import { readMemberIndex } from "./local-assemblies.ts";

/**
 * ETL entry point. S1: House of Councillors members and roll-call votes. S2: plenary speeches (国会会議録API; 参院、#73 から衆院も).
 * Writes normalized JSON under ../../data/ (committed to the repo, CC BY 4.0):
 *   assemblies/index.json（国会の2議会。#156。地方議会は別 Issue の ETL が足す）,
 *   members/index.json, members/{id}.json, rollcalls/index.json, rollcalls/{session}/{id}.json,
 *   bills/index.json, bills/{session}/{id}.json（衆院 議案情報。S5 #72）,
 *   unmatched.json, unmatched-bills.json, unmatched-groups.json, group-mismatch.json, diet-sessions.json, misfiled-rollcalls.json, meta.json
 *   （timeline には委員会出席の attendance 行も入る。#109）
 * then runs validateDataset (docs/DATA_CONTRACT.md) and exits non-zero on any violation.
 * Usage: pnpm etl [session...]   (default: defaultSessions)
 * 回次の扱い（#103、sessions.ts）: ネットワークから取得するのは指定された回次（無ければ既定の直近 5 回次）だけ。
 * data/ に既にある他の回次（第200〜216回など、手動実行で足した分）は前回出力から引き継ぐ（採決は現行名簿で再突合）ので、
 * 部分実行で他回次の出力は消えず、日次実行が毎日全回次を取り直すこともない。
 */
const DATA = fileURLToPath(new URL("../../../data/", import.meta.url));
/**
 * 取得する会議の範囲（Issue #242）。"all" = nameOfMeeting を付けない ＝ 本会議に加えて委員会・分科会・
 * 審査会・連合審査会・公聴会・調査会。委員会を含めるのは「議員が何をしたか」を個人の記録として残すため
 * （衆院議員 465 名中 195 名は個人の行為が 1 行も無かった。#237）。
 */
const SPEECH_SCOPE: SpeechScope = "all";

/** 壊れた出力を data/ に書かずに止める（前回出力からの後退・契約違反）。 */
function refuseToPublish(header: string, lines: string[], footer?: string): never {
  console.error(header);
  for (const line of lines) console.error(`  ${line}`);
  if (footer) console.error(`  ${footer}`);
  process.exit(1);
}

/** 名簿の会派略称のうち対応表に無いもの。ETL は止めず原文のまま出し、運用者が対応表に追記する（Issue #36）。 */
function warnUnknownGroups(label: string, table: string, groups: { group: string; memberIds: string[] }[]): void {
  if (!groups.length) return;
  console.warn(`unknown ${label}group abbreviations: ${groups.length} (see data/unmatched-groups.json; add to ${table})`);
  for (const g of groups) console.warn(`  ${g.group}: ${g.memberIds.join(", ")}`);
}

/** 発言のうち名簿に紐づいた数と、そのうち役職付きの数。 */
function speechTally(speeches: Speech[]): string {
  const matched = speeches.filter((s) => s.memberId);
  return `${matched.length} matched, ${matched.filter((s) => s.position).length} with position`;
}
const requested = process.argv.slice(2).map(Number).filter(Boolean);
const onDisk = await readSessionsOnDisk(DATA);
const plan = planSessions(requested.length ? requested : await defaultSessions(onDisk), onDisk);
const targets = plan.targets;
console.log(`sessions: ${targets.join(" ")}${plan.carried.length ? ` (carried from data/: ${plan.carried.join(" ")})` : ""}`);
const fetchedAt = new Date().toISOString();
const carried = await readCarried(DATA, plan.carried);
if (carried.withoutSession) console.warn(`carried: ${carried.withoutSession} timeline entries without session (output older than #103) cannot be carried; run \`pnpm etl <session>\` for those sessions to regenerate them`);

// Members: 回次ごとの名簿をプロフィールIDで統合する。current は最新回次の名簿に載っているか（辞職・補選で入れ替わった人も残す）。
// 名簿ページは各回次の終了後時点なので、最小回次の1つ前の名簿も取って会期中に退任した議員を覆う（rosterSessionsFor）。
// 引き継ぐ回次の採決も現行名簿で再突合するので、名簿は targets ∪ carried の全回次分を取る（第215回以前は公開されておらず 404 → 無い事実として飛ばす）。
const memberSession = Math.max(...plan.all);
// 作り直し（#294）で「最新回次以外はキャッシュから読む」を判定するための基準。
// 実測（2026-08-26）で追記が入るのは最新回次だけだったので、これより古い回次だけを対象にする。
// ETL_CACHE_CLOSED_SESSIONS=1 を立てた実行以外では、この値を設定してもキャッシュは使われない。
setLatestSession(memberSession);
if (cacheClosedSessionsEnabled()) {
  console.log(`cache: ETL_CACHE_CLOSED_SESSIONS=1 (sessions < ${memberSession} are read from .cache when present; session ${memberSession} is always re-fetched)`);
}
const rosters: Roster[] = [];
for (const session of rosterSessionsFor(plan.all)) {
  const roster = await fetchMembers(session);
  if (!roster) { console.log(`session ${session}: no roster published (404)`); continue; }
  console.log(`session ${session}: ${roster.length} members in roster`);
  rosters.push({ session, members: roster });
}
const members = mergeRosters(rosters);
console.log(`members: ${members.length} (${members.filter((m) => m.current).length} current)`);
// 名簿の会派略称は正式名称に解決して公開する。
const groupsUnknown = unmatchedGroups(members);
warnUnknownGroups("", "sangiin-groups.ts", groupsUnknown);
// 衆院: 公開されているのは「現在」の名簿だけ（Issue #71）。過ぎた回次の分は、その回次が最新だった頃に取った名簿を前回出力から戻す（#1643）。
// 戻さないと、新しい回次が始まった日に前の回次の衆院の記録（第221回の発言 34,261 件など）が在職未確認で全部落ちる。
// 参院の採決は参院名簿（members）、衆院の記名投票は衆院名簿に突合する。衆院名簿は 衆院 議案の提出者・賛成者（matchShugiinBills）と衆院本会議の発言（matchSpeeches）の名寄せにも使う。公開する index には両院を並べる（house で区別）。
// 会期の途中で外れた人も、総選挙で外れた人も、元職として残す（#1045）。
const listedSessions = await currentDietSessions(DATA);
const dietSessions = listedSessions.map(({ session, convened }) => ({ session, convened }));
const officialGroups = await fetchOfficialGroupNames().catch((e: Error): OfficialGroupNames => {
  console.warn(`::warning::衆院の会派の一覧が読めないので、対応表だけで正式名称にする: ${e.message}`);
  return new Map();
});
const shugiinListed = await fetchShugiinMembers(memberSession);
const shugiinToday = { ...shugiinListed, members: shugiinListed.members.map((m) => withFullGroupNames(m, officialGroups)) };
const shugiinPrevious = carried.members.filter((m) => m.house === "shugiin").map(({ timeline: _timeline, ...m }) => withFullGroupNames(m, officialGroups));
const shugiin = continueShugiinRoster({ asOf: await readShugiinRosterAsOf(DATA), session: Math.max(...onDisk), members: shugiinPrevious }, shugiinToday, memberSession, listedSessions.find((s) => s.session === memberSession));
const shugiinCovered = rosterCoveredSessions(shugiin.members);
// 衆院の発言と委員会を取る回次。targets のうち名簿が覆う回次と、常に memberSession（#236）。
const shugiinTargets = shugiinCovered.filter((s) => s === memberSession || targets.includes(s));
const shugiinCoverage = `roster covers sessions ${shugiinCovered.join(" ")} only`;
console.log(`shugiin: ${shugiinToday.members.length} members in roster (as of ${shugiin.asOf ?? "unknown"}), ${shugiin.members.length} including former members from the previous output`);
for (const m of shugiin.members) {
  if (!m.current && shugiinPrevious.some((p) => p.id === m.id && p.current !== false)) console.warn(`shugiin: ${m.id} ${m.name} is no longer in the roster; kept as a former member (last listed as of ${m.lastListedAsOf ?? "unknown"})`);
}
const shugiinGroupsUnknown = unmatchedShugiinGroups(shugiin.members, officialGroups);
warnUnknownGroups("shugiin ", "shugiin-groups.ts", shugiinGroupsUnknown);

// 名簿がその回次の在職を確認できない targets の回次（#1247）。参院名簿は第216回以降しか公開されていない。
// そこで会議録 API から氏名を取ると tenureVerified が候補を 1 人も残さず（#230）、全件が unmatched に落ちる。
// 発言（speechId）と委員会出席（meetingId）は回次を id から引けないので、その行は /coverage が読む unmatched.json に入る
// （実測 2026-10-08: 第204回は 117 名が 0 件突合、第217回は 93 名が 93 件突合）。だから発言・委員会の取得だけを絞る。
// 採決は絞らない。票の未突合は rollCallId で回次別ファイルに分かれ、名簿の無い回次の採決を取ることが遡りの価値である（#217）。
const coveredSessions = rosterCoveredSessions(members);
const uncoveredTargets = sessionsWithoutRoster(targets, members);
const nameMatchableTargets = targets.filter((s) => !uncoveredTargets.includes(s));
if (uncoveredTargets.length) {
  console.warn(`sessions without a sangiin roster covering them: ${uncoveredTargets.join(" ")} (roster covers ${coveredSessions.length ? `${coveredSessions[0]}-${coveredSessions[coveredSessions.length - 1]}` : "nothing"})`);
  console.warn("  speeches and committee rosters are NOT fetched for those sessions: tenureVerified cannot confirm tenure there, so every name would fall into data/unmatched.json (#1247)");
  console.warn("  roll calls ARE still fetched for them (unmatched votes shard by rollCallId and do not reach /coverage)");
}

// 会議録 API は、ほかの記録より先にまとめて取る。止まっていれば、会議録の記録だけを前回の分にして、ほかの記録の更新は続ける（kokkai.ts）。
const { records: kokkai, previous: previousKokkai } = await loadKokkai(DATA, targets, {
  sangiin: nameMatchableTargets, shugiin: shugiinTargets, shugiinVotes: shugiinCovered.filter((s) => targets.includes(s)), scope: SPEECH_SCOPE,
});
if (previousKokkai) {
  carried.rollCalls = carried.rollCalls.concat(previousKokkai.rollCalls);
  carried.matchedVotes = new Map([...carried.matchedVotes, ...previousKokkai.matchedVotes]);
  carried.entries = carried.entries.concat(previousKokkai.entries);
}

const rollCalls: RollCall[] = [];
const unmatched: UnmatchedRow[] = [...(previousKokkai?.unmatched ?? [])];
const groupMismatch: GroupMismatch[] = [];
const misfiledRollCalls = [...(await carriedMisfiled(DATA, plan.carried)), ...(previousKokkai?.misfiled ?? [])];
const nominations: Nomination[] = [];
const link = <T extends RollCall | Nomination>(rc: T, linked: T[]): void => {
  const misfiled = misfiledRollCall(rc, dietSessions);
  if (misfiled) {
    misfiledRollCalls.push(misfiled);
    console.warn(`::warning::会期に合わない採決を載せない: ${rc.id}（${rc.date} は第${misfiled.heldInSession ?? "?"}回国会。${rc.sourceUrl}）`);
    return;
  }
  const matched = matchVotes(rc, rc.house === "shugiin" ? shugiin.members : members);
  linked.push(matched.rollCall);
  unmatched.push(...matched.unmatched);
  groupMismatch.push(...matched.groupMismatch);
};
const addRollCall = (rc: RollCall) => link(rc, rollCalls);
// パースできなかったページ（未知のレイアウト等）。回次ごとに件数を出し、最後にまとめて再掲する（#219 のバックフィルで
// どの回次が取れなかったかを運用者が特定できるように）。推定で埋めることはしない。
const parseFailures: { session: number; sourceUrl: string; message: string }[] = [];
/** 一覧ページ自体が取れなかった回次（404 等）。 */
const sessionFailures: { session: number; message: string }[] = [];
for (const session of targets) {
  // 一覧ページが 404 の回次（押しボタン投票の導入前＝第141回以前は vote_ind.htm 自体が無い）は
  // 「ページが無い」事実として飛ばし、回次と理由をログに残す（#219）。ここで落とすとバックフィル全体が止まる。
  // 404 以外（5xx・タイムアウト）は障害なので飛ばさず例外のまま落とす: 取りこぼしを「無かった」と記録しないため。
  let list;
  try {
    list = await listRollCalls(session);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.startsWith("HTTP 404 ")) throw err;
    sessionFailures.push({ session, message });
    console.warn(`session ${session}: roll call list not published, skipped (${message})`);
    continue;
  }
  // 一覧には起立採決（個人票が無い）のページも載る（第200〜216回。第210回・第216回は全件）。RollCall にはならないので件数だけ出す（#103）。
  let standing = 0;
  let failed = 0;
  for (const item of list) {
    const html = await fetchText(item.href);
    if (standingVoteNote(html) !== undefined) { standing++; continue; }
    // 読めないページは飛ばしてログに残す（#219）。第142〜199回は全58回次の構造を事前確認していないので、
    // 1ページの未知のレイアウトでバックフィル全体が落ちないようにする。読めた採決は普通に収録される。
    try {
      addRollCall(parseRollCall(html, item.href, session));
    } catch (err) {
      if (!(err instanceof RollCallParseError)) throw err;
      failed++;
      parseFailures.push({ session, sourceUrl: err.sourceUrl, message: err.message });
      console.warn(`  skipped (parse error): ${err.message}`);
    }
  }
  console.log(`session ${session}: ${list.length} roll calls (${list.length - standing - failed} with individual votes, ${standing} standing votes skipped, ${failed} parse errors skipped)`);
}
// 衆院の記名投票（会議録）。名簿が覆う回次だけ（#997）。読めない会議録（票の数が議長の報告と合わないものを含む）は載せず、公開のあとに session-check-cli が赤にする。
const shugiinDecisions = new Map<string, { decision: string }>();
const shugiinSubjects = new Map<string, string[]>();
for (const [session, found] of kokkai.shugiinVotes) {
  for (const { rollCall, decision, subjects } of found) {
    shugiinDecisions.set(rollCall.id, { decision });
    shugiinSubjects.set(rollCall.id, subjects);
    addRollCall(rollCall);
  }
  const votes = rollCalls.filter((rc) => rc.house === "shugiin" && rc.session === session).flatMap((rc) => rc.votes);
  console.log(`session ${session}: ${found.length} shugiin recorded votes (${votes.length} votes, ${votes.filter((v) => v.memberId).length} matched)`);
}
if (sessionFailures.length) {
  console.warn(`sessions skipped (roll call list not published, 404): ${sessionFailures.map((f) => f.session).join(" ")}`);
}
if (parseFailures.length) {
  const bySession = [...new Set(parseFailures.map((f) => f.session))].sort((a, b) => a - b);
  console.warn(`roll call pages skipped (parse error): ${parseFailures.length} in sessions ${bySession.join(" ")}`);
  for (const f of parseFailures) console.warn(`  ${f.sourceUrl}: ${f.message}`);
}
// 引き継ぐ回次の採決（前回出力）。名簿は毎回取り直すので、票の氏名・会派を現行名簿で再突合する。
for (const rc of carried.rollCalls) addRollCall(rc);
if (carried.rollCalls.length) console.log(`carried: ${carried.rollCalls.length} roll calls from sessions ${plan.carried.join(" ")} re-matched against current rosters`);
// 引き継いだ採決の再突合で memberId の付いた票が前回出力より減ったら、名簿の取り漏れ（回次の飛びで必要な名簿を
// 取得していない等）の兆候。壊れた出力（票が unmatched に落ちた members/・rollcalls/）を書かずにここで止める（#103 レビュー）。
const lostMatches = lostVoteMatches(carried.matchedVotes, rollCalls);
if (lostMatches.length) {
  const votes = lostMatches.reduce((n, l) => n + l.before - l.after, 0);
  refuseToPublish(`carried roll calls lost matched votes after re-matching (missing roster session?): ${lostMatches.length} roll calls, ${votes} votes`,
    lostMatches.map((l) => `${l.id}: ${l.before} -> ${l.after} votes with memberId`));
}
// 内閣総理大臣の指名（賛否ではないので採決に混ぜない）。本人と確かめられる、名簿が覆う回次だけ。引き継ぐ回次の分も名簿と突合し直す。
const previousNominations = await readNominations(DATA);
const fetchedNominations = [...kokkai.nominations, ...(previousKokkai?.nominations ?? [])];
// 指名は採決と同じ一覧に載る。一覧がまだ無い回次は、上で飛ばしている。
const listedTargets = nameMatchableTargets.filter((s) => !sessionFailures.some((f) => f.session === s));
for (const session of listedTargets) fetchedNominations.push(...(await fetchSangiinNominations(session, (e) => console.warn(`skip: ${e.message}`))));
for (const n of [...fetchedNominations, ...previousNominations.filter((p) => !targets.includes(p.session))]) link(n, nominations);
for (const n of nominations) console.log(`nomination ${n.id}: ${n.votes.length} votes, ${n.votes.filter((v) => v.memberId).length} matched`);
const goneNominations = lostNominations(previousNominations, nominations);
if (goneNominations.length) refuseToPublish("prime minister nominations lost since the previous output (matched votes)", goneNominations, "data/ is unchanged.");
// 可決/否決は投票結果ページに無いので、参院 議案情報（事実）から取り、採決に紐づける（Issue #26）。引き継ぐ回次の分は前回出力の result から戻す。
const allBills: Bill[] = [];
for (const session of targets) {
  const list = await fetchBills(session);
  console.log(`session ${session}: ${list.length} bills (${toBillDecisions(list).length} decisions)`);
  allBills.push(...list);
}
// 突合は今回取得した回次の議案情報（allBills）に対してだけ行う。carried の回次の議案情報は取っていないので
// 当たるはずがなく、unmatched に落ちるだけになる。
const carriedIds = new Set(carried.rollCalls.map((rc) => rc.id));
const bills = matchBillResults(rollCalls.filter((rc) => !carriedIds.has(rc.id)), toBillDecisions(allBills));
// **前回出力の語は、carried だけでなく targets の回次にも戻す**（#1206）。
// かつてこのループは `carried.rollCalls` だけを回していた。遡り（`pnpm etl 200 … 216`）では対象の回次が
// targets に入って carried から出るので、**復元が一切効かず前回は出ていた語が消えた**
// （実測 2026-10-04: 380 行のうち 209-1128-v010 の「可決」1 件。票数は残り判定の語だけが落ちる）。
// 日次 cron は既定 5 回次しか触らないので発火しない——**遡りでだけ出る壊れ方の 3 件目**（#1190 / #1205）。
// 復元元は `rollcalls/index.json` だけである（個票は result を持たない。参院 議案情報は data/ に残らない）。
// 今回の突合が当たった採決は今回の語を採る（議案情報の訂正で古い語を残さない。restoreDecisions）。
const restored = restoreDecisions(new Map([...bills.results, ...shugiinDecisions].map(([id, r]) => [id, r.decision])), carried.previousDecisions, rollCalls);
const decisions = restored.decisions;
// 語が 1 つも付かなかった採決だけを unmatched-bills.json に出す（`bills.unmatched` は今回の突合だけを見ているので、
// 復元で語が付いた採決がそこに残る。stillMissing から作り直して二重に数えない）。
const missing = new Set(restored.stillMissing);
const unmatchedBills = rollCalls.filter((rc) => missing.has(rc.id)).map((rc) => ({ rollCallId: rc.id, title: rc.title, sourceUrl: rc.sourceUrl }));
if (restored.restored.length) console.log(`roll call decisions restored from the previous rollcalls/index.json: ${restored.restored.length} (bill titles did not match this time)`);
// 人事案件・決議など議案情報に載らない採決は得票のみの表示になる。件数を出して運用者が確認できるようにする。
if (unmatchedBills.length) console.warn(`roll calls without bill decision: ${unmatchedBills.length} (see data/unmatched-bills.json)`);
// 提出法案: 参法の発議者（議案ページに載る筆頭者。「外N名」の氏名は公表されていない）を名簿に名寄せして timeline の bill 行にする（Issue #56）。
const proposed = matchBills(allBills, members);
console.log(`bills: ${allBills.filter((b) => b.kind === "参法").length} 参法, ${proposed.entries.length} proposer entries matched`);
const committee = committeeBills(allBills);
if (committee.length) console.log(`bills: ${committee.length} 参法 by committee (no individual proposer; not in timeline): ${committee.map((b) => `${b.id} ${b.submitterText ?? "?"}`).join(", ")}`);
unmatched.push(...proposed.unmatched);

// 衆院 議案情報（Issue #72）: 一覧（審議回次）→経過ページ。提出者一覧・賛成者は個人名（事実）、会派態度は会派単位（推定）で Bill.shugiinGroupStance にだけ入る。
//
// 継続審議の議案は審議回次ごとに別 URL の経過ページを持ち、中身が違う（#1218）。番号の無い議案は id も違う（#1644）。各ページは「その回次に
// 起きたこと」の部分的な記録なので、後勝ちで潰さず addShugiinBillPage で重ねる（書いていない欄は前の値を消さない）。
// 重ねる順序は addShugiinBillPage の中に閉じてある。ここで merge を自分で呼ぶと、引数の取り違えで古いページが勝つ。
//
// 前回出力の議案（data/bills/）を先に入れ、今回取得した分を重ねる（引き継ぐ回次の議案を消さない。#103）。
const shugiinBills = new Map<string, SharedBill>(carried.bills.map((b) => [b.id, b]));
// 指定より後の回次も読み直す（#1284）。そこでは、指定した回次に載り得ない議案（提出回次が後）は取りに行かない。
const billSessions = shugiinBillSessions(plan);
const lastTarget = Math.max(...targets);
let shugiinMergedPages = 0;
for (const session of billSessions) {
  const list = await fetchShugiinBills(session, targets.includes(session) ? undefined : lastTarget);
  console.log(`session ${session}: ${list.length} shugiin bills (${list.filter((b) => b.shugiinGroupStance).length} with group stance)`);
  for (const b of list) if (addShugiinBillPage(shugiinBills, b, list)) shugiinMergedPages++;
}
if (shugiinMergedPages) console.log(`shugiin bills: merged ${shugiinMergedPages} additional session pages onto existing bills (#1218)`);
// 提出者・賛成者は衆院の名簿に名寄せして timeline の bill 行にする（Issue #73）。名寄せされるのは
// 名簿が覆う回次（第221回から。#1643）に提出された議案だけで、それより前の議案は氏名のまま残る。
const shugiinMatched = matchShugiinBills([...shugiinBills.values()], shugiin.members);
const shugiinWithNames = [...shugiinBills.values()].filter((b) => b.submitterNames?.length || b.supporterNames?.length).length;
const shugiinLinked = shugiinMatched.bills.filter((b) => b.submitters?.length || b.supporters?.length).length;
console.log(`shugiin bills: ${shugiinBills.size} total, ${shugiinWithNames} with submitter/supporter names, ${shugiinLinked} linked to roster members (${shugiinCoverage})`);
unmatched.push(...shugiinMatched.unmatched);

// 質問主意書（Issue #106）: 衆院 質問答弁情報（一覧→経過ページ）、参院 質問主意書（一覧→詳細ページ）。提出者・件名・提出日・答弁書は原文（事実）。
// 提出者は参院は回次ごとの参院名簿、衆院は「現在」の衆院名簿（覆う回次＝memberSession だけ）に名寄せして timeline の question 行にする。
const rawQuestions: Question[] = [];
for (const session of targets) {
  const sh = await fetchShugiinQuestions(session);
  const sa = await fetchSangiinQuestions(session);
  console.log(`session ${session}: ${sh.length} shugiin questions, ${sa.length} sangiin questions`);
  rawQuestions.push(...sh, ...sa);
}
const questions = matchQuestions(rawQuestions, [...members, ...shugiin.members]);
console.log(`questions: ${rawQuestions.length} total, ${questions.questions.filter((q) => q.submitters?.length).length} linked to roster members (shugiin: ${shugiinCoverage})`);
unmatched.push(...questions.unmatched);

// 発言: 国会会議録API（公開まで約1ヶ月のラグ。meta.sources[].fetchedAt が「いつ時点の会議録か」を示す）。
// 参院は targets のうち**名簿が覆う回次**を、回次ごとの参院名簿に突合する（#1247。nameMatchableTargets）。
//
// 会議の範囲（Issue #242）: 本会議だけでなく**委員会・分科会・審査会・連合審査会・公聴会・調査会**も取る（SPEECH_SCOPE = "all"）。
// API は nameOfMeeting を外すだけで同じ形のレコードを返す（#263 が第221回 70,544 件・#242 が第201・204回の分科会で確認）。
// 会議名は原文（`meeting`）に入るので、本会議と委員会は表示で区別できる。
// 委員会には議員でない発言者（政府参考人・局長・参考人・公述人）が混ざるが、会派（speakerGroup）を持たないので
// 現行の matchSpeeches が名簿に突合できず、position を持つため unmatched にも載らない（既存の規則がそのまま効く）。
//
// 量（#263 の実測）: 1 回次で衆参あわせて 706 ページ・約 12 分（間隔 2 秒なら約 24 分）。22 回次は約 8,000 ページ。
// **一括では取らない**。#219 と同じく回次を分けて dispatch する（docs/ops/etl.md）。既定の 5 回次を 1 回で流すと
// etl.yml の timeout-minutes: 360 に収まらないことがある。
//
// 衆院（Issue #73 / #242）については「どの回次を取るか」と「どの実行で取るか」は別の話なので、混ぜて読まない（#236 はこの混同から生まれた）。
//   - 取得する回次（範囲）: 名簿が覆う回次だけ（shugiinTargets）。衆院名簿は「現在」しか公開されず（#71）、手元に在るのは
//     第221回からなので、それより前は取らない（名簿に無い旧議員を同名の現職に紐づけないため）。
//     **委員会を足しても変わらない**（サイズの都合ではなく DATA_CONTRACT の原則）。
//   - 取得する実行（実行条件）: 制限なし。memberSession が targets でも carried でも毎回取る（#236。下の shugiinSpeeches）。
//
// 名簿は**両院ぶんを渡す**（#313。speechRosters）。会議録は会議の院で分かれるが発言者はその院の議員とは限らない
// （大臣・副大臣としての答弁、連合審査会など）。参院の会議録を参院名簿だけに突合していたため、そこに出た衆院議員の
// 発言が全部落ちていた（data/unmatched.json 692 行はすべて参議院の会議録）。衆院側も同じ理由で両院ぶんを渡す。
// 在職の確認（#230）は名簿を足しても緩まない: 衆院名簿が覆わない回次（第217・219回）は tenureVerified が候補を落とす。
const speechMembers = speechRosters(members, shugiin.members);
const speeches: Speech[] = [];
// 名簿が覆う回次だけ（#1247。nameMatchableTargets）。覆わない回次は取っても全件 unmatched になる。
for (const [session, found] of kokkai.speeches.sangiin) {
  const matched = matchSpeeches(found, speechMembers);
  console.log(`session ${session}: ${matched.speeches.length} sangiin speeches (${speechTally(matched.speeches)})`);
  speeches.push(...matched.speeches);
  unmatched.push(...matched.unmatched);
}
// 上の「取得する実行」の実装。memberSession が carried になる実行（過去回次だけの手動実行・#219 のバックフィルの chunk）でも取得する（#236）。
// かつては carried のとき取得を丸ごと止めていたが、そうすると衆院の発言が前回出力の引き継ぎ頼みになり、
// 引き継ぎが1度でも欠ければ（#103 以前の session の無い行など）0 のまま自力では戻らない。
// 止める理由だった引き継ぎとの二重行（同じ speechId が2行。validateDataset の duplicate speechId 違反。#103 レビュー）は、
// 取得をやめる代わりに dropCarriedSpeeches が「取得した speechId の引き継ぎ行を落とす」ことで防ぐ。
const shugiinSpeeches: Speech[] = [];
for (const [session, found] of kokkai.speeches.shugiin) {
  const matched = matchSpeeches(found, speechMembers);
  console.log(`session ${session}: ${matched.speeches.length} shugiin speeches (${speechTally(matched.speeches)}; ${shugiinCoverage})`);
  shugiinSpeeches.push(...matched.speeches);
  unmatched.push(...matched.unmatched);
}
speeches.push(...shugiinSpeeches);
// 委員会出席（Issue #109）: 委員会会議録の冒頭「出席者」欄の「発議者」（参議院側だけ。案件に参法がある会議録だけ）を参院名簿に名寄せし、
// timeline の attendance 行（「委員会に発議者として出席」）にする。出席した発議者は発議者全員ではないので Bill.submitters / bill 行には決して入れない。
const attendance: MatchedAttendance[] = [];
// 名簿が覆う回次だけ（#1247）。委員会出席の未突合は `meetingId` で回次を引けないので unmatched.json に入る。
for (const [session, meetings] of kokkai.attendance) {
  const matched = matchAttendance(meetings, members);
  console.log(`session ${session}: ${meetings.length} committee meetings with 参法 proposers in attendance (${matched.entries.length} attendance entries matched, ${matched.unmatched.length} unmatched)`);
  attendance.push(...matched.entries);
  unmatched.push(...matched.unmatched);
}
// 委員会の役職（Issue #244）: 会議録の冒頭「出席委員」「出席者」欄の委員長・理事・委員を衆参それぞれの名簿に名寄せし、
// timeline の committeeRole 行にする。会議録に会派は書かれていないので同姓同名は絞れず unmatched に載る（推測で紐づけない。#230）。
// 記録するのは**出席の事実**であって在任期間ではない（会議録に就任日・退任日は無い。PO の判断、#244）。
//
// 取得する回次の範囲は発言（#73 / #242）と同じ理由で院ごとに違う。混ぜて読まない:
//   - 参院: targets のうち**名簿が覆う回次だけ**（#1247。nameMatchableTargets）。
//     参院名簿は回次ごとに公開が在るが、**公開が在るのは第216回以降だけ**である（第215回以前は 404）。
//     ここにはかつて「targets の全回次」と書いてあり、**その前提が遡りでは成り立たなかった**。
//   - 衆院: 発言と同じ shugiinTargets（名簿が覆う回次だけ）。それより前は `tenureVerified` が候補を落として
//     全件 unmatched になるだけなので取りに行かない。
const committeeRoles: MatchedCommitteeRole[] = [];
for (const [session, house, committeeRosters] of kokkai.rosters) {
  const matched = matchCommitteeRoles(committeeRosters, house === "sangiin" ? members : shugiin.members);
  const attendees = committeeRosters.reduce((n, r) => n + r.members.length, 0);
  console.log(`session ${session}: ${committeeRosters.length} ${house} committee rosters, ${attendees} attendee names (${matched.entries.length} committeeRole entries matched, ${matched.unmatched.length} unmatched${house === "shugiin" ? `; ${shugiinCoverage}` : ""})`);
  committeeRoles.push(...matched.entries);
  unmatched.push(...matched.unmatched);
}
// 大臣・副大臣・大臣政務官（Issue #1152。取得と名寄せは #1140）: 首相官邸の閣僚等名簿 3 ページを取り、
// 衆参の名簿に名寄せして timeline の cabinetRole 行にする。
//
// **回次で絞らない。** 名簿は「いまの内閣」しか公開していないので、**毎回まるごと取り直す**
// （だから `isCarriable` は false。引き継ぐと辞任した大臣の役職が「現職」として残り続ける）。
// 在職の確認（#230）には `memberSession` を使う——名簿に回次は無く、在るのは内閣の発足日だけなので、
// 「いま ETL が扱っている回次に在職しているか」で確かめる。
//
// **母数を全部出す**（#757。「0 件」と「数えていない」を区別する）:
//   取得した行 / 氏名で決まった数 / かなで決まった数 / 決まらなかった数 / 役職の行数 / 人数 /
//   所属院の欄が無くて落とした行数（事務方の内閣官房副長官・内閣法制局長官。国会議員ではない）
const cabinetRoles: MatchedCabinetRole[] = [];
{
  const { pages, posts } = await fetchCabinetPosts(CABINET);
  const matched = matchCabinetPosts(posts, [...members, ...shugiin.members], { session: memberSession, cabinet: CABINET, previous: carried.members });
  const withoutHouse = pages.reduce((n, p) => n + p.withoutHouse, 0);
  const people = new Set(matched.entries.map((e) => e.memberId)).size;
  const t = matched.tally;
  console.log(`cabinet ${CABINET}: ${pages.length} meibo pages, ${t.total} rows (${t.byName} by name, ${t.byKana} by kana, ${t.unresolved} unresolved)`
    + `; ${matched.entries.length} cabinetRole entries for ${people} members; ${withoutHouse} rows dropped (no 所属院 column: 事務方)`);
  for (const p of pages) console.log(`  ${p.kind}: ${p.posts.length} rows, ${p.effectiveDateText} (${p.effectiveDate}) ${p.sourceUrl}`);
  // **決まらなかった行は名指しで出す**（#1149 の宿題: `unresolved` が 0 から動いたことに気づく仕組み）。
  // **紐づけはしない**（2 人以上に当たったら「別人の記録が出る」ほうの害になる。#569）。
  if (matched.unresolved.length) {
    console.warn(`cabinet: ${matched.unresolved.length} rows could not be resolved to a member (NOT linked to anyone; #569)`);
    for (const u of matched.unresolved) {
      console.warn(`  ${u.reason}: ${u.nameText || "(氏名が画像)"} / ${u.kana} / ${u.house} / ${u.roles.join("・")}`
        + `${u.candidates ? ` candidates=${u.candidates.join(",")}` : ""}`);
    }
  }
  cabinetRoles.push(...matched.entries);
}
// 終わった内閣の役職（#1141）。名簿は変わらないので毎日は取りに行かず、`pnpm etl:cabinet-history` が書いたファイルを読む。
const cabinetHistory = await readCabinetHistory(DATA);
{
  const past = pastCabinetRoles(cabinetHistory, [...members, ...shugiin.members]);
  const t = cabinetHistory.tally;
  console.log(`past cabinets (fetched ${cabinetHistory.fetchedAt}): ${t.total} rows = ${t.resolved} resolved + ${t.unresolved} unresolved + ${t.notOnRoster} not on roster + ${t.outOfScope} 補佐官 + ${t.current} current cabinet`
    + `; ${past.length} cabinetRole entries for ${new Set(past.map((e) => e.memberId)).size} members`);
  // 新しい内閣が発足すると、1 つ前の内閣は現職の名簿からも history.json からも漏れる。
  const covered = cabinetHistory.cabinets.at(-1)!;
  const current = cabinetRoles.find((e) => e.kind === "閣僚等")?.effectiveDate;
  if (covered.startDate !== current) console.warn(`::warning::閣僚名簿の発足日 ${current} が歴代内閣の最後 ${covered.name}（${covered.startDate}）と違う。pnpm etl:cabinet-history を流すこと（#1141）`);
  cabinetRoles.push(...past);
}

// 引き継ぐ回次の speech / question / attendance / 参法 bill 行（#103）。名簿から消えた memberId の行は付け先が無いので落とし、件数を出す
// （その回次を指定して取り直せば現行名簿で名寄せし直される）。
// 引き継ぎは前回出力の memberId をそのまま戻すので、採決（再突合する）と違って名寄せがやり直されない。
// #230 より前の出力に入っている「在職未確認の氏名一致」の行をそのまま戻さないよう、今の名簿で在職を確認し直す。
// 落ちた行はその回次を取り直せば現行の名寄せで作り直される（紐づかなければ unmatched に載る）。
const carriedOnRoster = carriedTenureVerified(carried.entries, [...members, ...shugiin.members]);
// 取得し直した衆院発言と同じ speechId の引き継ぎ行は落とす（#236）。memberSession が carried の実行でこれが効く。
// 取得し直した委員会の役職と同じ行の引き継ぎも落とす（#1190）。衆院の委員会名簿も memberSession について毎回取得するので、
// memberSession が carried になる遡りでは取得分と引き継ぎ分が二重になる（実測 2026-10-04: committeeRole 9,417 行のうち 2,047 行）。
const carriedRows = dropCarriedCommitteeRoles(dropCarriedSpeeches(carriedOnRoster, shugiinSpeeches), committeeRoles);
const carriedEntries = [...carriedRows, ...formerStances(carried.members, shugiin.members)];
if (carried.entries.length) {
  const offRoster = carried.entries.length - carriedOnRoster.length;
  const refetched = carriedOnRoster.length - carriedRows.length;
  const why = [offRoster ? `${offRoster} dropped: memberId no longer in rosters, or tenure not verifiable for that session (#230)` : "", refetched ? `${refetched} dropped: re-fetched shugiin speeches` : ""].filter(Boolean).join("; ");
  console.log(`carried: ${carriedRows.length} timeline entries from sessions ${plan.carried.join(" ")}${why ? ` (${why})` : ""}`);
}
// 未突合は ETL を止めず、運用者が確認するために列挙する（docs/DATA_CONTRACT.md）。
if (unmatched.length) {
  const { bySession, rest } = shardUnmatched(unmatched);
  const perSession = [...bySession].sort((a, b) => a[0] - b[0]).map(([s, rows]) => `${s}:${rows.length}`).join(" ");
  console.warn(`unmatched: ${unmatched.length} (see data/unmatched/{session}.json and data/unmatched.json)`);
  console.warn(`  by session: ${perSession}${rest.length ? ` (no session: ${rest.length})` : ""}`);
  // **`/coverage` が読む `unmatched.json` の桁の歯止め（#1247）。**
  // `sessionOfUnmatched` が発言・委員会出席を回次別に分けないのは「/coverage から見えなくなるから」＋
  // **「件数が小さいから」**である。件数が小さいという前提が崩れたら、分けない判断の根拠も崩れている。
  // 上の回次の絞り込みが効いていれば届かない値なので、**ここに来るのは別の経路で同じ壊れ方をしたとき**である
  // （壊れた出力を公開せずに止める。`lostVoteMatches` と同じ位置づけ）。
  if (unmatchedMagnitudeExceeded(rest.length)) {
    console.error(`data/unmatched.json would have ${rest.length} rows, over the limit of ${unmatchedMagnitudeLimit()} (#1247)`);
    console.error("  that file is the only unmatched file /coverage reads, and it is not sharded by session on purpose (sessionOfUnmatched cannot read a session out of speechId / meetingId)");
    console.error("  a count this large means names were matched against rosters that cannot confirm tenure for their session; refusing to publish it");
    process.exit(1);
  }
}
// 氏名だけで紐づき、採決ページの会派がどの回次の名簿の会派とも違った票は data/group-mismatch.json に永続化する（Issue #24）。
// 名簿に現れない会派改称・移籍なら正常、名簿にいない旧議員が同名の現職に紐づいていたら誤りなので、運用者がファイルで確認する。
if (groupMismatch.length) console.warn(`group mismatch (matched by name only): ${groupMismatch.length} (see data/group-mismatch.json)`);

// 前回出力の members/index.json と、その timeline の 議会 × 回次 × 種別 の件数。
// writeDataset が members/ を消す前に読む（消失検出用。#235 / #256）
const previousIndex = await readMemberIndex(DATA);
const previousSessionCounts = await readSessionCounts(DATA);
// 前回出力の採決一覧（#1206 の判定の語の後退検出用）。writeDataset が rollcalls/index.json を上書きする前に読む。
const previousRollCallIndex = await readRollCallIndex(DATA);

const dataset = {
  // 議会一覧（#156）: 国会の2行。members の assemblyId（diet-sangiin / diet-shugiin）はこの id を指す。
  assemblies: dietAssemblies(memberSession),
  ...buildDataset([...members, ...narrowGroupChanges(shugiin.members, speeches)], rollCalls, decisions, speeches, proposed.entries, shugiinMatched.bills, questions.questions, attendance, committeeRoles, carriedEntries, cabinetRoles),
  rollCallDetails: rollCalls.map((rc) => {
    const subjects = shugiinSubjects.get(rc.id);
    if (subjects) return { ...rc, billIds: votedBillIds(rc, subjects, shugiinMatched.bills) };
    const billUrl = bills.results.get(rc.id)?.billUrl;
    return billUrl ? { ...rc, billUrl } : rc;
  }),
  bills: shugiinMatched.bills,
  nominations,
  unmatched,
  unmatchedBills,
  unmatchedGroups: [...groupsUnknown, ...shugiinGroupsUnknown],
  groupMismatch,
  dietSessions,
  misfiledRollCalls,
  meta: {
    fetchedAt,
    sessions: plan.all,
    // house / kind は議員ページが出典を絞るために使う（#339）。
    // 「その議員の院」かつ「その議員が実際に持つ記録の種別」の出典だけを出す。
    sources: [
      ...rosters.map(({ session: s }) => ({ name: `参議院 議員一覧（第${s}回）`, url: memberListUrl(s), fetchedAt, house: "sangiin" as const, kind: "roster" as const })),
      { name: `衆議院 議員一覧（${shugiin.asOf ?? "取得日"}現在）`, url: shugiinMemberListUrl(1), fetchedAt, house: "shugiin" as const, kind: "roster" as const },
      { name: "参議院 本会議投票結果", url: "https://www.sangiin.go.jp/jpn/gikai/touhyou_index.html", fetchedAt, house: "sangiin" as const, kind: "vote" as const },
      ...nameMatchableTargets.filter((s) => nominations.some((n) => n.house === "sangiin" && n.session === s))
        .map((s) => ({ name: `参議院 内閣総理大臣の指名 投票結果（第${s}回）`, url: voteListUrl(s), fetchedAt, house: "sangiin" as const, kind: "nomination" as const })),
      ...(previousKokkai?.sources ?? [
        { name: "国会会議録検索システム 検索用API（衆議院 本会議の記名投票）", url: voteSearchUrl(Math.min(...shugiinCovered), memberSession), fetchedAt, house: "shugiin" as const, kind: "vote" as const },
        { name: "国会会議録検索システム 検索用API（衆議院 内閣総理大臣の指名）", url: nominationSearchUrl(Math.min(...shugiinCovered), memberSession), fetchedAt, house: "shugiin" as const, kind: "nomination" as const },
        { name: "国会会議録検索システム 検索用API（参議院 本会議・委員会）", url: speechPageUrl(memberSession, 1, "sangiin", SPEECH_SCOPE), fetchedAt, house: "sangiin" as const, kind: "speech" as const },
        { name: "国会会議録検索システム 検索用API（衆議院 本会議・委員会）", url: speechPageUrl(Math.min(...shugiinTargets), 1, "shugiin", SPEECH_SCOPE, memberSession), fetchedAt, house: "shugiin" as const, kind: "speech" as const },
        { name: "国会会議録検索システム 検索用API（参議院 委員会の出席者欄）", url: attendancePageUrl(memberSession), fetchedAt, house: "sangiin" as const, kind: "committee" as const },
        { name: "国会会議録検索システム 検索用API（参議院 委員会の出席委員欄）", url: committeePageUrl(memberSession, "sangiin"), fetchedAt, house: "sangiin" as const, kind: "committee" as const },
        { name: "国会会議録検索システム 検索用API（衆議院 委員会の出席委員欄）", url: committeePageUrl(memberSession, "shugiin"), fetchedAt, house: "shugiin" as const, kind: "committee" as const },
      ]),
      ...targets.map((s) => ({ name: `参議院 議案情報（第${s}回）`, url: billListUrl(s), fetchedAt, house: "sangiin" as const, kind: "bill" as const })),
      ...billSessions.map((s) => ({ name: `衆議院 議案情報（第${s}回）`, url: shugiinBillListUrl(s), fetchedAt, house: "shugiin" as const, kind: "bill" as const })),
      ...targets.map((s) => ({ name: `衆議院 質問答弁情報（第${s}回）`, url: shugiinQuestionListUrl(s), fetchedAt, house: "shugiin" as const, kind: "question" as const })),
      ...targets.map((s) => ({ name: `参議院 質問主意書（第${s}回）`, url: sangiinQuestionListUrl(s), fetchedAt, house: "sangiin" as const, kind: "question" as const })),
      // **house は both**（大臣は衆参どちらからも出る。実測 2026-10-08: 134 行のうち 衆 103 / 参 31）
      { name: `首相官邸 閣僚等名簿（第${CABINET}代内閣）`, url: meiboPageUrl(CABINET, "index.html"), fetchedAt, house: "both" as const, kind: "cabinet" as const },
      { name: "首相官邸 歴代内閣の閣僚等名簿", url: PAST_CABINET_INDEX_URL, fetchedAt: cabinetHistory.fetchedAt, house: "both" as const, kind: "cabinet" as const },
    ],
  },
};

// 前回出力にあった timeline 行が減っていたら、引き継ぎの取りこぼし（#235: #103 以前の出力の question 行 524 件が
// carried で落ち、writeDataset の members/ 全消しで黙って消えた）。壊れた出力を書かずにここで止める。
// 回次を減らす意図的な実行（data/ を消してからの再構築）は前回出力が無いので引っかからない。
const RERUN_HINT = "data/ is unchanged. Re-run with the affected sessions (`pnpm etl <session>...`) to regenerate them.";
const lostTimeline = lostTimelineEntries(previousIndex, dataset.index);
if (lostTimeline.length) {
  refuseToPublish(`timeline entries lost since the previous output (carried entries dropped?): ${lostTimeline.length}`,
    lostTimeline.map((l) => `${l.assemblyId} ${l.kind}: ${l.before} -> ${l.after}`), RERUN_HINT);
}

// 上の合計（議会 × 種別）は、同じ院・同じ種別の中の入れ替わり —「第221回が消え、第200回のバックフィルが
// 同数入った」— を素通りさせる（#256）。回次まで鍵にして、その粒度の後退で止める。
// 保証するのは「議会 × 回次 × 種別の行数が減らないこと」だけで、同じ回次の中で行がすり替わる場合や
// 行の中身の劣化は見ていない（sessions.ts の lostSessionEntries のコメント）。
// 発言は timeline ではなく speeches（#242）。両方を渡さないと「発言が全部消えた」という偽陽性で毎回止まる。
const speechesById = new Map(dataset.speeches.map((sp) => [sp.id, sp.speeches]));
const lostSessions = lostSessionEntries(previousSessionCounts, dataset.details.map((d) => ({ ...d, speeches: speechesById.get(d.id) ?? [] })));
if (lostSessions.length) {
  refuseToPublish(`timeline entries lost for a specific session since the previous output (carried entries dropped?): ${lostSessions.length}`,
    lostSessions.map((l) => `${l.assemblyId} session ${l.session} ${l.kind}: ${l.before} -> ${l.after}`), RERUN_HINT);
}

// 前回出力で判定の語（可決・否決・同意…）が出ていた採決から、語が消えていないか（#1206）。
// 語は投票結果ページに無く参院 議案情報の案件名突合で付けるので、突合が外れると票数だけが残って
// 「この採決がどうなったか」が読めなくなる。**遡りは CI で流せない**（冷えたキャッシュで 5 時間超。#1209）ので、
// 壊れ方そのものを日次の経路に置く。既定 5 回次のどれかで語が落ちた日に、その日の実行が止まる。
// 語が別の語に変わった（議案情報の訂正）・語が増えた・採決ごと消えた分は対象外（lostDecisions のコメント）。
const lostWords = lostDecisions(previousRollCallIndex, dataset.rollCalls);
if (lostWords.length) {
  refuseToPublish(`roll call decisions lost since the previous output (bill title match broke, and the previous word could not be restored?): ${lostWords.length}`,
    lostWords.map((l) => `${l.id} (session ${l.session}): ${l.before} -> (no decision)`),
    "data/ is unchanged. The decision word only exists in data/rollcalls/index.json; losing it loses the fact (#26).");
}

// 前回出力の議案が持っていた項目が、今回の出力で消えていないか（#1266）。
// **#1218 / #1232 の「同じ id の後勝ち」で消えたのは index.json に出る referredCommittees だけではなく、
// 個票にしか無い result（18 件）と received（16 件）も落ちていた**のに、
// **ファイル数は 1,941 → 1,941 で 1 件も動かず、validateDataset も通った**
// （省略可能な項目の不在は契約違反ではない）。**計器が無かったので誰も数えていなかった。**
// 基点は carried.bills（= 前回出力の data/bills/ 全件。readCarried が読んでいる）。
// 値が別の値に化けた分・議案ごと消えた分は対象外（lostBillFields のコメント）。
{
  const lost = lostBillFields(carried.bills, dataset.bills);
  if (lost.length) {
    const fieldCounts = new Map<string, number>();
    for (const l of lost) for (const f of l.fields) fieldCounts.set(f, (fieldCounts.get(f) ?? 0) + 1);
    console.error(`bill fields lost since the previous output (same bill id, field was present and is now absent): ${lost.length} bills of ${carried.bills.length}`);
    for (const [f, c] of [...fieldCounts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) console.error(`  ${f}: ${c} bills`);
    for (const l of lost) console.error(`  ${l.id} (session ${l.session}): ${l.fields.join(" ")}`);
    console.error("  data/ is unchanged. A bill page that is still published must not lose fields it had (#1266 / #1218).");
    console.error("  If the 一次資料 really stopped publishing them, confirm it on the source page before changing this guard.");
    process.exit(1);
  }
}

// 前回出力の議員の個票が持っていた項目（本名 legalName など）が、今回の出力で消えていないか（#1283）。
// mergeRosters は新しい名簿を正とするので、名簿の側（またはパーサ）で項目が落ちると個票からも落ちる。
const lostMembers = lostMemberFields(carried.members, dataset.details);
if (lostMembers.length) {
  refuseToPublish(`member fields lost since the previous output (same member id, field was present and is now absent): ${lostMembers.length} members of ${carried.members.length}`,
    lostMembers.map((l) => `${l.id} (${l.name}): ${l.fields.join(" ")}`),
    "data/ is unchanged. If the 名簿 and the profile page both stopped publishing the field, add it to CONFIRMED_WITHDRAWN in sessions.ts with the URL (#1283).");
}

await writeDataset(DATA, dataset);

// 契約違反のデータは公開しない: 違反があれば全部列挙して非0終了（CI が止まる）。
const violations = await validateDataset(DATA);
if (violations.length) refuseToPublish(`data contract violations: ${violations.length}`, violations);
console.log("done");
