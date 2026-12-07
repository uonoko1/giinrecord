import { test, describe } from "node:test";
import assert from "node:assert/strict";
import type { Bill, BillEntry, BillReferral, Member, TimelineEntry } from "@seiji-kiroku/shared";
import { buildDataset, type CarriedEntry } from "../src/aggregate.ts";
import type { MatchedBill } from "../src/match-bills.ts";

// S-01（#1377）: 議員の timeline の bill 行に、billId で引いた Bill.referral（data/bills）がそのまま載る。

const hMember = (id: string): Member => ({
  id, name: id, kana: "", house: "shugiin",
  terms: [{ house: "shugiin", group: "無所属", district: "東京1区", from: "", sessionFrom: 221 }],
  sourceUrl: "https://www.shugiin.go.jp/internet/itdb_annai.nsf/html/statics/syu/1giin.htm",
});
const sMember = (id: string): Member => ({
  id, name: id, kana: "", house: "sangiin",
  terms: [{ house: "sangiin", group: "無所属", district: "東京", from: "", sessionFrom: 221 }],
  sourceUrl: "https://www.sangiin.go.jp/japanese/joho1/kousei/giin/221/giin.htm",
});
const keika = (id: string) => `https://www.shugiin.go.jp/internet/itdb_gian.nsf/html/gian/keika/${id}.htm`;
const bill = (id: string, extra: Partial<Bill> = {}): Bill => ({
  id, session: 221, kind: "衆法", title: `議案 ${id}`, house: "shugiin",
  received: { shugiin: "2026-03-02" }, sourceUrl: keika(id), submitters: ["h_1"], ...extra,
});
const meisai = (billId: string) => `https://www.sangiin.go.jp/japanese/joho1/kousei/gian/221/meisai/m${billId.replace(/\D/g, "")}.htm`;
const sangiinBill = (billId: string): MatchedBill => ({
  memberId: "m_1", billId, date: "2026-04-01", title: `法案 ${billId}`, role: "提出者", sourceUrl: meisai(billId),
});

const COMMITTEE: BillReferral = { shugiin: { committee: "経済産業", date: "2026-07-23" }, sangiinPreliminary: { committee: "経済産業", date: "2026-07-24" } };
const OMITTED: BillReferral = { shugiin: { noteText: "審査省略" } };
const UNKNOWN: BillReferral = { sangiin: { unknownText: "数えていない値", date: "2026-05-01" } };

const bills: Bill[] = [
  bill("221-衆法-1", { referral: COMMITTEE }),
  bill("221-衆法-2", { referral: OMITTED }),
  bill("221-衆法-3", { referral: UNKNOWN }),
  bill("221-衆法-4"),
  // 参法: bill 行は参院 meisai から作るが、付託は衆院 経過ページ由来の Bill（data/bills）から billId で引く
  bill("221-参法-7", { kind: "参法", submitters: undefined, received: { sangiin: "2026-04-01" }, referral: { sangiin: { committee: "環境", date: "2026-04-10" } } }),
];

const rowsOf = (timeline: readonly TimelineEntry[]) =>
  new Map(timeline.filter((e): e is BillEntry => e.kind === "bill").map((e) => [e.billId, e]));

describe("timeline の bill 行に付託の記録（referral）を写す（S-01）", () => {
  const ds = buildDataset([hMember("h_1"), sMember("m_1")], [], new Map(), [], [sangiinBill("221-参法-7"), sangiinBill("221-参法-8")], bills);
  const h1 = rowsOf(ds.details.find((d) => d.id === "h_1")!.timeline);
  const m1 = rowsOf(ds.details.find((d) => d.id === "m_1")!.timeline);

  test("付託あり: 委員会名と日付が院・予備付託の欄ごとにそのまま載る", () => {
    assert.deepEqual(h1.get("221-衆法-1")!.referral, COMMITTEE);
  });

  test("審査省略: noteText のまま載り、committee にはならない", () => {
    assert.deepEqual(h1.get("221-衆法-2")!.referral, OMITTED);
  });

  test("不明: unknownText のまま載る（委員会名にしない・捨てない）", () => {
    assert.deepEqual(h1.get("221-衆法-3")!.referral, UNKNOWN);
  });

  test("欄なし: referral のキーごと付けない", () => {
    assert.equal("referral" in h1.get("221-衆法-4")!, false);
  });

  test("参法の bill 行も billId で Bill を引いて載る。Bill が無い参法には付けない", () => {
    assert.deepEqual(m1.get("221-参法-7")!.referral, { sangiin: { committee: "環境", date: "2026-04-10" } });
    assert.equal("referral" in m1.get("221-参法-8")!, false);
  });

  test("引き継いだ行も今の Bill から引き直す（前回の値を残さない・無ければ外す）", () => {
    const stale: BillReferral = { sangiin: { committee: "古い値", date: "2025-01-01" } };
    const carried = (billId: string): CarriedEntry => ({
      memberId: "m_1",
      entry: { kind: "bill", session: 221, date: "2026-04-01", billId, title: `法案 ${billId}`, role: "提出者", referral: stale, sourceUrl: meisai(billId) },
    });
    const out = buildDataset([hMember("h_1"), sMember("m_1")], [], new Map(), [], [], bills, [], [], [], [carried("221-参法-7"), carried("221-参法-9")]);
    const rows = rowsOf(out.details.find((d) => d.id === "m_1")!.timeline);
    assert.deepEqual(rows.get("221-参法-7")!.referral, { sangiin: { committee: "環境", date: "2026-04-10" } });
    assert.equal("referral" in rows.get("221-参法-9")!, false);
  });

  test("counts.bills は変わらない（referral は行を増やしも減らしもしない）", () => {
    assert.deepEqual(ds.index.map((m) => [m.id, m.counts.bills]), [["h_1", 4], ["m_1", 2]]);
  });
});
