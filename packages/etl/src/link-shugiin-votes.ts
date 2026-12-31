import type { Bill, MemberDetail, RollCall } from "@seiji-kiroku/shared";

/** 衆院の採決にかかった議案の id。件名と回次が同じで、採決の日までに衆院が受理した議案が 1 件に決まるときだけ付ける。 */
export function votedBillIds(rc: RollCall, subjects: readonly string[], bills: Iterable<Bill>): string[] {
  const received = [...bills].filter((b) => b.session === rc.session && b.received?.shugiin !== undefined && b.received.shugiin <= rc.date);
  return subjects.flatMap((title) => {
    const found = received.filter((b) => b.title.trim() === title);
    return found.length === 1 ? [found[0].id] : [];
  });
}

const RECORD_SOURCE = /^https:\/\/kokkai\.ndl\.go\.jp\/txt\/[0-9A-Za-z]+\/\d+$/;

/** 衆院の記名投票の不変条件。票の数は、議長の報告の可・否の数と一致しなければならない。 */
export function shugiinRollCallViolations(rel: string, rc: RollCall, billIds: ReadonlySet<string>): string[] {
  if (rc.house !== "shugiin") return [];
  const count = (value: string) => rc.votes.filter((v) => v.value === value).length;
  const checks: [boolean, string][] = [
    [count("賛成") === rc.totals.yes && count("反対") === rc.totals.no, `votes (賛成 ${count("賛成")}・反対 ${count("反対")}) must equal totals (${rc.totals.yes}・${rc.totals.no})`],
    [count("賛成") + count("反対") === rc.votes.length && rc.votes.length <= rc.totals.total, `${rc.votes.length} votes do not fit 投票総数 ${rc.totals.total}`],
    [rc.groups.length === 0 && rc.votes.every((v) => v.group === ""), "会議録に会派は無いので、groups と votes[].group は空でなければならない"],
    [rc.votes.every((v) => v.memberId === "" || v.memberId.startsWith("h_")), "votes[].memberId must be 衆議院議員 (h_)"],
    [RECORD_SOURCE.test(rc.sourceUrl), `sourceUrl must be 国会会議録, got ${rc.sourceUrl}`],
    [(rc.billIds ?? []).every((id) => billIds.has(id)), `billIds not in bills/index.json: ${rc.billIds?.join(" ")}`],
  ];
  return checks.filter(([ok]) => !ok).map(([, message]) => `${rel}: ${message}`);
}

/** 議員の院と採決の院が食い違う `vote` 行。 */
export function voteHouseViolations(rel: string, detail: Pick<MemberDetail, "house" | "timeline">, shugiinRollCalls: ReadonlySet<string>): string[] {
  return detail.timeline.flatMap((e) =>
    e.kind === "vote" && shugiinRollCalls.has(e.rollCallId) !== (detail.house === "shugiin") ? [`${rel}: vote ${e.rollCallId} is not of house ${detail.house}`] : []);
}
