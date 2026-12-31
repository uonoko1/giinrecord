/**
 * 議員ごとの票を収録していない議案。採決のページが無いので、採決一覧の検索で件名と公式の経過を出す。
 * ビルドスクリプト（scripts/unrecorded-bills.ts）が書き、ブラウザは検索したときだけ取りに行く。
 */
import type { Bill } from "@seiji-kiroku/shared";
import type { RollCallSummary } from "./data-contract";
import type { WithLaws } from "./law-names";
import { billOfRollCall, billTitle, houseOf, proposerAgrees } from "./rollcall";

export const UNRECORDED_BILLS_PATH = "data/bills/unrecorded.json";

export type UnrecordedBill = Pick<Bill, "title" | "session" | "number" | "status" | "sourceUrl"> & WithLaws & {
  kind: string;
  shugiin?: string;
  sangiin?: string;
  /** 衆議院の経過ページに、賛成会派と反対会派が載っている */
  groupStance?: true;
};

/** 決算などの「その他」と院の決議は、可否の語が法案と違い、採決のページと照合できないので載せない。 */
const SEARCHED_KINDS: readonly Bill["kind"][] = ["閣法", "衆法", "参法", "予算", "条約", "承認"];

/** 参議院の審議結果には、本会議で議決した語のほかに「閉会中審査」「議決不要」がある。 */
export const decidedInSangiin = ({ sangiin }: { sangiin?: string }): boolean => ["可決", "承認", "修正", "否決"].includes(sangiin ?? "");

/** billOfRollCall で決まらなくても、その議案の採決かもしれないもの（令和七年度予算の修正議決など）。衆議院で否決された議案は参議院に行かない。 */
function mayBeVotedOn(bill: Bill, rollCall: RollCallSummary): boolean {
  return (
    rollCall.session === bill.session &&
    billTitle(rollCall.title).startsWith(bill.title.trim()) &&
    proposerAgrees(rollCall.title, bill) &&
    bill.result?.shugiin !== "否決"
  );
}

/** 参議院本会議で議決された議案を先に、それぞれ `bills` の順（新しい提出回次から）で返す。 */
export function unrecordedBills(bills: readonly Bill[], allRollCalls: readonly RollCallSummary[]): UnrecordedBill[] {
  const rollCalls = allRollCalls.filter((r) => houseOf(r) === "sangiin");
  const recorded = new Set(rollCalls.map((r) => billOfRollCall(r, bills)?.id));
  return bills
    .filter((b) => SEARCHED_KINDS.includes(b.kind) && !recorded.has(b.id) && !rollCalls.some((r) => mayBeVotedOn(b, r)))
    .map((b): UnrecordedBill => ({
      title: b.title,
      session: b.session,
      kind: b.kindText ?? b.kind,
      number: b.number,
      shugiin: b.result?.shugiin,
      sangiin: b.result?.sangiin,
      status: b.status,
      groupStance: b.shugiinGroupStance && true,
      sourceUrl: b.sourceUrl,
    }))
    .sort((a, b) => Number(decidedInSangiin(b)) - Number(decidedInSangiin(a)));
}
