/**
 * 鳥取の請願・陳情の ○ は「委員長報告（例：不採択）への賛成」であって請願・陳情そのものへの賛成ではない。
 * 「議案に対する賛否」は既定の読み方なので注記しない。知らない原文は言い換えずそのまま出す。
 */
export function voteSubjectNote(e: { voteSubject?: string; committeeReport?: string }): string | null {
  const { voteSubject, committeeReport } = e;
  if (voteSubject === "委員長報告に対する賛否") {
    return committeeReport === undefined ? "賛否の対象：委員長報告" : `賛否の対象：委員長報告（${committeeReport}）`;
  }
  const parts = [
    voteSubject !== undefined && voteSubject !== "議案に対する賛否" ? `賛否の対象：${voteSubject}` : null,
    committeeReport !== undefined ? `委員長報告：${committeeReport}` : null,
  ].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(" ・ ") : null;
}
