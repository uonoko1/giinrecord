import type { BillRole, Member, MemberId } from "@seiji-kiroku/shared";
import { indexByName, resolveMember } from "./match-votes.ts";
import type { Bill } from "./sources/sangiin-bills.ts";

/** `data/unmatched.json` の 1 行。議案ページに会派が無いので group は常に空。 */
export interface UnmatchedBillProposer {
  nameText: string;
  group: string;
  billId: string;
}

export interface MatchedBill {
  memberId: MemberId;
  billId: string;
  /** 参議院への提出日。 */
  date: string;
  title: string;
  role: BillRole;
  /** 発議者欄の原文（「打越さく良君 外9名」）。外 N 名の氏名は公表されないので、人数はここにしか無い。 */
  submitterText?: string;
  status?: string;
  sourceUrl: string;
}

/**
 * 参法の発議者を名簿に名寄せする。
 * - 閣法に発議者は無く、衆法の発議者は参院名簿に居ないのが正常なので、どちらも unmatched にしない。
 * - 議案ページに氏名が載るのは筆頭発議者だけで、賛成者の氏名も公表されない。だから role は 提出者 しか作らない。
 * - 議案ページに会派が無いので、同姓同名は絞れず unmatched に載せる（推測しない）。
 * - 提出回次と提出日で在職を確認できない人には紐づけない（#230）。
 * - 提出日の無い参法は timeline に置けないので例外にする（上流 HTML の変化を黙って飲まない）。
 */
export function matchBills(bills: readonly Bill[], members: readonly Member[]): { entries: MatchedBill[]; unmatched: UnmatchedBillProposer[] } {
  const index = indexByName(members);
  const entries: MatchedBill[] = [];
  const unmatched: UnmatchedBillProposer[] = [];
  for (const bill of bills) {
    if (bill.kind !== "参法" || bill.proposers.length === 0) continue;
    const date = bill.submittedOn;
    if (!date) throw new Error(`${bill.id}: 提出日がありません (${bill.sourceUrl})`);
    for (const nameText of bill.proposers) {
      const member = resolveMember(index, nameText, undefined, { session: bill.session, date });
      if (!member) {
        unmatched.push({ nameText, group: "", billId: bill.id });
        continue;
      }
      entries.push({
        memberId: member.id, billId: bill.id, date, title: bill.title, role: "提出者",
        ...(bill.proposerText ? { submitterText: bill.proposerText } : {}),
        ...(bill.status ? { status: bill.status } : {}),
        sourceUrl: bill.sourceUrl,
      });
    }
  }
  return { entries, unmatched };
}
