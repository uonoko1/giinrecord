import { describe, expect, it } from "vitest";
import type { Bill } from "@seiji-kiroku/shared";
import { billOfRollCall, decisionOf, districtInSession, districtOn, groupsBySize, sessionsDesc, sortByDateDesc, unlistedGroups, votesByGroup } from "./rollcall";

describe("groupsBySize", () => {
  it("人数の多い順。同数は原文の順を保つ", () => {
    const groups = [
      { group: "A", size: 2, yes: 2, no: 0 },
      { group: "B", size: 5, yes: 5, no: 0 },
      { group: "C", size: 2, yes: 0, no: 2 },
    ];
    expect(groupsBySize(groups).map((g) => g.group)).toEqual(["B", "A", "C"]);
  });
  it("元の配列を変更しない", () => {
    const groups = [
      { group: "A", size: 1, yes: 1, no: 0 },
      { group: "B", size: 2, yes: 2, no: 0 },
    ];
    groupsBySize(groups);
    expect(groups.map((g) => g.group)).toEqual(["A", "B"]);
  });
});

describe("votesByGroup", () => {
  it("会派ごとに原文の順で束ねる", () => {
    const votes = [
      { memberId: "m1", nameText: "一", group: "A", value: "賛成" as const },
      { memberId: "m2", nameText: "二", group: "B", value: "反対" as const },
      { memberId: "m3", nameText: "三", group: "A", value: "投票なし" as const },
    ];
    const map = votesByGroup(votes);
    expect(map.get("A")?.map((v) => v.nameText)).toEqual(["一", "三"]);
    expect(map.get("B")?.map((v) => v.nameText)).toEqual(["二"]);
    expect(map.get("C")).toBeUndefined();
  });
});

describe("sortByDateDesc / sessionsDesc", () => {
  const rows = [
    { id: "b", session: 220, date: "2026-01-24" },
    { id: "a", session: 221, date: "2026-07-24" },
    { id: "c", session: 221, date: "2026-03-23" },
  ];
  it("日付降順", () => {
    expect(sortByDateDesc(rows).map((r) => r.id)).toEqual(["a", "c", "b"]);
  });
  it("同日は id 降順（新しい採決が上、ETL の byDateDesc と同じ）で安定する。入力の順に依存しない", () => {
    const sameDay = [
      { id: "221-0724-v007", session: 221, date: "2026-07-24" },
      { id: "221-0724-v006", session: 221, date: "2026-07-24" },
      { id: "221-0724-v010", session: 221, date: "2026-07-24" },
    ];
    const expected = ["221-0724-v010", "221-0724-v007", "221-0724-v006"];
    expect(sortByDateDesc(sameDay).map((r) => r.id)).toEqual(expected);
    expect(sortByDateDesc([...sameDay].reverse()).map((r) => r.id)).toEqual(expected);
  });
  it("回次は重複を除き新しい順", () => {
    expect(sessionsDesc(rows)).toEqual([221, 220]);
  });
});

describe("unlistedGroups: groups[] に無い会派の票を黙って落とさない", () => {
  const groups = [{ group: "A", size: 1, yes: 1, no: 0 }];
  it("票にだけ現れる会派を、票の登場順に重複なく返す", () => {
    const votes = [
      { memberId: "m1", nameText: "一", group: "A", value: "賛成" as const },
      { memberId: "m2", nameText: "二", group: "C", value: "反対" as const },
      { memberId: "m3", nameText: "三", group: "B", value: "投票なし" as const },
      { memberId: "m4", nameText: "四", group: "C", value: "賛成" as const },
    ];
    expect(unlistedGroups(groups, votes)).toEqual(["C", "B"]);
  });
  it("すべての票の会派が groups[] にあれば空", () => {
    expect(unlistedGroups(groups, [{ memberId: "m1", nameText: "一", group: "A", value: "賛成" }])).toEqual([]);
  });
});

describe("decisionOf", () => {
  it("人数の前の原文だけを返し、得票だけなら何も返さない", () => {
    expect(decisionOf("可決（賛成 145・反対 99）")).toBe("可決");
    expect(decisionOf("賛成 230・反対 10")).toBeUndefined();
  });
});

describe("billOfRollCall", () => {
  const bill = (id: string, sangiin: string, more: Partial<Bill> = {}): Bill => {
    const [session, kind, number] = id.split("-");
    return { id, session: Number(session), kind: kind as Bill["kind"], number: Number(number), title: "裁判所職員定員法の一部を改正する法律案", house: "shugiin", received: { sangiin }, result: { sangiin: "可決" }, sourceUrl: "", ...more };
  };
  const vote = { date: "2026-04-24", title: "日程第２　裁判所職員定員法の一部を改正する法律案（内閣提出、衆議院送付）", result: "可決（賛成 200・反対 40）" };

  it("毎年同じ件名で出る議案は、公布済みのものを除いて選ぶ", () => {
    const last = bill("217-閣法-14", "2025-03-18", { result: { sangiin: "可決", promulgated: "2025-04-18" } });
    expect(billOfRollCall(vote, [last, bill("221-閣法-19", "2026-04-16")])?.id).toBe("221-閣法-19");
    expect(billOfRollCall(vote, [last])).toBeUndefined();
  });
  it("公布の無い承認案件は、採決の前に参議院が受理したいちばん新しいもの", () => {
    expect(billOfRollCall(vote, [bill("217-承認-1", "2025-03-21"), bill("221-承認-1", "2026-03-13"), bill("222-承認-1", "2026-10-05")])?.id).toBe("221-承認-1");
  });
  it("提出者か参議院の結果が食い違う議案、参議院に来ていない議案は選ばない", () => {
    expect(billOfRollCall(vote, [bill("221-衆法-2", "2026-04-16")])).toBeUndefined();
    expect(billOfRollCall(vote, [bill("221-閣法-19", "2026-04-16", { result: { sangiin: "否決" } })])).toBeUndefined();
    expect(billOfRollCall(vote, [bill("221-閣法-19", "2026-04-16", { received: {} })])).toBeUndefined();
  });
  it("同じ日に受理した同じ件名の 2 件は、件名の番号で決め、番号が無ければ選ばない", () => {
    const two = [bill("217-衆法-9", "2025-03-04"), bill("217-衆法-10", "2025-03-04")];
    const title = "日程第２　裁判所職員定員法の一部を改正する法律案（衆議院提出第１０号）";
    expect(billOfRollCall({ ...vote, title }, two)?.id).toBe("217-衆法-10");
    expect(billOfRollCall({ ...vote, title: "裁判所職員定員法の一部を改正する法律案（衆議院提出）" }, two)).toBeUndefined();
  });
  it("議決の結果が分からない採決には、議案を付けない", () => {
    expect(billOfRollCall({ ...vote, result: "賛成 200・反対 40" }, [bill("221-閣法-19", "2026-04-16")])).toBeUndefined();
  });
});

// data/members の実物の形。2025 年 7 月の選挙で、選挙区から比例に移った人
const moved = [
  { district: "比例", to: "2031-07-28" },
  { district: "鳥取・島根", to: "2025-07-28" },
];

describe("districtInSession 衆議院の採決の回次の選挙区", () => {
  const terms = [{ district: "東京2", sessionFrom: 223 }, { district: "東京1", sessionFrom: 221, sessionTo: 222 }];
  it("その回次を覆う名簿の選挙区。覆う名簿が無い・割れているときは出さない", () => {
    expect([220, 221, 222, 223, 224].map((s) => districtInSession(s, terms))).toEqual([undefined, "東京1", "東京1", "東京2", undefined]);
    expect(districtInSession(222, [...terms, { district: "大阪1", sessionFrom: 222 }])).toBeUndefined();
  });
});

describe("districtOn 採決の日の選挙区", () => {
  it("選挙で選挙区が替わった人は、採決の日の任期の選挙区になる", () => {
    expect(districtOn("2025-06-20", moved)).toBe("鳥取・島根");
    expect(districtOn("2025-07-28", moved)).toBe("鳥取・島根");
    expect(districtOn("2025-07-29", moved)).toBe("比例");
    expect(districtOn("2026-12-23", moved)).toBe("比例");
  });
  it("会派だけが替わって行が分かれていても、選挙区は 1 つに決まる", () => {
    expect(districtOn("2026-12-23", [{ district: "東京", to: "2028-07-25" }, { district: "東京", to: "2028-07-25" }])).toBe("東京");
  });
  it("採決の日を含む任期が名簿に無ければ、別の任期の選挙区で埋めない", () => {
    expect(districtOn("2025-06-20", [{ district: "東京", to: "2031-07-28" }])).toBeUndefined();
    expect(districtOn("2025-08-01", [{ district: "東京", to: "2025-07-28" }])).toBeUndefined();
    expect(districtOn("2025-06-20", [{ district: "東京" }])).toBeUndefined();
  });
  it("同じ任期に選挙区が 2 つあれば、どちらとも決めない", () => {
    expect(districtOn("2026-12-23", [{ district: "大阪", to: "2028-07-25" }, { district: "比例", to: "2028-07-25" }])).toBeUndefined();
  });
});
