import { startTransition, useEffect, useState } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EarlyActions } from "../components/EarlyActions";
import { earlyActionsInit } from "./early-actions";

/** サイトの画面と同じ形: 制御された欄と、マウント後に URL の値を state へ写す effect。 */
function Screen({ queried }: { queried: string }) {
  const [text, setText] = useState("");
  const [scope, setScope] = useState({ house: "", group: "" });
  const [former, setFormer] = useState(false);
  const [presses, setPresses] = useState<string[]>([]);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => setScope({ house: queried, group: "" }), [queried]);
  const choice = (name: "house" | "group") => (
    <select aria-label={name} value={scope[name]} onChange={(e) => setScope({ ...scope, [name]: e.target.value })}>
      <option value="">すべて</option>
      <option value="a">a</option>
      <option value="b">b</option>
    </select>
  );
  return (
    <>
      <input type="search" value={text} onChange={(e) => setText(e.target.value)} />
      {choice("house")}
      {choice("group")}
      <input type="checkbox" checked={former} onChange={(e) => setFormer(e.target.checked)} />
      {["p", "q"].map((name) => (
        <button key={name} type="button" onClick={() => setPresses([...presses, name])}>
          <span>{name}</span>
        </button>
      ))}
      <output data-mounted={mounted}>{JSON.stringify({ text, ...scope, former, presses })}</output>
      <EarlyActions />
    </>
  );
}

// act() は描画をまとめて進め、ブラウザと順番が変わる。順番がこの仕組みの要なので使わない。
const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const actEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
beforeAll(() => void (env.IS_REACT_ACT_ENVIRONMENT = false));
afterAll(() => void (env.IS_REACT_ACT_ENVIRONMENT = actEnvironment));

let box: HTMLElement;
let root: Root | undefined;

beforeEach(() => {
  box = document.body.appendChild(document.createElement("div"));
  box.innerHTML = renderToString(<Screen queried="" />);
  new Function(earlyActionsInit)();
});

afterEach(() => {
  vi.restoreAllMocks();
  root?.unmount();
  root = undefined;
  box.remove();
});

const settled = async () => {
  await vi.waitFor(() => expect(find("output").dataset.mounted).toBe("true"));
  await new Promise((resolve) => setTimeout(resolve, 50));
};
const ready = (queried = "") => {
  root = hydrateRoot(box, <Screen queried={queried} />);
  return settled();
};
const find = <T extends HTMLElement>(selector: string) => box.querySelector<T>(selector)!;
const shown = () => JSON.parse(find("output").textContent ?? "");
const choose = (name: string, value: string) => {
  const el = find<HTMLSelectElement>(`select[aria-label=${name}]`);
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
};
const NOTHING = { text: "", house: "", group: "", former: false, presses: [] };

describe("準備が終わる前の操作", () => {
  it("何も触らなければ、何も変わらない", async () => {
    await ready();
    expect(shown()).toEqual(NOTHING);
  });

  it("打った文字が反映され、欄の値は書き直されない（カーソルと変換中の文字が残る）", async () => {
    const el = find<HTMLInputElement>("input[type=search]");
    el.value = "予算案";
    el.setSelectionRange(1, 1);
    const write = vi.spyOn(HTMLInputElement.prototype, "value", "set");
    await ready("a");
    expect(shown()).toEqual({ ...NOTHING, text: "予算案", house: "a" });
    expect(write.mock.contexts).not.toContain(el);
    expect(el.selectionStart).toBe(1);
  });

  it("選んだものが全部反映され、URL から復元した値を消さない", async () => {
    choose("group", "b");
    find("input[type=checkbox]").click();
    await ready("a");
    expect(shown()).toEqual({ ...NOTHING, house: "a", group: "b", former: true });
    expect(find<HTMLSelectElement>("select[aria-label=group]").value).toBe("b");
  });

  it("押したボタンは、何度押しても 1 回ずつ、最後に押した順に効く", async () => {
    for (const i of [0, 1, 0, 0]) box.querySelectorAll<HTMLElement>("button span")[i].click();
    await ready();
    expect(shown().presses).toEqual(["q", "p"]);
  });

  it("ブラウザが復元しただけの選択は、画面の内容に合わせて戻す", async () => {
    find<HTMLSelectElement>("select[aria-label=house]").value = "b";
    find<HTMLInputElement>("input[type=checkbox]").checked = true;
    await ready();
    expect(shown()).toEqual(NOTHING);
    expect(find<HTMLSelectElement>("select[aria-label=house]").value).toBe("");
    expect(find<HTMLInputElement>("input[type=checkbox]").checked).toBe(false);
  });

  it("準備の途中の操作は React が受け取るので、二重に効かない", async () => {
    startTransition(() => void (root = hydrateRoot(box, <Screen queried="" />)));
    find("button").click();
    await settled();
    expect(shown().presses).toEqual(["p"]);
  });

  it("準備が終わったあとの操作は、二重に効かない", async () => {
    await ready();
    find("button").click();
    await vi.waitFor(() => expect(shown().presses).toEqual(["p"]));
  });
});
