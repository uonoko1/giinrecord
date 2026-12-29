import type { LocalMember, LocalRollCall } from "@seiji-kiroku/shared";
import { matchBySubsequence } from "../name-match.ts";
import { PETITION_SUBJECT, toVote } from "../yamanashi/rollcalls.ts";
import { isoDate, OITA_ASSEMBLY } from "./site.ts";
import { sameSession, type SessionLink, type VotePdfLink } from "./sessions.ts";
import type { VotePdf, VotePdfRow } from "./votes-pdf.ts";

const DIGITS = /^\d+$/;

function countsOf({ present, voting, yes, no }: VotePdfRow["counts"], label: string): NonNullable<LocalRollCall["counts"]> {
  if (![present, voting, yes, no].every((n) => DIGITS.test(n))) throw new Error(`${label}: 人数が数字でない（${present}｜${voting}｜${yes}｜${no}）`);
  return { present: Number(present), voting: Number(voting), yes: Number(yes), no: Number(no) };
}

/** 種別の欄は無く、番号の欄に「議員提出第２号議案」「継続請願２」と一緒に書かれている。番号を除いた残りを種別とする */
const kindOf = (number: string): string => number.replace(/第?[0-9０-９]+号?/, "");

/**
 * 賛否 PDF 1 本 → 採決。id は `{assemblyId}-{sessionId}-{議決日 yyyymmdd}-{議案等番号}`。
 * 監査委員の選任は、2 人ぶんが同じ番号の 2 行になる。同じ番号が複数なら、出た順に全部へ `-1`, `-2` … を足す（青森などと同じ規則）。
 * 会期ページは議決日ごとに PDF を並べるので、リンクの議決日と表の議決月日が違えば、リンクの取り違えとして例外にする。
 *
 * 字が落ちた氏名があるので部分列で突き合わせる（#780 の 84 本で、落ちた 146 列すべてが 1 人に決まった）。
 * 請願（継続請願を含む）の賛否が何に対するものかは PDF に書かれていないので、書かれていないことを `voteSubject` に出す（山梨・沖縄と同じ）。
 */
export function toLocalRollCalls(pdf: VotePdf, link: VotePdfLink, roster: readonly LocalMember[], session: SessionLink): LocalRollCall[] {
  if (!sameSession(pdf, session)) throw new Error(`PDF の表題（${pdf.year}年第${pdf.round}回${pdf.kind}）が会期「${session.sessionLabel}」と違う`);
  const date = isoDate(session.year, link.month, link.day);
  const members = pdf.members.map((m) => ({ ...m, memberId: matchBySubsequence(m.nameText, roster).memberId }));
  return pdf.rows.map((row, r) => {
    const label = `page ${row.page} ${row.number}`;
    if (row.dateText.normalize("NFKC") !== `${link.month}月${link.day}日`) throw new Error(`${label}: 議決月日「${row.dateText}」がリンクの「${link.month}月${link.day}日分」と違う`);
    const sameNumber = pdf.rows.flatMap((other, i) => (other.number === row.number ? [i] : []));
    const suffix = sameNumber.length > 1 ? `-${sameNumber.indexOf(r) + 1}` : "";
    const kind = kindOf(row.number);
    return {
      id: `${OITA_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${row.number}${suffix}`,
      assemblyId: OITA_ASSEMBLY.id,
      sessionId: session.sessionId,
      sessionLabel: session.sessionLabel,
      date,
      kind,
      number: row.number,
      title: row.title,
      result: row.result,
      ...(kind.endsWith("請願") ? { voteSubject: PETITION_SUBJECT } : {}),
      counts: countsOf(row.counts, label),
      votes: row.cells.map((raw, i) => ({ ...members[i], value: toVote(raw, pdf.legend) })),
      page: row.page,
      sourceUrl: link.url,
    };
  });
}
