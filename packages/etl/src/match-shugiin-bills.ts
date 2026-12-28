import type { Bill, Member, MemberId } from "@seiji-kiroku/shared";
import { indexByName, resolveMember } from "./match-votes.ts";

/** `data/unmatched.json` の 1 行（運用者が確認する）。経過ページに個人の会派は無いので group は空。 */
export interface UnmatchedShugiinBillName {
  kind: "bill";
  nameText: string;
  group: string;
  billId: string;
}

/**
 * 衆院の名簿（参院の名簿とは突合しない。衆院の提出者は衆議院議員）。
 * 名寄せと計器は同じ名簿・同じ回次・同じ照合で引く。
 */
function shugiinRoster(members: readonly Member[]) {
  const shugiin = members.filter((m) => m.house === "shugiin");
  const covered = rosterCoveredSessions(shugiin);
  const index = indexByName(shugiin);
  return {
    size: shugiin.length,
    covers: (bill: Bill) => covered.has(bill.session),
    // matchVotes と同じ resolveMember。経過ページに個人の会派は無いので、同姓同名は絞れず unmatched に載る（推測しない）。
    resolve: (bill: Bill, nameText: string) =>
      resolveMember(index, nameText, undefined, { session: bill.session, date: bill.received?.shugiin }),
  };
}

/**
 * 衆院 経過ページの「議案提出者一覧」「議案提出の賛成者」の氏名を衆院の名簿に名寄せする（#72）。
 * 原文の氏名（submitterNames / supporterNames）は名寄せの成否に関係なく Bill に残る。
 * - 衆院の名簿が 0 人なら名寄せせず、unmatched も出さない。全氏名（第221回で約 2,000 件）が確認表を埋めるうえ、
 *   名簿 PBI が入れば解消するものなので、氏名を Bill 側の事実として残すにとどめる。
 * - 名簿が覆う回次（term の sessionFrom..sessionTo）の議案だけ名寄せする。衆院は「現在」の名簿しか無い（#71）ので、
 *   過去回次（継続審議で一覧に載る分を含む）の氏名が名簿に無いのが正常か誤りか区別できない。
 *   名簿の無い回次と同じく、紐づけず unmatched にも出さない。
 */
export function matchShugiinBills(bills: readonly Bill[], members: readonly Member[]): { bills: Bill[]; unmatched: UnmatchedShugiinBillName[] } {
  const roster = shugiinRoster(members);
  if (roster.size === 0) return { bills: [...bills], unmatched: [] };
  const unmatched: UnmatchedShugiinBillName[] = [];
  const resolveAll = (bill: Bill, names: readonly string[] | undefined): MemberId[] | undefined => {
    if (!names) return undefined;
    const ids: MemberId[] = [];
    for (const nameText of names) {
      const member = roster.resolve(bill, nameText);
      if (member) ids.push(member.id);
      else unmatched.push({ kind: "bill", nameText, group: "", billId: bill.id });
    }
    return ids.length ? ids : undefined;
  };
  const out = bills.map((bill) => {
    // 覆わない回次の ID は前回出力のもの。名簿が覆っていた頃の名寄せの結果で、その回次の唯一の記録なので落とさない（#1236）。
    if (!roster.covers(bill)) return { ...bill };
    // 覆う回次の submitters / supporters は名寄せの結果そのものにする（#1236。食い違いを数えるのは unattestedBillMatches）。
    // `{ ...bill, ...(submitters ? { submitters } : {}) }` だと 1 件も当たらないときに前回出力の ID が残り、submitterNames と食い違う。
    // 氏名は一次資料から毎回取り直す事実、ID はそこから導く派生なので、派生を入力より長生きさせない
    // （`Bill.submitters` の型定義は「名簿に名寄せできた人だけ」）。
    const { submitters: _carriedSubmitters, supporters: _carriedSupporters, ...rest } = bill;
    const submitters = resolveAll(bill, bill.submitterNames);
    const supporters = resolveAll(bill, bill.supporterNames);
    return { ...rest, ...(submitters ? { submitters } : {}), ...(supporters ? { supporters } : {}) };
  });
  return { bills: out, unmatched };
}

/** `submitters` / `supporters` の ID のうち、同じ個票の氏名から名簿で引けないもの（#1236 の計器の 1 行）。 */
export interface UnattestedBillMatch {
  billId: string;
  field: "submitters" | "supporters";
  /** その欄に対応する氏名（`submitterNames` / `supporterNames`）の件数 */
  names: number;
  /** その欄に入っている ID の件数 */
  ids: number;
  /** 氏名から名簿で引けた ID の種類数 */
  attested: number;
  /** 氏名から引けない ID */
  unattested: MemberId[];
}

const ID_FIELDS = [
  ["submitters", "submitterNames"],
  ["supporters", "supporterNames"],
] as const;

/**
 * 各 ID を、同じ個票の氏名から名簿で引けるかを数える計器（#1236）。引けない ID は carried から取り残された名寄せの結果で、
 * その議員の個人ページに提出者として記録されていない議案を出す。
 *
 * 件数の比較にしないのは、名寄せの部分一致（同姓同名・敬称付き・名簿に無い人）が正常だから。`data/bills/` の実測で
 * `supporters` の件数不一致 2 件（`221-衆法-26` が 153 名 → 152 件、`221-衆法-27` が 59 名 → 58 件。後者は原文が `東徹君`）は
 * どちらも正常な部分一致で、件数で測ると偽陽性になる。
 *
 * 「不整合 0 件」は母数 0 でも成り立つので、母数 `checked` を返す（#1056）。名簿が覆わない回次の欄は名寄せを走らせていない
 * ＝判定できないので、`checked` に数えず `skippedUncovered` で別に言う（「0 件」と「数えていない」を混ぜない）。
 */
export function unattestedBillMatches(
  bills: readonly Bill[],
  members: readonly Member[],
): { checked: number; skippedUncovered: number; rows: UnattestedBillMatch[] } {
  const roster = shugiinRoster(members);
  const rows: UnattestedBillMatch[] = [];
  let checked = 0;
  let skippedUncovered = 0;
  for (const bill of bills) {
    for (const [idsKey, namesKey] of ID_FIELDS) {
      const ids = bill[idsKey];
      if (!ids?.length) continue;
      // 衆院の名簿が 0 人なら覆う回次は空なので、全部ここで skipped に落ちる。
      if (!roster.covers(bill)) {
        skippedUncovered++;
        continue;
      }
      checked++;
      const names = bill[namesKey] ?? [];
      const attested = new Set<MemberId>();
      for (const nameText of names) {
        const member = roster.resolve(bill, nameText);
        if (member) attested.add(member.id);
      }
      const unattested = ids.filter((id) => !attested.has(id));
      if (unattested.length) rows.push({ billId: bill.id, field: idsKey, names: names.length, ids: ids.length, attested: attested.size, unattested });
    }
  }
  return { checked, skippedUncovered, rows };
}

/** 名簿が覆う回次の集合。sessionTo の無い term は sessionFrom の 1 回次だけ（groupAt と同じ扱い）。 */
export function rosterCoveredSessions(members: readonly Member[]): Set<number> {
  const out = new Set<number>();
  for (const m of members) {
    for (const t of m.terms) {
      for (let s = t.sessionFrom; s <= (t.sessionTo ?? t.sessionFrom); s++) out.add(s);
    }
  }
  return out;
}
