import { describe, expect, it } from "vitest";
import type { QuestionEntry } from "./data-contract";
import { questionTitles } from "./question-titles";

const asked = (questionId: string, over: Partial<QuestionEntry> = {}): QuestionEntry => ({ kind: "question", questionId, title: `${questionId} に関する質問主意書`, date: "2026-03-19", sourceUrl: "https://www.sangiin.go.jp/m.htm", ...over });
const member = (id: string, ...timeline: QuestionEntry[]) => ({ id, name: `議員 ${id}`, timeline });

describe("質問主意書の件名", () => {
  it("議員をまたいで新しい順に並べ、同じ日は番号の大きい順にする", () => {
    const titles = questionTitles([member("m_1", asked("221-sangiin-9"), asked("216-sangiin-1", { date: "2024-12-01" })), member("h_1", asked("221-sangiin-10"), asked("222-shugiin-3", { date: "2026-12-16" }))]);
    expect(titles.map((t) => [t.id, t.member])).toEqual([["222-shugiin-3", "議員 h_1"], ["221-sangiin-10", "議員 h_1"], ["221-sangiin-9", "議員 m_1"], ["216-sangiin-1", "議員 m_1"]]);
  });

  it("院と回次は質問の番号から取る", () => {
    expect(questionTitles([member("h_1", asked("222-shugiin-3"))])[0]).toMatchObject({ house: "shugiin", session: 222 });
  });

  it("ほかにも提出者がいるときだけ、提出者欄の原文を持つ", () => {
    const [joint, alone] = questionTitles([member("h_1", asked("222-shugiin-12", { submitterText: "田村 智子君外三名" }), asked("222-shugiin-3", { submitterText: "外山 一名君" }))]);
    expect(joint?.jointSubmitters).toBe("田村 智子君外三名");
    expect(alone?.jointSubmitters).toBeUndefined();
  });

  it("出典の無い行は出さない", () => {
    expect(questionTitles([member("m_1", asked("221-sangiin-1", { sourceUrl: "" }))])).toEqual([]);
  });

  it("番号の形が違えば、院を推定せずにビルドを止める", () => {
    expect(() => questionTitles([member("m_1", asked("221-9"))])).toThrow("221-9");
  });
});
