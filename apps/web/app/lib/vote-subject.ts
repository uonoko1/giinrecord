import type { LocalRollCallSubject } from "./data-contract";

interface VoteSubject {
  voteSubject?: string;
  committeeReport?: string;
  petitionResult?: string;
}

/** 請願・陳情そのものではなく、委員会の報告に賛否を問う採決の、報告の名前と中身。どちらも原文。 */
export interface VotedReport {
  name: string;
  result?: string;
}

const REPORT_SUBJECT = /^(委員長報告|付託先委員会の報告)に対する賛否$/;

/**
 * 一覧・表決の 1 行から、何への賛否かに要る欄だけを取り出す。
 * 徳島の凡例は ○ を「委員会審査結果…に起立（賛成）した者」と書くので、不採択とされた請願の ○ は、請願を退けた側になる。
 */
export function voteSubjectOf({ kind, voteSubject, committeeReport, committeeResult }: Omit<LocalRollCallSubject, "id">): VoteSubject {
  return {
    ...(voteSubject !== undefined && { voteSubject }),
    ...(committeeReport !== undefined && { committeeReport }),
    ...(kind === "請願" && committeeResult !== undefined && { petitionResult: committeeResult }),
  };
}

export function votedReport(e: VoteSubject): VotedReport | null {
  const name = REPORT_SUBJECT.exec(e.voteSubject ?? "")?.[1];
  if (name !== undefined) return { name, result: e.committeeReport };
  return e.petitionResult === undefined ? null : { name: "委員会審査結果", result: e.petitionResult };
}

/** 「議案に対する賛否」は既定の読み方なので注記しない。知らない原文は言い換えずそのまま出す。 */
export function voteSubjectNote(e: VoteSubject): string | null {
  const report = votedReport(e);
  if (report) return `賛否の対象：${report.name}${report.result === undefined ? "" : `（${report.result}）`}`;
  const { voteSubject, committeeReport } = e;
  const parts = [
    voteSubject !== undefined && voteSubject !== "議案に対する賛否" ? `賛否の対象：${voteSubject}` : null,
    committeeReport !== undefined ? `委員長報告：${committeeReport}` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(" ・ ") : null;
}
