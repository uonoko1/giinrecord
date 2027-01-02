import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { LoaderFunctionArgs } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BillEntry, MemberDetail, StanceEntry, TimelineEntry } from "../lib/data-contract";
import { numbersOfSameTitle } from "../lib/bill-number";
import { alignTimelines } from "../lib/compare";
import fixture from "../test-fixtures/member-shugiin.json";
import { renderInRouter as render } from "../test-tools/render-in-router";
import { ComparePage } from "./compare";
import { loader, MemberPage } from "./member";

const TITLE = "刑事訴訟法の一部を改正する法律案";
const source = (id: string) => ({ session: Number(id.split("-")[0]), date: "2026-05-15", billId: id, title: TITLE, sourceUrl: `https://www.shugiin.go.jp/${encodeURIComponent(id)}` });
const stance = (id: string, value: StanceEntry["stance"], over: Partial<StanceEntry> = {}): StanceEntry => ({ kind: "stance", estimated: true, group: "日本共産党", stance: value, stanceText: "多数", status: "成立", ...source(id), ...over });
const bill = (id: string, over: Partial<BillEntry> = {}): BillEntry => ({ kind: "bill", role: "賛成者", submitterText: "西村 智奈美君外三名", status: "衆議院で閉会中審査", ...source(id), ...over });

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "same-title-"));
  vi.stubEnv("SEIJI_DATA_DIR", dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true });
});

const withTimeline = (timeline: TimelineEntry[]) => ({ ...fixture, timeline }) as MemberDetail;

/** 議員のファイルと議案のファイルを置き、ビルドと同じ loader を通して描く。 */
async function open(timeline: TimelineEntry[], results: Record<string, string> = {}) {
  await mkdir(path.join(dir, "members"));
  await mkdir(path.join(dir, "bills", "221"), { recursive: true });
  await writeFile(path.join(dir, "members", `${fixture.id}.json`), JSON.stringify(withTimeline(timeline)));
  for (const [id, shugiin] of Object.entries(results)) await writeFile(path.join(dir, "bills", "221", `${id}.json`), JSON.stringify({ id, result: { shugiin } }));
  const { detail } = await loader({ params: { id: fixture.id } } as unknown as LoaderFunctionArgs);
  render(<MemberPage detail={detail} meta={null} />);
}
const rows = () => [...document.querySelectorAll(".member-row")].map((r) => r.textContent ?? "");

describe("同じ件名の別の議案", () => {
  it("会派の態度に並ぶと、種別と番号で、どちらがどの議案か分かる", async () => {
    await open([stance("221-閣法-61", "賛成"), stance("221-衆法-9", "反対")]);
    expect(rows()[0]).toMatch(/^賛成.*閣法（内閣提出法律案） 第61号 ・ 日本共産党が賛成会派/);
    expect(rows()[1]).toMatch(/^反対.*衆法（衆議院議員提出法律案） 第9号 ・ 日本共産党が反対会派/);
  });

  it("本人が名前を載せた行にも同じ番号が出て、会派の態度の行と結び付けられる", async () => {
    await open([bill("221-衆法-9"), stance("221-閣法-61", "反対"), stance("221-衆法-9", "賛成")]);
    expect(rows().filter((r) => r.includes("衆法（衆議院議員提出法律案） 第9号"))).toHaveLength(2);
  });

  it("会派の態度と、別の議案の提出が 1 件ずつでも、番号が出る", async () => {
    await open([bill("221-衆法-9"), stance("221-閣法-61", "反対")]);
    expect(rows()[0]).toContain("衆法（衆議院議員提出法律案） 第9号");
    expect(rows()[1]).toContain("閣法（内閣提出法律案） 第61号");
  });

  it("同じ議案の 2 行、件名の違う議案、提出者で見分けられる議案には出さない", async () => {
    await open([bill("221-衆法-9"), stance("221-衆法-9", "賛成"), stance("221-閣法-3", "賛成", { title: "所得税法等の一部を改正する法律案" }), bill("221-衆法-35", { title: "公職選挙法の一部を改正する法律案" }), bill("221-衆法-36", { title: "公職選挙法の一部を改正する法律案", submitterText: "森 ようすけ君外二名" })]);
    expect(rows()).toHaveLength(5);
    expect(rows().join()).not.toMatch(/第[0-9]+号/);
  });

  it("番号は国会ごとに付け直されるので、別の国会の議案と並ぶときは国会の回も書く。番号の無い種別は種別だけ", () => {
    const at = (billId: string, title = TITLE) => ({ billId, title });
    expect([...numbersOfSameTitle([at("221-閣法-24"), at("217-閣法-24"), at("221-承諾-1DE204E", "予備費"), at("221-承諾-1DE203A", "予備費")]).values()]).toEqual([
      "第221回国会 閣法（内閣提出法律案） 第24号",
      "第217回国会 閣法（内閣提出法律案） 第24号",
      "承諾",
      "承諾",
    ]);
  });

  it("比較の画面でも、並んだときだけ番号が出る", async () => {
    const member = (id: string): MemberDetail => ({ ...withTimeline([stance("221-閣法-61", "賛成"), stance("221-衆法-9", "反対"), stance("221-閣法-3", "賛成", { title: "所得税法等の一部を改正する法律案" })]), id });
    const members = [member("h_1"), member("h_2")];
    // 同じ日の行の順は実行環境の言語で変わるので、順ではなく議案との対応を見る
    expect(Object.fromEntries(alignTimelines(members).estimated.map((r) => [r.id, r.numberText]))).toEqual({
      "221-衆法-9": "衆法（衆議院議員提出法律案） 第9号",
      "221-閣法-61": "閣法（内閣提出法律案） 第61号",
      "221-閣法-3": undefined,
    });
    render(<ComparePage ids={["h_1", "h_2"]} load={async (id) => member(id)} meta={null} />);
    const table = await screen.findByRole("table", { name: "会派の態度（推定）" });
    expect(within(table).getByRole("row", { name: /衆法（衆議院議員提出法律案） 第9号/ })).toHaveTextContent("反対");
    expect(within(table).getByRole("row", { name: /閣法（内閣提出法律案） 第61号/ })).toHaveTextContent("賛成");
  });
});

describe("審議状況「本院議了」", () => {
  it("衆議院の審議結果を、時系列と表の両方で横に出す", async () => {
    await open([bill("221-衆法-9", { status: "本院議了" }), stance("221-衆法-9", "賛成", { status: "本院議了" })], { "221-衆法-9": "否決" });
    for (const row of rows()) expect(row).toContain("本院議了（衆議院 否決）");
    await userEvent.click(screen.getByRole("tab", { name: /^提出・賛同法案/ }));
    expect(screen.getByRole("cell", { name: "本院議了（衆議院 否決）" })).toBeInTheDocument();
    // スマホ幅では審議状況の列を隠し、件名の下のこの行だけが見える
    expect(document.querySelector(".member-fold")).toHaveTextContent("本院議了（衆議院 否決）");
  });

  it("結果の分かる審議状況には足さず、審議結果の無い議案は原文のままにする", async () => {
    await open([bill("221-衆法-9", { status: "本院議了" }), stance("221-閣法-3", "賛成", { title: "所得税法等の一部を改正する法律案" })], { "221-閣法-3": "可決" });
    expect(rows().join()).toContain("本院議了 ・");
    expect(rows().join()).not.toContain("（衆議院 ");
  });
});
