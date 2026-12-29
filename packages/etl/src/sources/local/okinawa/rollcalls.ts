import type { LocalMember, LocalRollCall, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { matchByExact } from "../name-match.ts";
import { countsOf, resolveDate } from "../saga/rollcalls.ts";
import { isoDate } from "../saga/site.ts";
import { OKINAWA_ASSEMBLY } from "./site.ts";
import type { SessionLink, VoteLink } from "./sessions.ts";
import { legendOf, type VotePdf, type VotePdfRow, type VotePdfSection } from "./votes-pdf.ts";

/**
 * 沖縄県議会の賛否 PDF の行 → LocalRollCall（#774）。
 *
 * - 氏名は PDF も名簿もフルネームで、字が落ちた列は無い（57 本 50 人）。完全一致だけで引き、一致しなければ「未照合」に残す。
 * - 議長は `議` と書かれ、過半数議決では表決権が無い（PDF の注記）。表決者数にも入らない。
 *   特別多数議決では議長も表決する。そのとき欄に `○` `×` があれば、ほかの議員と同じに読む。
 * - 請願・陳情の賛否が何に対するものか（請願そのものか、委員会の報告か）は PDF に書かれていない。書かれていないことを `voteSubject` に出す（山梨と同じ書き方）。
 */
const MAPPED: Readonly<Record<string, VoteValue>> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長": "投票なし",
  "欠席": "投票なし",
  "除斥": "投票なし",
  "退場の意思表明をした上で退場": "投票なし",
  "議場に不在": "投票なし",
};

export function toLocalVote(raw: string, pdfLegend: VotePdf["legend"]): LocalVote {
  const legend = legendOf(raw, pdfLegend);
  const mapped = MAPPED[legend];
  return mapped ? { raw, legend, mapped } : { raw, legend };
}

/** 請願・陳情の行だけに付ける */
export const petitionSubject = (kind: string): { voteSubject?: string } =>
  /請願|陳情/.test(kind) ? { voteSubject: `${kind}への賛否か、委員会の報告への賛否かは PDF に記載なし` } : {};

export interface PdfSource {
  link: VoteLink;
  pdf: VotePdf;
}

/** `7/30`・`2026/3/6`・`6月25日`・`10/９` の 4 通りに書く。年が無ければ会期の年 */
const DATE = /^(?:(\d{4})\/)?(\d{1,2})[/月](\d{1,2})日?$/;

function dateOf(text: string, session: SessionLink): string {
  const m = DATE.exec(text.normalize("NFKC"));
  if (!m) throw new Error(`議決月日「${text}」が読めない`);
  const [year, month, day] = m.slice(1).map(Number);
  return m[1] ? isoDate(year, month, day) : resolveDate(session, month, day);
}

function toRollCall(source: PdfSource, section: VotePdfSection, row: VotePdfRow, session: SessionLink, roster: readonly LocalMember[]): LocalRollCall {
  const date = dateOf(row.dateText, session);
  // 番号が空の行（再議の件）と「その他」の行（動議・調査の経費）は、件名で区別する
  const key = /号/.test(row.number) ? row.number : row.title;
  if (key === "") throw new Error(`page ${section.page}: 議案等番号も件名も空の行がある`);
  return {
    id: `${OKINAWA_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${key}`,
    assemblyId: OKINAWA_ASSEMBLY.id,
    sessionId: session.sessionId,
    sessionLabel: session.sessionLabel,
    date,
    kind: source.link.kind,
    number: row.number,
    title: row.title,
    result: row.result,
    ...petitionSubject(source.link.kind),
    ...countsOf(row.counts),
    votes: row.cells.map((raw, i) => {
      const { nameText, group } = section.members[i];
      return { memberId: matchByExact(nameText, roster).memberId, nameText, group, value: toLocalVote(raw, source.pdf.legend) };
    }),
    page: section.page,
    sourceUrl: source.link.url,
  };
}

export function toLocalRollCalls(sources: readonly PdfSource[], roster: readonly LocalMember[], session: SessionLink): LocalRollCall[] {
  const rollCalls = sources.flatMap((source) =>
    source.pdf.sections.flatMap((section) => section.rows.map((row) => toRollCall(source, section, row, session, roster))));
  return numberRepeatedIds(rollCalls);
}

/** 同じ id が 2 件以上あれば、出た順に -1, -2 … を足す（ほかの県と同じ規則） */
export function numberRepeatedIds(rollCalls: readonly LocalRollCall[]): LocalRollCall[] {
  return rollCalls.map((rc) => {
    const same = rollCalls.filter((other) => other.id === rc.id);
    return same.length === 1 ? rc : { ...rc, id: `${rc.id}-${same.indexOf(rc) + 1}` };
  });
}
