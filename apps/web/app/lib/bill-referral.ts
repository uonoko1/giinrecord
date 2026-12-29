import type { BillReferral, House } from "@seiji-kiroku/shared";
import type { BillEntry } from "./data-contract";

/**
 * 提出法案の付託委員会の見せ方（#1377 / S-01）。**委員会名は一次資料の原文のまま**で、分野に言い換えない。
 *
 * - 院の書き分け: 同じ名前がその議員の提出法案の **両院に** 出るときだけ「衆・」「参・」を前置する。片方だけなら院名を付けない。
 * - 予備付託は「（予備審査）」を後置して本付託と分ける（混ぜると 2 回付託されたように見える。#1133）。
 * - `noteText`（「審査省略」）は委員会名ではないが一次資料の語なので、その語のまま行とチップに出す。
 * - `unknownText`（許可リストで数えていない値）は委員会名として出さず、チップにもしない。原文は行に残す。
 */
export interface ReferralLine {
  label: string;
  /** 絞り込みのチップになるか（委員会名と「審査省略」。未確認の記載はならない） */
  chip: boolean;
  /** 付託年月日（ISO）。「審査省略」の欄のように一次資料に日付が無ければ省略（#1181） */
  date?: string;
}

export interface BillReferralView {
  /** その行の付託の表示。空なら付託の記録が無い */
  linesOf(bill: BillEntry): ReferralLine[];
  /** 絞り込みのチップ。並びは時系列の初出順（件数順にはしない。評価に読まれる） */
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

/** 値の入った 1 欄。`name` は committee か noteText（チップになる名前）、`unknownText` は未確認の記載 */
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

export function billReferralView(bills: readonly BillEntry[]): BillReferralView {
  const housesOf = new Map<string, Set<House>>();
  for (const b of bills) {
    for (const s of slotsOf(b.referral)) {
      if (!("name" in s)) continue;
      housesOf.set(s.name, (housesOf.get(s.name) ?? new Set()).add(s.house));
    }
  }
  const lineOf = (s: Slot): ReferralLine => {
    const suffix = s.preliminary ? "（予備審査）" : "";
    if (!("name" in s)) return { label: `${HOUSE_PREFIX[s.house]}「${s.unknownText}」（委員会名として未確認の記載）${suffix}`, chip: false, date: s.date };
    const prefix = (housesOf.get(s.name)?.size ?? 0) > 1 ? HOUSE_PREFIX[s.house] : "";
    return { label: `${prefix}${s.name}${suffix}`, chip: true, date: s.date };
  };
  const linesOf = (b: BillEntry) => slotsOf(b.referral).map(lineOf);
  const chronological = [...bills].sort((a, b) => a.date.localeCompare(b.date));
  const chips = [...new Set(chronological.flatMap((b) => linesOf(b).filter((l) => l.chip).map((l) => l.label)))];
  return { linesOf, chips };
}

/** チップで絞り込んだときに残るか。 */
export function referralMatches(view: BillReferralView, bill: BillEntry, chip: string): boolean {
  return view.linesOf(bill).some((l) => l.chip && l.label === chip);
}
