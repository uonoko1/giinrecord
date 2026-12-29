import type { LocalMember, LocalRollCall, LocalVote } from "@seiji-kiroku/shared";
import { matchByExact } from "../name-match.ts";
import { UNKNOWN_LEGEND } from "../yamanashi/votes-pdf.ts";
import { GUNMA_ASSEMBLY, isoDate } from "./site.ts";
import { labelOf, sameSession, type SessionLink } from "./sessions.ts";
import type { VotePdf, VotePdfRow } from "./votes-pdf.ts";

const DIGITS = /^\d+$/;

function countsOf({ voting, yes, no }: VotePdfRow["counts"], label: string): NonNullable<LocalRollCall["counts"]> {
  if (![voting, yes, no].every((n) => DIGITS.test(n))) throw new Error(`${label}: 人数が数字でない（${voting}｜${yes}｜${no}）`);
  return { voting: Number(voting), yes: Number(yes), no: Number(no) };
}

/**
 * 1 行の記号 → 票。
 *
 * 県の凡例は「○○議員の欄の「議」は議長の略です」の 1 文だけで、`○` `×` `－` `-` の説明はどこにも無い（#769）。
 * - `○` `×` は、その行の「賛成者数」「反対者数」の欄が記号の数と一致するときだけ、欄の見出しの言葉を意味にする
 * - `議` は、凡例が名指しした議員の欄にあるときだけ「議長」
 * - 横棒には意味を付けない。議場に居なかったのか、除斥かを、県は書いていない
 */
export function votesOf(row: VotePdfRow, counts: NonNullable<LocalRollCall["counts"]>, pdf: Pick<VotePdf, "members" | "chairNote">): LocalVote[] {
  const count = (mark: string) => row.cells.filter((c) => c === mark).length;
  const countsAgree = count("○") === counts.yes && count("×") === counts.no;
  return row.cells.map((raw, i): LocalVote => {
    if (countsAgree && raw === "○") return { raw, legend: "賛成", mapped: "賛成" };
    if (countsAgree && raw === "×") return { raw, legend: "反対", mapped: "反対" };
    if (raw === "議" && pdf.members[i].nameText === pdf.chairNote) return { raw, legend: "議長", mapped: "投票なし" };
    return { raw, legend: UNKNOWN_LEGEND };
  });
}

/**
 * 賛否 PDF 1 本 → 採決。id は `{assemblyId}-{sessionId}-{議決日 yyyymmdd}-{議案番号}`。決算は番号の欄が空なので、件名で分ける。
 *
 * 会期も議決日も PDF の表題から取る。リンクの文言には、年の誤り（令和5年の PDF に「令和4年第3回」）と
 * 日の誤り（表題と意見書の日付が 10 月 10 日の PDF に「10月30日」）がある。
 */
export function toLocalRollCalls(pdf: VotePdf, pdfUrl: string, roster: readonly LocalMember[], session: SessionLink): LocalRollCall[] {
  if (!sameSession(pdf, session)) throw new Error(`PDF の表題の会期（${labelOf(pdf)}）が、載っているページの会期（${session.sessionLabel}）と違う`);
  if (!pdf.voted) throw new Error("議決日が PDF に書かれていない");
  const date = isoDate(pdf.year, pdf.voted.month, pdf.voted.day);
  const members = pdf.members.map((m) => ({ ...m, memberId: matchByExact(m.nameText, roster).memberId }));
  return pdf.rows.map((row): LocalRollCall => {
    const label = `page ${row.page} ${row.number || row.title}`;
    const counts = countsOf(row.counts, label);
    const votes = votesOf(row, counts, pdf);
    return {
      id: `${GUNMA_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${row.number || row.title}`,
      assemblyId: GUNMA_ASSEMBLY.id,
      sessionId: session.sessionId,
      sessionLabel: session.sessionLabel,
      date,
      kind: pdf.kind,
      number: row.number,
      title: row.title,
      result: row.result,
      counts,
      votes: members.map((m, i) => ({ ...m, value: votes[i] })),
      page: row.page,
      sourceUrl: pdfUrl,
    };
  });
}
