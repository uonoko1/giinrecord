import type { LocalRollCall } from "@seiji-kiroku/shared";
import { billNumberProblem } from "./local-bill-number.ts";
import { DITTO } from "./sources/local/kochi/rollcalls.ts";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const VOTE_VALUES = new Set(["賛成", "反対", "投票なし"]);

/** 採決 1 件の原本の項目が、公開してよい形か。票の中身と、他のファイルとの一致は見ない。 */
export function checkRollCallFields(v: string[], rel: string, rc: LocalRollCall): void {
  if (!ISO_DATE.test(rc.date)) v.push(`${rel}: date must be ISO`);
  if (typeof rc.kind !== "string" || rc.kind === "" || typeof rc.title !== "string" || rc.title === "") v.push(`${rel}: kind / title required`);
  const numberProblem = billNumberProblem(rc);
  if (numberProblem) v.push(`${rel}: ${numberProblem}`);
  // method は PDF に表決方法の欄がある議会（宮城）だけ。あれば raw と legend（空でない）を持つ
  if (rc.method !== undefined && (typeof rc.method.raw !== "string" || typeof rc.method.legend !== "string" || rc.method.legend === "")) v.push(`${rel}: method.raw / method.legend required when method is present`);
  if (rc.committeeResult !== undefined && typeof rc.committeeResult !== "string") v.push(`${rel}: committeeResult must be a string`);
  // **`result` は原文。空は `resultAbsent: true` を付けたときだけ通す**（#901）。
  // **一次資料のその欄が空だったことを「主張」として書いた採決だけが空でよく、
  //   黙って空になった採決（読み取りの壊れ）は今までどおり違反**
  // （11 議会 3,683 採決のうち空は滋賀の 3 件だけ。実測。この検査は実際に効いている）。
  if (typeof rc.result !== "string") v.push(`${rel}: result required`);
  else if (rc.result === "" && rc.resultAbsent !== true) v.push(`${rel}: result required`);
  else if (rc.result !== "" && "resultAbsent" in rc) v.push(`${rel}: resultAbsent is only for an empty result (result is ${JSON.stringify(rc.result)})`);
  // 「〃」だけでは読む人に分からない。継いだか、継げないと分かったうえで残したかを resultRaw が示す（#1609）
  if (DITTO.test(rc.result) ? rc.resultRaw !== rc.result : "resultRaw" in rc && !DITTO.test(String(rc.resultRaw))) v.push(`${rel}: resultRaw must hold the ditto mark of the source (result ${JSON.stringify(rc.result)}, resultRaw ${JSON.stringify(rc.resultRaw)})`);
  if ("resultAbsent" in rc && rc.resultAbsent !== true) v.push(`${rel}: resultAbsent must be true when present`);
  // counts はその欄がある PDF（宮城・鳥取・島根）だけ。あれば yes / no は数値、present（宮城）・voting（宮城・鳥取）は公表する議会だけ
  if (rc.counts !== undefined && ([rc.counts.yes, rc.counts.no].some((n) => typeof n !== "number") || ("present" in rc.counts && typeof rc.counts.present !== "number") || ("voting" in rc.counts && typeof rc.counts.voting !== "number") || ("continued" in rc.counts && typeof rc.counts.continued !== "number"))) v.push(`${rel}: counts.yes / no must be numbers (counts, present, voting and continued optional)`);
  if (rc.counts !== undefined) checkCountsAgree(v, rel, rc.counts, rc.votes?.length ?? 0);
  if ("countsRaw" in rc && (typeof rc.countsRaw !== "string" || rc.countsRaw === "" || rc.counts !== undefined)) v.push(`${rel}: countsRaw must be a non-empty string and is only for a row without counts`);
  // referredCommittees は付託委員会の欄がある議会（島根）だけ。あれば空でない文字列の空でない配列
  if ("referredCommittees" in rc && (!Array.isArray(rc.referredCommittees) || rc.referredCommittees.length === 0 || rc.referredCommittees.some((c) => typeof c !== "string" || c === ""))) v.push(`${rel}: referredCommittees must be a non-empty array of non-empty strings when present`);
  if ("voteSubject" in rc && (typeof rc.voteSubject !== "string" || rc.voteSubject === "")) v.push(`${rel}: voteSubject must be a non-empty string when present`);
  if ("committeeReport" in rc && (typeof rc.committeeReport !== "string" || rc.committeeReport === "")) v.push(`${rel}: committeeReport must be a non-empty string when present`);
}

/**
 * 人数の欄どうしが両立するか（#1120）。`36` の `6` が落ちて `3` になっても数字なので、形の検査は通る。
 * 賛成＋反対＋継続審査 ≤ 表決者数 ≤ 出席者数 ≤ 議員の列の数。等号にしないのは、退席した人を表決者数に入れる行が実在するため
 * （佐賀 2025-10-02 乙第60号議案: 表決者数 36、賛成 35、反対 0）。
 */
function checkCountsAgree(v: string[], rel: string, counts: NonNullable<LocalRollCall["counts"]>, seats: number): void {
  const chain = [counts.yes + counts.no + (counts.continued ?? 0), counts.voting, counts.present, seats].filter((n) => n !== undefined);
  if (chain.some((n, i) => i > 0 && chain[i - 1] > n)) v.push(`${rel}: counts do not agree: yes ${counts.yes} + no ${counts.no} + continued ${counts.continued ?? 0} <= voting ${counts.voting ?? "-"} <= present ${counts.present ?? "-"} <= seats ${seats}`);
}

/** LocalVote の形: raw は空でなく、legend は空でない原文、mapped は国会の 3 値だけ（凡例から読めたときだけ）。 */
export function checkLocalVote(v: string[], label: string, value: { raw?: unknown; legend?: unknown; mapped?: unknown } | undefined): void {
  if (!value || typeof value.raw !== "string" || value.raw === "") { v.push(`${label}: vote raw required`); return; }
  if (typeof value.legend !== "string" || value.legend === "") v.push(`${label}: vote legend required (raw ${value.raw})`);
  if (value.mapped !== undefined && !VOTE_VALUES.has(value.mapped as string)) v.push(`${label}: vote mapped must be 賛成/反対/投票なし, got ${String(value.mapped)}`);
  if (value.raw === "不明" && value.mapped !== undefined) v.push(`${label}: vote mapped must be omitted for 不明`);
}
