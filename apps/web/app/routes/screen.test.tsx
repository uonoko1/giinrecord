/** 画面の移動で読み込みに失敗したときの画面。通信の失敗と、本当に無いページを取り違えない。 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeptState } from "../lib/kept";
import routes from "../routes";
import Screen, { ErrorBoundary, meta } from "./screen";

const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const answered = (status: number) => () => Promise.reject(new Response("x", { status }));

function List() {
  const [query, setQuery] = useKeptState("query", "");
  return <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />;
}
const Drawn = () => {
  throw new TypeError("undefined is not an object");
};

/** 一覧を開いて言葉を打ち、別の画面へ進んだところ */
async function open(load: () => Promise<unknown>) {
  const loader = vi.fn(load).mockResolvedValueOnce({});
  const router = createMemoryRouter(
    [{ Component: Screen, ErrorBoundary, children: [{ path: "/list", loader, Component: List }, { path: "/other", element: <p>別の画面</p> }, { path: "/drawn", loader: async () => ({}), Component: Drawn }, { path: "/", element: <p>トップ</p> }] }],
    { initialEntries: ["/list"] },
  );
  render(<RouterProvider router={router} />);
  await userEvent.type(await screen.findByRole("searchbox"), "夫婦別姓");
  const go = (to: string | number) => act(() => (typeof to === "number" ? router.navigate(to) : router.navigate(to)));
  await go("/other");
  return { loader, go };
}
const again = () => screen.getByRole("button", { name: "もう一度読み込む" });

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

it("どのページも、この画面の下にある", () => {
  expect(routes).toHaveLength(1);
  expect(routes).toMatchObject([{ file: "routes/screen.tsx" }]);
});

describe.each([
  ["圏外", offline],
  ["サーバーが 503 を返す", answered(503)],
  ["記録でないものが届く", () => Promise.reject(new Error("Unable to decode turbo-stream response"))],
])("%s", (_, fail) => {
  it("日本語で知らせ、つながってから押すと、打った言葉の残った画面に戻る。「見つからない」とは言わない", async () => {
    const { loader, go } = await open(fail);
    await go(-1);
    expect(screen.getByRole("alert")).toHaveTextContent("ページを読み込めませんでした");
    expect(document.body).not.toHaveTextContent(/見つかりません|[A-Za-z]{4}/);
    expect(screen.getByRole("link", { name: "トップへ戻る" })).toHaveAttribute("href", "/");

    await userEvent.click(again());
    await vi.waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("まだ読み込めません"));

    loader.mockResolvedValue({});
    await userEvent.click(again());
    expect(await screen.findByRole("searchbox")).toHaveValue("夫婦別姓");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

it("読み直している間は、そう書く", async () => {
  const { loader, go } = await open(offline);
  await go(-1);
  loader.mockReturnValue(new Promise(() => {}));
  await userEvent.click(again());
  expect(await screen.findByRole("button", { name: "読み込んでいます…" })).toBeInTheDocument();
});

it("読み直しに失敗したあと、別の失敗した画面へ移ったら、押す前の状態に戻る", async () => {
  const { go } = await open(offline);
  await go(-1);
  await userEvent.click(again());
  await vi.waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("まだ読み込めません"));
  await go("/list");
  expect(screen.getByRole("alert")).toHaveTextContent("ページを読み込めませんでした");
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

describe("アドレスから直接開いた、無いページ", () => {
  const NO_RECORD = 'No result found for routeId "routes/member"';

  it("通信のせいにせず「見つかりません」と言う", async () => {
    const { go } = await open(() => Promise.reject(new Error(NO_RECORD)));
    await go(-1);
    expect(screen.getByRole("alert")).toHaveTextContent("ページが見つかりません");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("いま入っている React Router が、この文で知らせる（文が変わると「通信が途切れた」と出てしまう）", () => {
    const dist = join(import.meta.dirname, "../../node_modules/react-router/dist/production");
    const sources = readdirSync(dist).filter((f) => f.endsWith(".mjs")).map((f) => readFileSync(join(dist, f), "utf8"));
    expect(sources.some((s) => s.includes('`No result found for routeId "${routeId}"`'))).toBe(true);
  });
});

it("無いページ（404）は「見つかりません」と言い、読み直しを勧めない", async () => {
  const { go } = await open(answered(404));
  await go(-1);
  expect(screen.getByRole("alert")).toHaveTextContent("ページが見つかりません");
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("link", { name: "トップへ戻る" }));
  expect(await screen.findByText("トップ")).toBeInTheDocument();
});

it("届いた記録を描けなかったときは通信のせいにせず、プログラムごと読み直す", async () => {
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  const { go } = await open(offline);
  await go("/drawn");
  expect(screen.getByRole("alert")).toHaveTextContent("ページを表示できませんでした");
  await userEvent.click(again());
  expect(reload).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});

describe("meta", () => {
  const titleFor = (error?: unknown) => meta({ error } as Parameters<typeof meta>[0]);
  it("失敗していなければ何も出さず、失敗したら題名も日本語にする", () => {
    expect(titleFor()).toEqual([]);
    expect(titleFor(new TypeError("Failed to fetch"))).toContainEqual({ title: "ページを読み込めませんでした ・ 議員レコード" });
    expect(titleFor({ status: 404, statusText: "", internal: false, data: "" })).toContainEqual({ title: "ページが見つかりません ・ 議員レコード" });
  });
});
