/**
 * 質問主意書の件名。採決一覧の検索で、採決とは分けて出す。
 * ビルドスクリプト（scripts/question-titles.ts）が議員の記録から集め、ブラウザは検索したときだけ取りに行く。
 */
import type { MemberDetail, QuestionEntry } from "./data-contract";

export const QUESTION_TITLES_PATH = "data/questions/titles.json";

export type QuestionTitle = Pick<QuestionEntry, "title" | "date" | "answerDate" | "sourceUrl" | "answerUrl"> & {
  id: string;
  session: number;
  house: "sangiin" | "shugiin";
  memberId: string;
  member: string;
  /** ほかにも提出者がいる質問の、提出者欄の原文（「田村 智子君外三名」）。名簿と結び付くのは先頭の 1 人だけ */
  jointSubmitters?: string;
};

const isJoint = (submitterText: string): boolean => /外.+名$/.test(submitterText);

/** `{回次}-{院}-{番号}`（docs/DATA_CONTRACT.md「質問主意書」）。衆参で番号が独立なので、院は id だけが持つ。 */
const QUESTION_ID = /^(\d+)-(sangiin|shugiin)-\d+$/;

/** 新しい順。出典の無い行は、議員のページと同じく出さない。 */
export function questionTitles(members: readonly Pick<MemberDetail, "id" | "name" | "timeline">[]): QuestionTitle[] {
  return members
    .flatMap(({ id: memberId, name: member, timeline }) =>
      timeline.flatMap((e): QuestionTitle[] => {
        if (e.kind !== "question" || !e.sourceUrl.startsWith("https://")) return [];
        const [, session, house] = QUESTION_ID.exec(e.questionId) ?? [];
        if (house !== "sangiin" && house !== "shugiin") throw new Error(`questionId の形が違います: ${e.questionId}`);
        const jointSubmitters = e.submitterText !== undefined && isJoint(e.submitterText) ? e.submitterText : undefined;
        return [{ id: e.questionId, title: e.title, date: e.date, answerDate: e.answerDate, session: Number(session), house, memberId, member, jointSubmitters, sourceUrl: e.sourceUrl, answerUrl: e.answerUrl }];
      }),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id, "en", { numeric: true }));
}
