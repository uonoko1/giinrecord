/** 議案の行に足りない、見分けるための番号と、審議の結果。billId は `{提出回次}-{種別原文}-{議案番号}`（docs/DATA_CONTRACT.md）。Browser-safe。 */
import type { TimelineEntry } from "./data-contract";

/** 括弧の中は、衆議院の「議案の一覧」（https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/kaiji221.htm）が種別に添えている説明。 */
const KIND_TEXT: Record<string, string> = { 閣法: "閣法（内閣提出法律案）", 衆法: "衆法（衆議院議員提出法律案）", 参法: "参法（参議院議員提出法律案）" };

/** 番号は国会ごとに付け直されるので、別の国会の議案と並ぶときは提出回次も書く。決算のように番号の無い種別は、種別だけ。 */
function billNumberText(billId: string, withSession: boolean): string {
  const [session, kind = "", number = ""] = billId.split("-");
  return `${withSession ? `第${session}回国会 ` : ""}${KIND_TEXT[kind] ?? kind}${/^[0-9]+$/.test(number) ? ` 第${number}号` : ""}`;
}

type Named = { billId: string; title: string; submitterText?: string };

/**
 * 件名だけでは見分けられない議案の番号（billId → 番号）。会派の態度の行には提出者が無いので、
 * 同じ日に同じ件名の内閣提出と議員提出が並ぶと、賛成と反対のどちらがどの議案のものか分からない。
 * 同名のどの行にも提出者が書いてあれば付けない。提出者か、行の日付と国会の見出しで見分けられる。
 */
export function numbersOfSameTitle(bills: readonly Named[]): ReadonlyMap<string, string> {
  const byTitle = new Map<string, Named[]>();
  for (const b of bills) byTitle.set(b.title, [...(byTitle.get(b.title) ?? []), b]);
  const unclear = [...byTitle.values()].filter((same) => new Set(same.map((b) => b.billId)).size > 1 && same.some((b) => !b.submitterText));
  return new Map(unclear.flatMap((same) => {
    const acrossSessions = new Set(same.map((b) => b.billId.split("-")[0])).size > 1;
    return same.map((b): [string, string] => [b.billId, billNumberText(b.billId, acrossSessions)]);
  }));
}

/** 可決とも否決とも書いていない審議状況。否決された議案もこう書かれる。 */
export const LEAVES_RESULT_OUT = "本院議了";

/** 議員の記録の議案の行に、見分けるための番号と、`results`（billId → 衆議院の審議結果）を付ける。 */
export function joinBillFacts(timeline: readonly TimelineEntry[], results: ReadonlyMap<string, string>): TimelineEntry[] {
  const numbers = numbersOfSameTitle(timeline.filter((e) => e.kind === "bill" || e.kind === "stance"));
  return timeline.map((e) => {
    if (e.kind !== "bill" && e.kind !== "stance") return e;
    const numberText = numbers.get(e.billId);
    const shugiinResult = results.get(e.billId);
    return { ...e, ...(numberText && { numberText }), ...(shugiinResult && { shugiinResult }) };
  });
}
