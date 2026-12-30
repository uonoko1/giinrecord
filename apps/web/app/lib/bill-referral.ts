import type { BillReferral, House } from "@seiji-kiroku/shared";
import type { BillEntry } from "./data-contract";

/** 提出法案の付託委員会の見せ方（S-01）。委員会名は一次資料の原文のままで、分野に言い換えない。 */
export interface ReferralLine {
  label: string;
  /** 委員会名と「審査省略」だけがチップになる。未確認の記載はならない */
  chip: boolean;
  /** 付託年月日（ISO）。「審査省略」の欄のように一次資料に日付が無ければ省略（#1181） */
  date?: string;
}

export interface BillReferralView {
  /** 空なら付託の記録が無い */
  linesOf(bill: BillEntry): ReferralLine[];
  /** 時系列の初出順。件数順にすると評価に読まれる */
  chips: string[];
}

/** 経過ページの欄の順（衆 → 参、各院で 予備付託 → 本付託）。 */
const SLOTS = [
  ["shugiinPreliminary", "shugiin", true],
  ["shugiin", "shugiin", false],
  ["sangiinPreliminary", "sangiin", true],
  ["sangiin", "sangiin", false],
] as const satisfies readonly (readonly [keyof BillReferral, House, boolean])[];

const HOUSE_PREFIX: Record<House, string> = { shugiin: "衆・", sangiin: "参・" };

/**
 * `name` は committee か noteText。「審査省略」は委員会名ではないが一次資料の語なので、名前として出す。
 * `unknownText` は許可リストで数えていない値で、委員会名として出さない。
 */
type Slot = { house: House; preliminary: boolean; date?: string } & ({ name: string } | { unknownText: string });

function slotsOf(referral: BillReferral | undefined): Slot[] {
  return SLOTS.flatMap(([key, house, preliminary]): Slot[] => {
    const e = referral?.[key];
    const name = e?.committee ?? e?.noteText;
    if (name !== undefined) return [{ house, preliminary, date: e?.date, name }];
    if (e?.unknownText !== undefined) return [{ house, preliminary, date: e.date, unknownText: e.unknownText }];
    return [];
  });
}

/** 委員会名として数えていない値は、委員会名と読ませない（#1133）。予備付託を本付託と混ぜると、2 回付託されたように見える。 */
function labelOf(s: Slot, prefix: string): string {
  const name = "name" in s ? s.name : `「${s.unknownText}」（委員会名として未確認の記載）`;
  return `${prefix}${name}${s.preliminary ? "（予備審査）" : ""}`;
}

/** 1 件の議案の付託先。院名を必ず付ける。 */
export function referralLabels(referral: BillReferral | undefined): string[] {
  return slotsOf(referral).map((s) => labelOf(s, HOUSE_PREFIX[s.house]));
}

export function billReferralView(bills: readonly BillEntry[]): BillReferralView {
  const housesOf = new Map<string, Set<House>>();
  for (const b of bills) {
    for (const s of slotsOf(b.referral)) {
      if ("name" in s) housesOf.set(s.name, (housesOf.get(s.name) ?? new Set()).add(s.house));
    }
  }
  const lineOf = (s: Slot): ReferralLine => {
    if (!("name" in s)) return { label: labelOf(s, HOUSE_PREFIX[s.house]), chip: false, date: s.date };
    // 院名は、同じ名前がこの議員の提出法案の両院に出るときだけ付ける
    const prefix = (housesOf.get(s.name)?.size ?? 0) > 1 ? HOUSE_PREFIX[s.house] : "";
    return { label: labelOf(s, prefix), chip: true, date: s.date };
  };
  const linesOf = (b: BillEntry) => slotsOf(b.referral).map(lineOf);
  const chronological = [...bills].sort((a, b) => a.date.localeCompare(b.date));
  const chips = [...new Set(chronological.flatMap((b) => linesOf(b).filter((l) => l.chip).map((l) => l.label)))];
  return { linesOf, chips };
}

export function referralMatches(view: BillReferralView, bill: BillEntry, chip: string): boolean {
  return view.linesOf(bill).some((l) => l.chip && l.label === chip);
}
