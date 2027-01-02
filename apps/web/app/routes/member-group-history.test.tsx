import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { MemberDetail } from "../lib/data-contract";
import localMember from "../test-fixtures/assemblies/member-local.json";
import shugiin from "../test-fixtures/member-shugiin.json";
import sangiin from "../test-fixtures/member.json";
import meta from "../test-fixtures/meta";
import { MemberPage } from "./member";
import { renderInRouter as render } from "../test-tools/render-in-router";

const open = (detail: unknown, over: Partial<MemberDetail> = {}) => render(<MemberPage detail={{ ...(detail as MemberDetail), ...over }} meta={meta} />);
const moved = [{ from: "甲会派", to: "乙会派", lastSeen: "2026-11-18", firstSeen: "2026-12-28" }];

describe("議員ページの会派の記録", () => {
  it("表紙のリンクから、いつどの会派だったかの欄へ行ける", () => {
    open(shugiin, { groupChanges: moved });
    const section = document.querySelector(screen.getByRole("link", { name: "前の会派" }).getAttribute("href")!)!;
    expect(section).toHaveTextContent("2026.12.28 の時点乙会派2026.11.18 の時点甲会派");
    expect(section).toHaveTextContent("変わった日そのものは公表されていません");
  });

  it("参議院では、名前だけが変わった場合もあると書く", () => {
    const [term] = (sangiin as unknown as MemberDetail).terms;
    open(sangiin, { terms: [{ ...term!, group: "乙", sessionFrom: 222, sessionTo: 222 }, { ...term!, group: "甲", sessionFrom: 221, sessionTo: 221 }] });
    expect(screen.getByRole("heading", { name: "会派の記録" }).closest("section")).toHaveTextContent("会派の名前だけが変わった場合もあります");
  });

  it.each([["会派が変わっていない議員", shugiin], ["県議会の議員", localMember], ["会派の欄が 2 つある県議会の議員", { ...localMember, terms: ["甲", "乙"].map((group) => ({ ...localMember.terms[0], group })) }]])("%sには出さない", (_, detail) => {
    open(detail);
    expect(screen.queryByRole("link", { name: "前の会派" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "会派の記録" })).not.toBeInTheDocument();
  });
});
