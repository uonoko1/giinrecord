import type { Bill } from "@seiji-kiroku/shared";

/**
 * 議案の個票（`data/bills/{回次}/{id}.json`）から項目が消えていないか（#1266 / #1643）。
 *
 * 1. 議案の種別と審議状況から決まる項目は、1 件ずつ在ることを確かめる。件数の表が無いので、新しい回次の議案にもそのまま当たる。
 * 2. 種別と状況だけでは決まらない項目は、提出回次ごとの下限（`FLOOR`）で見る。増えた分は通り、減れば落ちる。
 *    下限は回次ごとなので、新しい回次の議案が増えても古い回次の喪失は隠れない。
 */
const present = (v: unknown): boolean =>
  v !== undefined && v !== null && v !== "" && !(typeof v === "object" && Object.keys(v).length === 0);

const PASSED = ["成立", "両院承認", "両院承諾"];
/** 衆議院の本会議で結論が出た状況。 */
const DECIDED = [...PASSED, "本院議了", "本院可決"];
/** 審議結果の欄が埋まる状況。「未了」「撤回」は、次の回次のページで欄が空になるので入れない（#1284）。 */
const HAS_RESULT = [...DECIDED, "参議院議了", "衆議院で閉会中審査", "参議院で閉会中審査"];
const NAMED_KINDS = ["衆法", "決議", "規則", "規程"];
/** 一次資料に欄が無い議案。 */
const ABSENT_AT_SOURCE = new Set(["211-閣法-12 submitterText"]);

function requiredFields(b: Bill): (keyof Bill)[] {
  const status = b.status ?? "";
  return [
    "house", "title", "status", "sourceUrl", "submitterText",
    b.kind === "その他" ? "kindText" : "number",
    ...(NAMED_KINDS.includes(b.kindText ?? b.kind) ? ["submitterNames" as const] : []),
    ...(HAS_RESULT.includes(status) ? ["result" as const, "referral" as const] : []),
    ...(DECIDED.includes(status) ? ["shugiinGroupStance" as const] : []),
    ...(PASSED.includes(status) ? ["received" as const] : []),
  ];
}

/**
 * 審議が動いている議案（最新とその前の回次に提出）で、項目ごとに欠けていてよい件数。
 * 審議状況は一覧のページ、ほかの欄は経過ページに在り、別々に更新されるので、取得した時刻によって数件ずれうる。
 * 3 件は判断で、会期中に測った値ではない。1 件ずつの喪失は、日次の `lostBillFields` が前回の出力と比べて止める。
 */
const MOVING_TOLERANCE = 3;

const FLOOR_FIELDS = ["referral", "received", "shugiinGroupStance", "submitterGroups", "supporterNames", "submitters", "supporters", "mergedIds"] as const;
/** 提出回次: [議案の件数, ...FLOOR_FIELDS を持つ件数]。2026-12-29 の実測。上げ忘れても下限として効く。下げるときは、消えた議案と一次資料の確認を書く。
 * 2026-12-29 に件数・referral・received の列を下げた（#1644）。番号の無い議案が回次ごとに別の議案になっていた 412 件を
 * まとめたため。412 件の id は全部 `mergedIds` に残り、衆院の第195〜222回の一覧と提出回次・種類・件名が一致する。
 */
const FLOOR: Record<number, readonly number[]> = {
  195: [10, 10, 0, 7, 3, 3, 0, 0, 7],
  196: [22, 22, 1, 1, 22, 22, 0, 0, 0],
  197: [12, 12, 0, 7, 5, 5, 0, 0, 7],
  198: [26, 26, 5, 5, 21, 21, 0, 0, 2],
  200: [50, 35, 48, 32, 3, 3, 0, 0, 7],
  201: [152, 123, 137, 102, 23, 23, 0, 0, 3],
  203: [48, 26, 43, 21, 6, 6, 0, 0, 7],
  204: [174, 140, 148, 104, 33, 33, 0, 0, 6],
  205: [3, 0, 3, 0, 0, 0, 0, 0, 0],
  206: [1, 1, 0, 0, 1, 1, 0, 0, 0],
  207: [29, 26, 21, 17, 9, 9, 0, 0, 11],
  208: [189, 155, 154, 118, 54, 54, 0, 0, 8],
  209: [1, 1, 1, 0, 1, 1, 0, 0, 0],
  210: [58, 51, 48, 39, 13, 13, 0, 0, 7],
  211: [154, 140, 116, 100, 44, 44, 0, 0, 6],
  212: [54, 42, 41, 29, 20, 20, 0, 0, 7],
  213: [134, 124, 113, 94, 30, 30, 0, 0, 5],
  214: [10, 3, 10, 2, 8, 8, 0, 0, 0],
  215: [2, 2, 2, 0, 2, 2, 0, 0, 0],
  216: [51, 50, 51, 24, 21, 21, 0, 0, 11],
  217: [164, 155, 164, 101, 56, 56, 0, 0, 3],
  218: [2, 1, 2, 1, 1, 1, 0, 0, 0],
  219: [47, 39, 47, 19, 15, 15, 0, 0, 7],
  220: [1, 0, 1, 0, 0, 0, 0, 0, 0],
  221: [150, 132, 150, 105, 29, 29, 39, 29, 3],
  222: [52, 41, 52, 29, 3, 3, 8, 3, 0],
};

/** 消えている項目を名指しで返す。空なら問題なし。 */
export function billFieldProblems(bills: readonly Bill[]): string[] {
  const problems: string[] = [];
  const latest = Math.max(...bills.map((b) => b.session));
  const moving = new Map<string, string[]>();
  for (const b of bills) {
    for (const field of requiredFields(b)) {
      if (present(b[field]) || ABSENT_AT_SOURCE.has(`${b.id} ${field}`)) continue;
      if (b.session < latest - 1) problems.push(`${b.id}（${b.status}）に ${field} が無い`);
      else moving.set(field, [...(moving.get(field) ?? []), b.id]);
    }
  }
  for (const [field, ids] of moving) {
    if (ids.length > MOVING_TOLERANCE) problems.push(`第${latest - 1}・${latest}回の議案 ${ids.length} 件に ${field} が無い: ${ids.slice(0, 5).join(" ")}`);
  }
  for (const [session, floor] of Object.entries(FLOOR)) {
    const own = bills.filter((b) => b.session === Number(session));
    const counts = [own.length, ...FLOOR_FIELDS.map((f) => own.filter((b) => present(b[f])).length)];
    for (const [i, min] of floor.entries()) {
      if (counts[i] < min) problems.push(`第${session}回提出の議案で ${i === 0 ? "件数" : FLOOR_FIELDS[i - 1]} が ${min} → ${counts[i]} 件に減った`);
    }
  }
  return problems;
}
