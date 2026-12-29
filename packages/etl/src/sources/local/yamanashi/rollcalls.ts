import type { LocalMember, LocalRollCall, LocalVote, VoteValue } from "@seiji-kiroku/shared";
import { parseDateText, resolveDate } from "../aomori/rollcalls.ts";
import { matchByExact } from "../name-match.ts";
import { YAMANASHI_ASSEMBLY } from "./site.ts";
import type { SessionLink } from "./sessions.ts";
import { legendOf, type CountTexts, type VotePdf } from "./votes-pdf.ts";

/** 凡例の文言が完全に一致するときだけ意味を付ける。「欠」が議場に不在を指す会期があるので、記号ではなく文言で引く */
const MAPPED: Readonly<Record<string, VoteValue>> = {
  "賛成": "賛成",
  "反対": "反対",
  "議長": "投票なし",
  "欠席": "投票なし",
  "除斥": "投票なし",
  "議場に不在": "投票なし",
};

export function toVote(raw: string, legend: Record<string, string>): LocalVote {
  const meaning = legendOf(raw, legend);
  return { raw, legend: meaning, ...(MAPPED[meaning] ? { mapped: MAPPED[meaning] } : {}) };
}

/**
 * 令和8年2月定例会の請願第6-4号は、議決結果が「不採択」で賛成が 32 人、反対が 2 人。○ は請願への賛成とは限らない。
 * 県は何に対する賛否かを PDF にもページにも書いていないので、書いていないことを出す。
 */
export const PETITION_SUBJECT = "請願への賛否か、委員会の報告への賛否かは PDF に記載なし";

const COUNT_LABELS: readonly (readonly [keyof CountTexts, string])[] = [["present", "出席者数"], ["voting", "表決者数"], ["yes", "賛成者数"], ["no", "反対者数"]];

/**
 * 反対が居ない採決は反対者数の欄が空。0 とは書いていないので補わず、欄の原文を出す（秋田 #901 と同じ判断）。
 * 空なのは反対者数だけで、ほかの欄が数字でなければ読み違いなので例外にする。
 */
export function countsOf(texts: CountTexts): Pick<LocalRollCall, "counts" | "countsRaw"> {
  for (const [key, label] of COUNT_LABELS) {
    if (!/^\d+$/.test(texts[key]) && !(key === "no" && texts.no === "")) throw new Error(`${label}が数字でない（${texts[key]}）`);
  }
  if (texts.no !== "") return { counts: { yes: Number(texts.yes), no: Number(texts.no), voting: Number(texts.voting), present: Number(texts.present) } };
  return { countsRaw: COUNT_LABELS.map(([key, label]) => (texts[key] === "" ? `${label}は空欄` : `${label}「${texts[key]}」`)).join("、") };
}

/**
 * 賛否 PDF 1 本 → 採決。id は `{assemblyId}-{sessionId}-{議決日 yyyymmdd}-{議案等番号}`（番号の先頭の `議` `同` `承` `認` で種別が分かれる）。
 * 請願の番号（第8-2号）だけは議案と形が違うので重ならない。
 */
export function toLocalRollCalls(pdf: VotePdf, pdfUrl: string, roster: readonly LocalMember[], session: SessionLink): LocalRollCall[] {
  if (pdf.year !== session.year || pdf.month !== session.month || pdf.kind !== session.kind) {
    throw new Error(`PDF の表題（${pdf.year}年${pdf.month}月${pdf.kind}）が会期「${session.sessionLabel}」と違う`);
  }
  const members = pdf.members.map((m) => ({ ...m, memberId: matchByExact(m.nameText, roster).memberId }));
  return pdf.rows.map((row) => {
    const label = `page ${row.page} ${row.number}`;
    const md = parseDateText(row.dateText);
    if (!md) throw new Error(`${label}: 議決月日が読めない（${row.dateText}）`);
    const date = resolveDate(session, md.month, md.day);
    return {
      id: `${YAMANASHI_ASSEMBLY.id}-${session.sessionId}-${date.replace(/-/g, "")}-${row.number}`,
      assemblyId: YAMANASHI_ASSEMBLY.id,
      sessionId: session.sessionId,
      sessionLabel: session.sessionLabel,
      date,
      kind: row.kind,
      number: row.number,
      title: row.title,
      result: row.result,
      ...(row.kind === "請願" ? { voteSubject: PETITION_SUBJECT } : {}),
      ...countsOf(row.counts),
      votes: row.cells.map((raw, i) => ({ ...members[i], value: toVote(raw, pdf.legend) })),
      page: row.page,
      sourceUrl: pdfUrl,
    };
  });
}
