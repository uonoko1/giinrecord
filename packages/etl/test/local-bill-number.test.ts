import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { LocalRollCall } from "@seiji-kiroku/shared";
import { AWAITING_REFETCH, billNumberProblem } from "../src/local-bill-number.ts";
import { checkRollCallFields } from "../src/local-rollcall-check.ts";
import { NUMBER_CELL, parseVotePdf as parseAkita } from "../src/sources/local/akita/votes-pdf.ts";

const DATA = new URL("../../../data/assemblies/", import.meta.url);
const rollCalls = (pref: string): LocalRollCall[] =>
  (readdirSync(new URL(`${pref}/rollcalls/`, DATA), { recursive: true }) as string[])
    .filter((f) => f.includes("/") && f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(new URL(`${pref}/rollcalls/${f}`, DATA), "utf8")) as LocalRollCall);

const bill = (assemblyId: string, number: string, kind = "議案等", title = "条例の一部を改正する条例") =>
  billNumberProblem({ id: `${assemblyId}-x`, assemblyId, number, kind, title } as LocalRollCall);

test("#1024 公開データの議案番号は、どれも県の書き方に合う", () => {
  const prefs = readdirSync(DATA).filter((d) => d.startsWith("pref-"));
  assert.equal(prefs.length, 16, "議会の数");
  const all = prefs.flatMap(rollCalls);
  assert.ok(all.length >= 6_955, `採決 ${all.length} 件（2026-12-29 は 6,955 件）`);
  assert.deepEqual(all.flatMap((rc) => billNumberProblem(rc) ?? []), []);
});

test("#1024 実際に公開していた壊れた番号を、どれも止める", () => {
  const broken: [string, string[]][] = [
    ["pref-02", ["", "議", "員派", "遣", "派遣", "議員", "案", "発議", "請願", "第8号請願・陳情", "請願・陳情受理番号第１号", "第14号諮問"]],
    ["pref-05", ["", "員会提出意見書案第2号"]],
  ];
  for (const [pref, numbers] of broken) for (const n of numbers) assert.ok(bill(pref, n), `${pref} ${n}`);
});

test("#1024 座標の誤差で並びが崩れた番号を止める", () => {
  const scrambled = {
    "pref-02": "第号4", "pref-04": "の1390", "pref-05": "案議第4号", "pref-19": "第議4号", "pref-24": "4第号", "pref-29": "第議4号", "pref-31": "案第4号議",
    "pref-32": "認承第6号", "pref-36": "号第4", "pref-39": "発議第4号", "pref-41": "第甲4号議案", "pref-43": "第号4", "pref-10": "4議",
  };
  for (const [pref, n] of Object.entries(scrambled)) assert.ok(bill(pref, n), `${pref} ${n}`);
});

test("#1024 番号の無い採決は、県が番号を書かない種別と件名のときだけ通す", () => {
  const cases: [pref: string, number: string, kind: string, title: string][] = [
    ["pref-04", "", "決議案", "第400回宮城県議会記念決議"],
    ["pref-10", "", "知事提出議案", "令和7年度群馬県公債管理特別会計決算"],
    ["pref-29", "", "議員提出議案", "令和７年度奈良県一般会計予算に対する修正案"],
    ["pref-31", "", "知事提案", "決算認定に係る指摘事項「9月定例会第8号」"],
    ["pref-32", "ー", "その他表決", "議長辞職の許可"],
    ["pref-36", "", "動議（記名投票）", "議案第28号のうち、再提出を求める動議"],
    ["pref-41", "－", "議案", "甲第５０号議案令和５年度佐賀県一般会計補正予算（第６号）に対する附帯決議（案）"],
  ];
  for (const [pref, number, kind, title] of cases) {
    assert.equal(bill(pref, number, kind, title), undefined, `${pref} ${title}`);
    assert.ok(bill(pref, number, "議案", "一般会計補正予算"), `${pref}: ふつうの議案で番号が ${JSON.stringify(number)} なら止める`);
  }
  assert.match(bill("pref-99", "第1号") ?? "", /NUMBER_RULES に pref-99 を足す/, "形を決めていない議会は通さない");
});

test("#1024 番号の検査は、ETL と CI が使う採決の検査から呼ばれる", () => {
  const rc = { ...rollCalls("pref-02").find((r) => r.number === "第1号")!, number: "員派" };
  const v: string[] = [];
  checkRollCallFields(v, "x.json", rc);
  assert.equal(v.filter((line) => line.includes("員派")).length, 1);
});

test("#1024 秋田: 種別の語を途中で切らず、枝番も番号に入れる", async () => {
  const numbersOf = async (name: string) => (await parseAkita(readFileSync(new URL(`fixtures/${name}.pdf`, import.meta.url)))).rows.map((r) => r.number);
  assert.ok((await numbersOf("akita/080319")).includes("委員会提出意見書案第2号"));
  assert.ok((await numbersOf("akita-half-dash/081218")).includes("委員会提出意見書案第12号"));
  assert.equal("3請願第16-1号ハタハタ激減に対する秋田県の対応について".match(NUMBER_CELL)?.[0], "請願第16-1号");
});

test("#1024 読み違いのまま待っている採決は、直ったものから一覧を外す", () => {
  const ids = new Set(rollCalls("pref-05").map((r) => r.id));
  const gone = [...AWAITING_REFETCH].filter((id) => !ids.has(id));
  assert.ok(gone.length === 0 || gone.length === AWAITING_REFETCH.size, `一部だけ直っている: ${gone.join(" ")}`);
});
