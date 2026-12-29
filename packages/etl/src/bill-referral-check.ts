import type { Bill, BillReferralEntry, BillReferredCommittee, BillSummary, House } from "@seiji-kiroku/shared";
import { stableJson } from "./json.ts";
import { isKnownReferralCommittee } from "./sources/bill-referral-committees.ts";

/**
 * 議案の付託（#1133）に推測が混ざっていないかの検査。付託先は「分野」ではなく一次資料が書いた付託先なので、
 * 付託先でない文言（「審査省略」など）を出してはいけない。利用者には見分けのつかない虚偽になる。
 * 1. `committee` はその付託日・その院で数えた名前でなければ違反（`isKnownReferralCommittee`。日付の無い値も止める）
 * 2. 1 つの欄は committee / noteText / unknownText のどれか 1 つだけ
 * 3. `bills/index.json` の付託先は原本の本付託（衆 → 参）から導き直して一致しなければ違反
 * パーサも同じ許可リストで止めている。ここでも止めるのは、パーサを迂回して `data/` に書く経路のため。
 */
export function billReferralViolations(rel: string, indexRel: string, b: Bill, s: BillSummary): string[] {
  const v: string[] = [];
  const entries: [string, House, BillReferralEntry | undefined][] = [
    ["shugiinPreliminary", "shugiin", b.referral?.shugiinPreliminary],
    ["shugiin", "shugiin", b.referral?.shugiin],
    ["sangiinPreliminary", "sangiin", b.referral?.sangiinPreliminary],
    ["sangiin", "sangiin", b.referral?.sangiin],
  ];
  for (const [key, house, e] of entries) {
    if (e === undefined) continue;
    if (e.committee === undefined && e.noteText === undefined && e.unknownText === undefined && e.date === undefined) {
      v.push(`${rel}: referral.${key} is present but empty (omit the field instead)`);
    }
    // 引くのは付託日（議案の session は提出回次で、付託の時期とは限らない）。日付の無い committee も止める。
    if (e.committee !== undefined && !(e.date !== undefined && isKnownReferralCommittee(e.date, house, e.committee))) {
      v.push(`${rel}: referral.${key}.committee ${JSON.stringify(e.committee)} is not recorded in the source on ${e.date ?? "(no date)"} for ${house} (bill-referral-committees.ts). Count the period before adding it.`);
    }
    const kinds = [e.committee, e.noteText, e.unknownText].filter((x) => x !== undefined).length;
    if (kinds > 1) {
      v.push(`${rel}: referral.${key} has ${kinds} of committee/noteText/unknownText (the source records one value)`);
    }
  }
  // 一覧の行も単独で検査する（下の突き合わせだけだと何が悪いのか言えない）。日付は原本の同じ院の本付託から引く
  for (const [i, rc] of (s.referredCommittees ?? []).entries()) {
    const date = rc.house === "shugiin" ? b.referral?.shugiin?.date : b.referral?.sangiin?.date;
    if (date === undefined || !isKnownReferralCommittee(date, rc.house, rc.committee)) {
      v.push(`${indexRel}: referredCommittees[${i}] ${JSON.stringify(rc.committee)} is not recorded in the source on ${date ?? "(no date in " + rel + ")"} for ${rc.house} (bill-referral-committees.ts)`);
    }
  }
  // 一覧の付託先は原本から機械的に導ける。導き直して一致しなければ、どちらかが書き換えられている
  const expected: BillReferredCommittee[] = [];
  if (b.referral?.shugiin?.committee) expected.push({ house: "shugiin", committee: b.referral.shugiin.committee });
  if (b.referral?.sangiin?.committee) expected.push({ house: "sangiin", committee: b.referral.sangiin.committee });
  if (stableJson(s.referredCommittees ?? []) !== stableJson(expected)) {
    v.push(`${indexRel}: referredCommittees does not match ${rel} (main referrals only, shugiin then sangiin)`);
  }
  return v;
}

/** 許可リストに無く、委員会名として出せなかった付託先（議案 id・欄・原文）。運営側が名前を数えて足すための一覧。 */
export function unknownReferrals(b: Bill): string[] {
  return Object.entries(b.referral ?? {}).flatMap(([field, e]: [string, BillReferralEntry]) =>
    e.unknownText === undefined ? [] : [`${b.id} ${field} ${JSON.stringify(e.unknownText)}`]);
}
