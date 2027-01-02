import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toLocalRollCalls } from "../src/sources/local/gunma/rollcalls.ts";
import { parseRoster } from "../src/sources/local/gunma/roster.ts";
import type { SessionLink } from "../src/sources/local/gunma/sessions.ts";
import { parseVotePdf } from "../src/sources/local/gunma/votes-pdf.ts";

const fixture = (name: string): Buffer => readFileSync(new URL(`./fixtures/gunma/${name}`, import.meta.url));
const { members: roster } = parseRoster(fixture("roster.html").toString("utf-8"));
const pdf = await parseVotePdf(fixture("722330.pdf"));
const URL_ = "https://www.pref.gunma.jp/uploaded/attachment/722330.pdf";
const session = (over: Partial<SessionLink> = {}): SessionLink => ({
  year: 2026, round: 3, sessionKind: "定例会", sessionId: "2026-teirei-3", sessionLabel: "令和8年第3回定例会", pageUrls: [], ...over,
});

test("群馬: 採決の id・議決日・人数と、4 種類の記号の意味", () => {
  const rc = toLocalRollCalls(pdf, URL_, roster, session()).at(-1)!;
  assert.deepEqual([rc.id, rc.date, rc.kind, rc.result, rc.counts], ["pref-10-2026-teirei-3-20261211-議15", "2026-12-11", "議員・委員会提出議案", "可決", { voting: 44, yes: 41, no: 3 }]);
  const of = (name: string) => rc.votes.find((v) => v.nameText === name)!;
  assert.deepEqual(of("宮崎岳志").value, { raw: "×", legend: "反対", mapped: "反対" });
  assert.deepEqual(of("金子渡").value, { raw: "○", legend: "賛成", mapped: "賛成" });
  assert.deepEqual(of("金井康夫").value, { raw: "議", legend: "議長", mapped: "投票なし" });
  assert.deepEqual(of("相沢崇文").value, { raw: "-", legend: "抽出不能" }, "県が説明していない横棒には意味を付けない");
  assert.equal(of("相沢崇文").memberId, "", "いまの名簿に居ない");
  assert.equal(rc.votes.filter((v) => v.memberId === "").length, 1);
});

test("群馬: ○ と × の数が人数の欄と合わない行では、記号に意味を付けない", () => {
  for (const counts of [{ voting: "44", yes: "40", no: "3" }, { voting: "44", yes: "41", no: "2" }]) {
    const [rc] = toLocalRollCalls({ ...pdf, rows: [{ ...pdf.rows[4], counts }] }, URL_, roster, session());
    assert.deepEqual([...new Set(rc.votes.filter((v) => /[○×]/.test(v.value.raw)).map((v) => v.value.mapped))], [undefined]);
  }
});

test("群馬: 賛成と反対が同数の行では、記号に意味を付けない（○ と × の意味が逆でも人数が合うため）", () => {
  const cells = pdf.rows[4].cells.map((c, i) => (i < 4 ? ["○", "○", "×", "×"][i] : "-"));
  const [rc] = toLocalRollCalls({ ...pdf, rows: [{ ...pdf.rows[4], counts: { voting: "4", yes: "2", no: "2" }, cells }] }, URL_, roster, session());
  assert.deepEqual([...new Set(rc.votes.map((v) => v.value.legend))], ["抽出不能"]);
});

test("群馬: 「議」は、注記が名指しした議員の欄でだけ議長と読む", () => {
  for (const chairNote of [undefined, "井下泰伸"]) {
    const [rc] = toLocalRollCalls({ ...pdf, chairNote }, URL_, roster, session());
    assert.deepEqual(rc.votes.find((v) => v.value.raw === "議")?.value, { raw: "議", legend: "抽出不能" });
  }
});

test("群馬: 番号の無い決算は、件名で id を分ける", async () => {
  const settlement = await parseVotePdf(fixture("718706.pdf"));
  const ids = toLocalRollCalls(settlement, URL_, roster, session()).map((r) => r.id);
  assert.equal(new Set(ids).size, 22);
  assert.equal(ids[0], "pref-10-2026-teirei-3-20261027-令和7年度群馬県一般会計歳入歳出決算の認定について");
});

test("群馬: 会期の違う PDF、議決日の無い PDF、人数が数字でない PDF は止める", () => {
  assert.throws(() => toLocalRollCalls(pdf, URL_, roster, session({ round: 1, sessionLabel: "令和8年第1回定例会" })), /表題の会期（令和8年第3回定例会）が、載っているページの会期（令和8年第1回定例会）と違う/);
  assert.throws(() => toLocalRollCalls(pdf, URL_, roster, session({ sessionKind: "臨時会" })), /表題の会期/);
  assert.throws(() => toLocalRollCalls({ ...pdf, voted: undefined }, URL_, roster, session()), /議決日が PDF に書かれていない/);
  const broken = pdf.rows.map((r) => ({ ...r, counts: { ...r.counts, no: "" } }));
  assert.throws(() => toLocalRollCalls({ ...pdf, rows: broken }, URL_, roster, session()), /人数が数字でない/);
});
