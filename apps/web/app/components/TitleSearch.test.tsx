import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { TitleSearch } from "./TitleSearch";

describe("TitleSearch", () => {
  function Harness({ shown, split = false }: { shown: number; split?: boolean }) {
    const [query, setQuery] = useState("");
    return <TitleSearch label="議案名" placeholder="例：請願" scope="鳥取県議会の表決" query={query} onQuery={setQuery} shown={shown} split={split} total={1234} />;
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

  it("入力をそのまま含むものが無く、区切った語で見つけたときは、そう書く", async () => {
    render(<Harness shown={2} split />);
    await userEvent.type(screen.getByRole("searchbox", { name: "議案名" }), "条例改正");
    expect(screen.getByRole("status")).toHaveTextContent("「条例改正」と続けて書いた議案名はありません。語に区切ると一致 2 件（鳥取県議会の表決 1,234 件のうち）");
  });
});
