import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { matchesTitle, TitleSearch } from "./TitleSearch";

describe("matchesTitle", () => {
  const title = "令和８年度三重県一般会計予算";

  it("語の一部で一致し、全角と半角、かなとカナの違いは無視する", () => {
    expect(matchesTitle(title, "令和8年")).toBe(true);
    expect(matchesTitle("こども条例", "コドモ")).toBe(true);
    expect(matchesTitle(title, "決算")).toBe(false);
  });

  it("空白で区切った語は、すべて含む案件だけに一致する", () => {
    expect(matchesTitle(title, "予算　三重県")).toBe(true);
    expect(matchesTitle(title, "予算 奈良県")).toBe(false);
  });

  it("空白だけの入力は絞り込まない", () => {
    expect(matchesTitle(title, " 　")).toBe(true);
  });
});

describe("TitleSearch", () => {
  function Harness({ shown }: { shown: number }) {
    const [query, setQuery] = useState("");
    return <TitleSearch label="議案名" placeholder="例：請願" scope="鳥取県議会の表決" query={query} onQuery={setQuery} shown={shown} total={1234} />;
  }

  it("入力するまで結果の文は空で、入力すると件数を読み上げる", async () => {
    render(<Harness shown={12} />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    await userEvent.type(screen.getByRole("searchbox", { name: "議案名" }), "予算");
    expect(screen.getByRole("status")).toHaveTextContent("「予算」に一致 12 件（鳥取県議会の表決 1,234 件のうち）");
  });

  it("0 件のときは、どの範囲の何に無いのかを書く", async () => {
    render(<Harness shown={0} />);
    await userEvent.type(screen.getByRole("searchbox", { name: "議案名" }), "存在しない");
    expect(screen.getByRole("status")).toHaveTextContent("鳥取県議会の表決 1,234 件に、議案名が「存在しない」に一致するものはありません。");
  });
});
