import type { LocalRollCallSummary } from "@seiji-kiroku/shared";
import { describe, expect, it } from "vitest";
import { localTitles, localTitlesFile } from "./local-titles";

const row = (id: string, over: Partial<LocalRollCallSummary> = {}) =>
  ({ id, title: `件名 ${id}`, date: "2026-03-19", kind: "議案", number: "第1号", result: "可決", sourceUrl: "https://example.jp/a.pdf", ...over }) as LocalRollCallSummary;

const read = (...assemblies: [name: string, rollCalls: LocalRollCallSummary[]][]) => localTitles(localTitlesFile(assemblies.map(([name, rollCalls]) => ({ assembly: { id: `pref-${name}`, name }, rollCalls }))));

describe("地方議会の表決の件名", () => {
  it("議会をまたいで新しい順に並べ、どの議会の表決かを持つ", () => {
    const titles = read(["青森", [row("a", { date: "2024-01-01" }), row("b", { date: "2026-01-01" })]], ["高知", [row("c", { date: "2025-01-01" })]]);
    expect(titles.map(({ id, assembly, assemblyId }) => [id, assembly, assemblyId])).toEqual([["b", "青森", "pref-青森"], ["c", "高知", "pref-高知"], ["a", "青森", "pref-青森"]]);
  });

  it("出典の無い行は出さない", () => {
    expect(read(["青森", [row("a", { sourceUrl: "" }), row("b")]]).map((r) => r.id)).toEqual(["b"]);
  });

  it("委員長報告への賛否は、請願そのものへの賛否と読ませない注記を持つ", () => {
    const [report, plain] = read(["鳥取", [row("a", { voteSubject: "委員長報告に対する賛否", committeeReport: "不採択" }), row("b", { voteSubject: "議案に対する賛否" })]]);
    expect(report?.note).toBe("「不採択」とする委員長報告に対する賛否");
    expect(plain?.note).toBeUndefined();
  });

  it("徳島の請願も、委員会審査結果への賛否だという注記を持つ", () => {
    expect(read(["徳島", [row("a", { kind: "請願", committeeResult: "不採択" })]])[0]?.note).toBe("「不採択」とする委員会審査結果に対する賛否");
  });

  it("一次資料の結果の欄が空なら、そう書く", () => {
    expect(read(["島根", [row("a", { result: "", resultAbsent: true })]])[0]?.result).toBe("結果は一次資料に記載がありません");
  });
});
