import type { Bill } from "@seiji-kiroku/shared";
import { describe, expect, it } from "vitest";
import type { RollCallSummary } from "./data-contract";
import { defaultDataDir, readBills, readRollCallIndex } from "./data-files";
import { decidedInSangiin, unrecordedBills } from "./unrecorded-bills";

const bill = (over: Partial<Bill>): Bill =>
  ({ id: "221-閣法-1", session: 221, house: "shugiin", kind: "閣法", number: 1, title: "甲法案", status: "成立", received: { sangiin: "2026-06-01" }, result: { shugiin: "可決", sangiin: "可決" }, sourceUrl: "https://www.shugiin.go.jp/1", ...over }) as Bill;
const rollCall = (over: Partial<RollCallSummary>): RollCallSummary =>
  ({ id: "221-0610-v001", session: 221, date: "2026-06-10", title: "日程第１　甲法案（内閣提出、衆議院送付）", result: "可決（賛成 1・反対 0）", totals: { yes: 1, no: 0, total: 1 }, sourceUrl: "https://www.sangiin.go.jp/1", ...over }) as RollCallSummary;

describe("unrecordedBills", () => {
  it("採決のページがある議案は出さず、起立採決だった議案と採決に至らなかった議案をこの順に出す", () => {
    const standing = bill({ id: "213-衆法-13", session: 213, kind: "衆法", number: 13, title: "乙法案", shugiinGroupStance: { stanceText: "多数", yes: [], no: [] }, sourceUrl: "https://www.shugiin.go.jp/2" });
    const pending = bill({ id: "221-衆法-2", kind: "衆法", number: 2, title: "丙法案", status: "未了", received: {}, result: undefined, sourceUrl: "https://www.shugiin.go.jp/3" });
    expect(unrecordedBills([bill({}), pending, standing], [rollCall({})])).toEqual([
      { title: "乙法案", session: 213, kind: "衆法", number: 13, shugiin: "可決", sangiin: "可決", status: "成立", groupStance: true, sourceUrl: "https://www.shugiin.go.jp/2" },
      { title: "丙法案", session: 221, kind: "衆法", number: 2, status: "未了", sourceUrl: "https://www.shugiin.go.jp/3" },
    ]);
  });

  it("件名に議決のしかたが続く採決（修正議決）の議案も、票が無いとは言わない", () => {
    const budget = bill({ id: "217-予算-1", kind: "予算", title: "令和七年度一般会計予算", result: { sangiin: "修正" } });
    expect(unrecordedBills([budget], [rollCall({ title: "令和七年度一般会計予算「委員長報告のとおり修正議決すること」", result: "修正（賛成 1・反対 0）" })])).toEqual([]);
  });

  it("同じ件名でも、衆議院で否決された別の議案は出す", () => {
    const rejected = bill({ id: "221-衆法-9", kind: "衆法", number: 9, status: "本院議了", received: {}, result: { shugiin: "否決" } });
    expect(unrecordedBills([bill({}), rejected], [rollCall({ title: "甲法案" })])).toHaveLength(1);
  });

  it("衆議院の記名投票があっても、参議院で起立採決だった議案は出す", () => {
    const shugiin = rollCall({ id: "221-0313-h001", house: "shugiin", title: "甲法案" });
    expect(unrecordedBills([bill({})], [shugiin])).toHaveLength(1);
  });

  it("決算は照合できないので出さない", () => {
    expect(unrecordedBills([bill({ kind: "その他", title: "令和六年度決算" })], [])).toEqual([]);
  });

  it("実データ: 全部が押しボタン投票だった第217回と第219回に、参議院で議決されたのに票が無い議案は無い", async () => {
    const dir = defaultDataDir();
    const bills = unrecordedBills(await readBills(dir), await readRollCallIndex(dir));
    expect(bills.length).toBeGreaterThan(1000);
    expect(bills.filter((b) => [217, 219].includes(b.session) && decidedInSangiin(b))).toEqual([]);
    expect(bills.filter((b) => b.title === "政治資金規正法の一部を改正する法律案" && b.sangiin === "可決").map((b) => b.session).sort()).toEqual([213, 216]);
  });
});
