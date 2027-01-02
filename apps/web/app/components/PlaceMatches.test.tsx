import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemberSummary } from "../lib/data-contract";
import Members from "../routes/members";
import { dataset } from "../test-fixtures/dataset";
import { places, readings } from "../test-fixtures/places";
import { type PlacesLoader, type ReadingsLoader, fetchPlaces, fetchReadings } from "./PlaceMatches";

const person = (id: string, name: string, assemblyId: string, district: string, current = true) =>
  ({ id, name, kana: "", house: assemblyId === "diet-shugiin" ? "shugiin" : "sangiin", assemblyId, district, group: "会派A", current, counts: { rollcalls: 0, bills: 0, speeches: 0, questions: 0 } }) as MemberSummary;
const roster = [
  person("m_1", "参院 一", "diet-sangiin", "東京"),
  person("h_5", "衆院 五", "diet-shugiin", "東京5"),
  person("h_6", "衆院 六", "diet-shugiin", "東京6"),
  person("h_old", "衆院 元", "diet-shugiin", "東京5", false),
  person("h_2", "衆院 二", "diet-shugiin", "東京2"),
  person("h_k", "大田 太郎", "diet-shugiin", "神奈川1"),
  { ...person("h_f", "藤川 志郎", "diet-shugiin", "神奈川1"), kana: "ふじかわ しろう" },
];

function renderMembers(loadPlaces: PlacesLoader = async () => places, loadReadings: ReadingsLoader = async () => readings) {
  render(
    <MemoryRouter initialEntries={["/members"]}>
      <Members data={dataset} members={roster} loadPlaces={loadPlaces} loadReadings={loadReadings} />
    </MemoryRouter>,
  );
  return userEvent.setup();
}
const box = () => screen.getByRole("searchbox", { name: /市区町村名/ });
const area = () => screen.findByRole("region", { name: "市区町村名の一致" });
/** 開いた 1 か所の結果。部品は後から読み込まれる */
const opened = async (name: string) => {
  await screen.findByRole("heading", { name: `${name}の選挙区` });
  return area();
};
const status = () => screen.getByRole("status");

describe("議員一覧に市区町村名を入れたとき", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("1 か所に決まれば、選挙区の現職を出す。複数の小選挙区に分かれる区は、候補を全部と区割りの資料を出す", async () => {
    const user = renderMembers();
    await user.type(box(), "世田谷区");
    const result = await opened("東京都世田谷区");
    expect(box()).toHaveFocus();
    expect(within(result).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["参院 一会派A", "衆院 五会派A", "衆院 六会派A"]);
    expect(result).toHaveTextContent("世田谷区は、町名によって衆議院の小選挙区が違います。市区町村名や郵便番号からは 1 つに決められない");
    expect(within(result).getByRole("link", { name: "東京都の小選挙区の区域（総務省）" })).toBeInTheDocument();
    expect(within(result).queryByRole("link", { name: "トップの郵便番号の欄" })).not.toBeInTheDocument();
    expect(result).toHaveTextContent("東京都議会は、このサイトに収録していません");
    expect(screen.getByText("氏名の一致 0 名")).toBeInTheDocument();
    expect(status()).toHaveTextContent("氏名の一致 0 名 市区町村：東京都世田谷区");
  });

  it("同じ名前が複数あれば、どれかを選ばずに並べ、押した所だけを開く", async () => {
    const user = renderMembers();
    await user.type(box(), "中央区");
    const result = await area();
    const buttons = within(result).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["北海道札幌市中央区（衆院 北海道1）", "東京都中央区（衆院 東京2）"]);
    expect(result).toHaveTextContent("「中央区」に当てはまる市区町村は 2 か所あります");
    expect(within(result).queryByRole("heading")).not.toBeInTheDocument();
    await user.click(buttons[1]!);
    expect(buttons[1]).toHaveAttribute("aria-expanded", "true");
    await opened("東京都中央区");
    expect(within(result).getByRole("heading")).toHaveFocus();
    expect(within(result).getByRole("link", { name: "衆院 二" })).toHaveAttribute("href", "/members/h_2");
    await user.click(buttons[1]!);
    expect(within(result).queryByRole("heading")).not.toBeInTheDocument();
  });

  it("町名と番地まで書いた住所でも、先頭の市区町村の現職を出す。町名からは小選挙区を決めない", async () => {
    const user = renderMembers();
    await user.type(box(), "東京都世田谷区上野毛1-2-3");
    const result = await opened("東京都世田谷区");
    expect(within(result).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["参院 一会派A", "衆院 五会派A", "衆院 六会派A"]);
    expect(result).toHaveTextContent("町名によって衆議院の小選挙区が違います");
  });

  it("政令市の名前なら、選挙区ごとに入る区を書く", async () => {
    const user = renderMembers();
    await user.type(box(), "横浜市");
    const result = await opened("神奈川県横浜市");
    expect(result).toHaveTextContent("神奈川1鶴見区大田 太郎");
    expect(result).toHaveTextContent("神奈川8青葉区の一部");
    expect(result).toHaveTextContent("衆議院の小選挙区は、区ごとに違います");
  });

  it("同じ字の姓の人がいれば、氏名の一覧はそのまま、市区町村はボタンで添える", async () => {
    const user = renderMembers();
    await user.type(box(), "大田");
    const button = within(await area()).getByRole("button", { name: "島根県大田市（衆院 島根1）" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("1 名")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "大田 太郎" })).toBeInTheDocument();
  });

  it("選挙区へ進むと、入れた語が消えてその選挙区の一覧になり、見出しへ移る", async () => {
    const user = renderMembers();
    await user.type(box(), "世田谷区");
    await user.click(within(await opened("東京都世田谷区")).getByRole("link", { name: "東京5" }));
    expect(box()).toHaveValue("");
    expect(screen.getByText("1 名")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "衆院 五" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("対応表は、市区町村名かもしれない語が入るまで取りに行かず、取りに行くのは 1 度だけ", async () => {
    const load = vi.fn(async () => places);
    const user = renderMembers(load);
    await user.type(box(), "世");
    expect(load).not.toHaveBeenCalled();
    await user.type(box(), "田谷区");
    await area();
    await user.clear(box());
    await user.type(box(), "中央区");
    await area();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("かな・ローマ字の市区町村名でも、選挙区の現職を出す", async () => {
    const user = renderMembers();
    for (const query of ["せたがやく", "setagaya"]) {
      await user.clear(box());
      await user.type(box(), query);
      const result = await opened("東京都世田谷区");
      expect(within(result).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["参院 一会派A", "衆院 五会派A", "衆院 六会派A"]);
    }
  });

  it("読みの表は、氏名が見つかるかなや漢字では取りに行かない", async () => {
    const loadReadings = vi.fn(async () => readings);
    const user = renderMembers(undefined, loadReadings);
    for (const query of ["ふじかわ", "藤川", "世田谷区", "fujikawa"]) {
      await user.clear(box());
      await user.click(box());
      await user.paste(query);
      expect(screen.getByRole("link", { name: query === "世田谷区" ? "衆院 五" : /藤川/ })).toBeInTheDocument();
    }
    expect(loadReadings).not.toHaveBeenCalled();
    await user.clear(box());
    await user.type(box(), "せたがや");
    await opened("東京都世田谷区");
    await user.type(box(), "く");
    await opened("東京都世田谷区");
    expect(loadReadings).toHaveBeenCalledTimes(1);
  });

  it("かなの市区町村名が氏名にも当たれば、氏名の一覧はそのまま、市区町村はボタンで添える", async () => {
    const user = renderMembers();
    await user.type(box(), "ふじかわし");
    expect(within(await area()).getByRole("button", { name: "愛知県藤川市（衆院 愛知5）" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("1 名")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /藤川 志郎/ })).toBeInTheDocument();
  });

  it("読みの表だけが読めなければ、確かめられていないと言い、押すとそれだけを読み直す", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<!DOCTYPE html>", { headers: { "content-type": "text/html" } })));
    const load = vi.fn(async () => places);
    const loadReadings = vi.fn<ReadingsLoader>().mockImplementationOnce(fetchReadings).mockResolvedValue(readings);
    const user = renderMembers(load, loadReadings);
    await user.click(box());
    await user.paste("せたがやく");
    expect(await screen.findByText(/対応表を読み込めませんでした/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "もう一度読み込む" }));
    expect(await opened("東京都世田谷区")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("読み込みの途中は、0 名とだけ言わない", async () => {
    const user = renderMembers(() => new Promise(() => {}));
    await user.type(box(), "世田谷区");
    expect(screen.getByText("「世田谷区」が市区町村名かどうかを確かめています…")).toBeInTheDocument();
    expect(status()).toHaveTextContent("氏名の一致 0 名 市区町村名かどうかを確かめています");
    expect(screen.queryByText("0 名")).not.toBeInTheDocument();
  });

  it("読み込めなければそう言い、押すと読み直す", async () => {
    const load = vi.fn<PlacesLoader>().mockRejectedValueOnce(new Error("HTTP 500")).mockResolvedValue(places);
    const user = renderMembers(load);
    await user.type(box(), "世田谷区");
    expect(await screen.findByText(/対応表を読み込めませんでした/)).toBeInTheDocument();
    expect(screen.queryByText("0 名")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "もう一度読み込む" }));
    expect(await opened("東京都世田谷区")).toBeInTheDocument();
  });

  it("対応表が無い応答（トップの HTML が返る）も、読み込めなかったとして扱う", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<!DOCTYPE html>", { headers: { "content-type": "text/html" } })));
    const user = renderMembers(fetchPlaces);
    await user.type(box(), "世田谷区");
    await waitFor(() => expect(screen.getByText(/対応表を読み込めませんでした/)).toBeInTheDocument());
  });
});
