import { describe, expect, it } from "vitest";
import type { Assembly } from "@seiji-kiroku/shared";
import disclosure from "../data/vote-disclosure.json";
import rollCallIndex from "../test-fixtures/assemblies/data/assemblies/pref-31/rollcalls/index.json";
import assembliesFixture from "../test-fixtures/assemblies/index.json";
import localMember from "../test-fixtures/assemblies/member-local.json";
import tottoriMember from "../test-fixtures/assemblies/member-local-tottori.json";
import type { LocalRollCallSubject, LocalVoteEntry, MemberDetail } from "./data-contract";
import { DISCLOSURE_STATUSES, disclosureFor, findAssembly, isDietAssemblyId, isLocalMember, joinVoteSubjects, localAssemblies, localVoteTone, VOTE_DISCLOSURE, type VoteDisclosureRow } from "./assemblies";
import { voteSubjectNote } from "./vote-subject";

const assemblies = assembliesFixture as Assembly[];

describe("isDietAssemblyId / isLocalMember", () => {
  it("diet- で始まる id は国会、それ以外は地方", () => {
    expect(isDietAssemblyId("diet-sangiin")).toBe(true);
    expect(isDietAssemblyId("diet-shugiin")).toBe(true);
    expect(isDietAssemblyId("pref-04")).toBe(false);
    expect(isDietAssemblyId("city-33100")).toBe(false);
  });
  it("assemblyId が無い（古いデータ）議員は国会議員", () => {
    expect(isLocalMember({ house: "sangiin" })).toBe(false);
    expect(isLocalMember({ house: "sangiin", assemblyId: "diet-sangiin" })).toBe(false);
    expect(isLocalMember(localMember as MemberDetail)).toBe(true);
  });
});

describe("findAssembly / localAssemblies", () => {
  it("id で議会を引く。無ければ undefined", () => {
    expect(findAssembly(assemblies, "pref-04")?.name).toBe("宮城県議会");
    expect(findAssembly(assemblies, "pref-99")).toBeUndefined();
  });
  it("localAssemblies は national 以外だけ", () => {
    expect(localAssemblies(assemblies).map((a) => a.id)).toEqual(["pref-04"]);
    expect(localAssemblies(undefined)).toEqual([]);
  });
});

describe("vote-disclosure.json（#128 の調査表から機械的に起こした公開状況）", () => {
  const rows = VOTE_DISCLOSURE.rows;
  it("47 都道府県 + 20 政令市 = 67 行、調査日と出典を持つ", () => {
    expect(rows).toHaveLength(67);
    expect(rows.filter((r) => r.kind === "prefectural")).toHaveLength(47);
    expect(rows.filter((r) => r.kind === "municipal")).toHaveLength(20);
    expect(VOTE_DISCLOSURE.surveyedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(VOTE_DISCLOSURE.source).toBe("docs/research/local-assemblies.md");
    expect(disclosure.rows).toHaveLength(67);
  });
  it("集計は調査の要約と一致する（都道府県 16/17/14/0、政令市 6/14/0/0）", () => {
    const count = (kind: VoteDisclosureRow["kind"], status: VoteDisclosureRow["status"]) => rows.filter((r) => r.kind === kind && r.status === status).length;
    // #710 で愛知が 総数のみ → 会派別 に動いた（会派別 16→17、総数のみ 15→14）。
    expect(DISCLOSURE_STATUSES.map((s) => count("prefectural", s))).toEqual([16, 17, 14, 0]);
    expect(DISCLOSURE_STATUSES.map((s) => count("municipal", s))).toEqual([6, 14, 0, 0]);
  });
  it("#670 で「不明」は 0 件になった（表の行を数えた数と一致する）", () => {
    // #128 は 7 件、#671 の後も 7 件残っていた。#670 で 7 件すべて確定させた。
    // 「不明が 0」は「全部わかった」ではない（総数のみ 2 県も会議録の全会期は見ていない。docs/research/local-assemblies.md）。
    expect(rows.filter((r) => r.status === "不明")).toHaveLength(0);
  });
  it("#670 で調べた 7 県は「到達できず」を名乗らず、4 値のどれかに確定している", () => {
    for (const id of ["pref-01", "pref-17", "pref-19", "pref-20", "pref-23", "pref-25", "pref-41"]) {
      const row = disclosureFor(id);
      expect(row, id).toBeDefined();
      expect(row!.status, id).not.toBe("不明");
      expect(row!.format, id).not.toBe("—");
      expect(row!.note, id).not.toMatch(/到達できず/);
    }
  });
  it("#670: 山梨・滋賀・佐賀は個人票（公開）、石川は会派別、北海道・長野・愛知は総数のみ", () => {
    expect(disclosureFor("pref-19")).toMatchObject({ label: "山梨", status: "公開" });
    expect(disclosureFor("pref-25")).toMatchObject({ label: "滋賀", status: "公開" });
    expect(disclosureFor("pref-41")).toMatchObject({ label: "佐賀", status: "公開" });
    expect(disclosureFor("pref-17")).toMatchObject({ label: "石川", status: "会派別" });
    expect(disclosureFor("pref-01")).toMatchObject({ label: "北海道", status: "総数のみ" });
    expect(disclosureFor("pref-20")).toMatchObject({ label: "長野", status: "総数のみ" });
    // 愛知は #710 で 会派別 に動いた（下の #710 の it を見よ）。
  });
  it("#688: 北海道・長野は、会議録まで見て、起立した議員の氏名も人数も無いことを書く", () => {
    for (const id of ["pref-01", "pref-20"]) {
      expect(disclosureFor(id), id).toMatchObject({ status: "総数のみ" });
      expect(disclosureFor(id)!.note, id).toMatch(/会議録.*「起立多数」.*氏名も人数も無い/);
    }
  });
  it("#710: 愛知は会派別。無所属は人数だけで、会議録は見られていないことを隠さない", () => {
    const row = disclosureFor("pref-23")!;
    expect(row.status).toBe("会派別");
    expect(row.note).toMatch(/○…賛成、×…反対/);
    expect(row.note).toMatch(/無所属は.*人数だけで、議員の氏名は無い/);
    expect(row.note).toMatch(/会議録は未確認/);
    expect(row.sourceUrl).toBe("https://www.pref.aichi.jp/site/gikai/teirei-rinji-nittei.html");
  });
  it("画面に出る欄に、作る人向けの言葉（Issue 番号・関数名・PDF の内部の話）が無い", () => {
    for (const r of rows) expect(`${r.format} ${r.statusNote ?? ""} ${r.note}`, r.label).not.toMatch(/#\d|文字層|アイテム|コード|抽出|showText|getTextContent|ToUnicode|robots|\bindex\b|\balt\b|\.html|\.pdf|\.asp|404|Shift_JIS|個票|`|→/);
  });
  it("#671: 熊本県は議員別の個人票（公開）、広島県・静岡市・北九州市は会派別（いずれも総数のみではない）", () => {
    expect(disclosureFor("pref-43")).toMatchObject({ label: "熊本", status: "公開" });
    expect(disclosureFor("pref-34")).toMatchObject({ label: "広島", status: "会派別" });
    expect(disclosureFor("city-22100")).toMatchObject({ label: "静岡市", status: "会派別" });
    expect(disclosureFor("city-40100")).toMatchObject({ label: "北九州市", status: "会派別" });
    expect(disclosureFor("pref-28")).toMatchObject({ label: "兵庫", status: "会派別" });
  });
  it("全行が https の出典 URL と一意の assemblyId を持ち、status は4値", () => {
    expect(new Set(rows.map((r) => r.assemblyId)).size).toBe(67);
    for (const r of rows) {
      expect(r.sourceUrl).toMatch(/^https:\/\//);
      expect(DISCLOSURE_STATUSES).toContain(r.status);
      expect(r.assemblyId).toMatch(/^(pref-\d{2}|city-\d{5})$/);
      expect(r.label.length).toBeGreaterThan(0);
    }
  });
  it("宮城は 公開・PDF、岡山市は 公開（起立採決のみ）", () => {
    expect(disclosureFor("pref-04")).toMatchObject({ label: "宮城", status: "公開", format: "PDF（一覧は HTML）" });
    expect(disclosureFor("city-33100")).toMatchObject({ label: "岡山市", status: "公開", statusNote: "起立採決のみ" });
    expect(disclosureFor("diet-sangiin")).toBeUndefined();
  });
});

describe("localVoteTone: 判の色は mapped がある値だけ。それ以外は中立", () => {
  it("mapped 賛成→yes、反対→no、投票なし→none", () => {
    expect(localVoteTone({ raw: "○", legend: "賛成", mapped: "賛成" })).toBe("yes");
    expect(localVoteTone({ raw: "×", legend: "反対", mapped: "反対" })).toBe("no");
    expect(localVoteTone({ raw: "欠", legend: "欠席", mapped: "投票なし" })).toBe("none");
  });
  it("mapped が無ければ raw が ○ でも中立（推定しない）", () => {
    expect(localVoteTone({ raw: "○", legend: "賛成" })).toBe("raw");
    expect(localVoteTone({ raw: "棄", legend: "棄権" })).toBe("raw");
  });
});

describe("voteSubjectNote（#204）: 請願・陳情の ○ を採択への賛成と読ませないための注記", () => {
  it("「委員長報告に対する賛否」は「「<委員長報告の原文>」とする委員長報告に対する賛否」", () => {
    expect(voteSubjectNote({ voteSubject: "委員長報告に対する賛否", committeeReport: "不採択" })).toBe("「不採択」とする委員長報告に対する賛否");
    expect(voteSubjectNote({ voteSubject: "委員長報告に対する賛否", committeeReport: "研究留保" })).toBe("「研究留保」とする委員長報告に対する賛否");
    expect(voteSubjectNote({ voteSubject: "委員長報告に対する賛否" })).toBe("委員長報告に対する賛否");
  });
  it("「議案に対する賛否」（議案そのものへの賛否＝既定の読み方）は注記しない", () => {
    expect(voteSubjectNote({ voteSubject: "議案に対する賛否" })).toBeNull();
    expect(voteSubjectNote({})).toBeNull();
  });
  it("付託先委員会の報告への賛否は、委員長報告とは書かない（島根）", () => {
    expect(voteSubjectNote({ voteSubject: "付託先委員会の報告に対する賛否", committeeReport: "不採択" })).toBe("「不採択」とする付託先委員会の報告に対する賛否");
  });
  it("知らない原文は言い換えずそのまま出す（推定しない）。委員長報告だけの行も落とさない", () => {
    expect(voteSubjectNote({ voteSubject: "修正案に対する賛否" })).toBe("修正案に対する賛否");
    expect(voteSubjectNote({ voteSubject: "修正案に対する賛否", committeeReport: "不採択" })).toBe("修正案に対する賛否 ・ 委員長報告：不採択");
    expect(voteSubjectNote({ committeeReport: "不採択" })).toBe("委員長報告：不採択");
  });
});

describe("joinVoteSubjects（#204）: rollcalls/index.json の voteSubject / committeeReport を rollCallId で timeline に結合する", () => {
  // フィクスチャは結合後の形なので、いったん外して結合前（members/{id}.json）の形に戻す
  const tottori = (tottoriMember as unknown as MemberDetail).timeline.map((e) => {
    const { voteSubject: _v, committeeReport: _c, ...rest } = e as LocalVoteEntry;
    return rest as LocalVoteEntry;
  });

  it("一致した行にだけ原文を写す。一致しない行はそのまま", () => {
    const joined = joinVoteSubjects(tottori, rollCallIndex as LocalRollCallSubject[]);
    const byId = new Map(joined.map((e) => [(e as LocalVoteEntry).rollCallId, e as LocalVoteEntry]));
    expect(byId.get("pref-31-2026-06-20260629-陳情-8年-11")).toMatchObject({ voteSubject: "委員長報告に対する賛否", committeeReport: "不採択" });
    expect(byId.get("pref-31-2026-06-20260629-知事提案-第10号")).toMatchObject({ voteSubject: "議案に対する賛否" });
    expect("committeeReport" in byId.get("pref-31-2026-06-20260629-知事提案-第10号")!).toBe(false);
  });
  it("index が null／空なら timeline をそのまま返す（宮城など rollcalls/index.json の無い議会）", () => {
    expect(joinVoteSubjects(tottori, null)).toEqual(tottori);
    expect(joinVoteSubjects(tottori, [])).toEqual(tottori);
  });
  it("徳島の請願にだけ、委員会審査結果を写し、○ が何への賛成かを書く", () => {
    const id = "pref-31-2026-06-20260629-陳情-8年-11";
    const noteFor = (kind: string, committeeResult: string) =>
      voteSubjectNote(joinVoteSubjects(tottori, [{ id, kind, committeeResult }]).find((e) => e.kind === "localVote" && e.rollCallId === id) as LocalVoteEntry);
    expect(noteFor("請願", "不採択")).toBe("「不採択」とする委員会審査結果に対する賛否");
    expect(noteFor("知事提出議案", "可決")).toBeNull();
  });
  it("滋賀の請願は、件名に書かれた委員長報告の中身を写す。請願の無い報告には付けない", () => {
    const id = "pref-31-2026-06-20260629-陳情-8年-11";
    const noteFor = (title: string) => voteSubjectNote(joinVoteSubjects(tottori, [{ id, title }]).find((e) => e.kind === "localVote" && e.rollCallId === id) as LocalVoteEntry);
    expect(noteFor("請願第12号を不採択とすべきものとする総務・企画・公室常任委員長報告")).toBe("「不採択」とする委員長報告に対する賛否");
    expect(noteFor("議第84号および議第97号を可決すべきもの、請願第８号を不採択すべきものとする各常任委員長報告")).toBe("「可決・不採択」とする委員長報告に対する賛否");
    expect(noteFor("議第158号を可決すべきものとする総務・企画・公室常任委員長報告")).toBeNull();
    expect(noteFor("請願第12号")).toBeNull();
  });
  it("継続審査の請願は、議決結果の原文から、何への賛否かが書かれていないことを議員の行にも写す。可決の議案には付けない", () => {
    const id = "pref-31-2026-06-20260629-陳情-8年-11";
    const noteFor = (result: string) => voteSubjectNote(joinVoteSubjects(tottori, [{ id, result }]).find((e) => e.kind === "localVote" && e.rollCallId === id) as LocalVoteEntry);
    expect(noteFor("継続審査")).toBe("「継続審査」とすることへの賛否か、件名の案件そのものへの賛否かは、元の記録に書かれていません");
    expect(noteFor("可決")).toBeNull();
  });
  it("表決方法は、凡例の原文で出す（「簡易」だけでは意味が読めない）", () => {
    const id = "pref-31-2026-06-20260629-陳情-8年-11";
    const [entry] = joinVoteSubjects(tottori.filter((e) => e.rollCallId === id), [{ id, method: { raw: "簡易", legend: "簡易表決(異議の有無を諮る)" } }]);
    expect(entry).toMatchObject({ method: "簡易表決(異議の有無を諮る)" });
  });
  it("localVote 以外の行（国会議員の timeline）は触らない", () => {
    const vote = { kind: "vote", date: "2026-01-01", rollCallId: "pref-31-2026-06-20260629-陳情-8年-11", title: "t", value: "賛成", sourceUrl: "https://example.com" } as unknown as MemberDetail["timeline"][number];
    expect(joinVoteSubjects([vote], rollCallIndex as LocalRollCallSubject[])).toEqual([vote]);
  });
});
